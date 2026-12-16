use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::query::{determine_kind, FileRow};
use crate::store::{parent_of_rel, with_store, with_store_mut};
use crate::walk::{canonical, is_within, path_key, walk_files, ExemptSet};
use crate::verify::compute_file_blake3;
use crate::thumbs::{generate_thumbnail, is_supported_image, ThumbnailConfig};

/// Stored metadata of a scanned file used for incremental change detection.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileRecord {
    pub path: PathBuf,
    pub size: u64,
    pub mtime_nanos: u128,
    /// BLAKE3 content hash (hex). Older caches called this field `sha256`.
    #[serde(alias = "sha256")]
    pub hash: String,
    pub thumbnail_path: Option<PathBuf>,
}

/// Version of the on-disk scan cache. Version 2 switched the content hash from
/// SHA-256 to BLAKE3 (the algorithm used everywhere else in Arkiv).
pub const SCAN_INDEX_VERSION: u32 = 2;

/// Persistent index containing hashed files.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanIndex {
    #[serde(default)]
    pub version: u32,
    pub entries: HashMap<PathBuf, FileRecord>,
}

impl Default for ScanIndex {
    fn default() -> Self {
        Self::new()
    }
}

impl ScanIndex {
    pub fn new() -> Self {
        Self {
            version: SCAN_INDEX_VERSION,
            entries: HashMap::new(),
        }
    }

    pub fn load_from_file<P: AsRef<Path>>(path: P) -> io::Result<Self> {
        let path = path.as_ref();
        if !path.exists() {
            return Ok(Self::new());
        }
        let data = fs::read(path)?;
        let index: ScanIndex = serde_json::from_slice(&data)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        if index.version < SCAN_INDEX_VERSION {
            // Hashes written by older versions used a different algorithm. They
            // look identical (64 hex chars) but would never match, so start fresh
            // and let the next scan re-hash everything.
            return Ok(Self::new());
        }
        Ok(index)
    }

    pub fn save_to_file<P: AsRef<Path>>(&self, path: P) -> io::Result<()> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let serialized = serde_json::to_vec_pretty(self)
            .map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
        fs::write(path, serialized)
    }

    pub fn get<P: AsRef<Path>>(&self, path: P) -> Option<&FileRecord> {
        self.entries.get(path.as_ref())
    }

    pub fn insert(&mut self, record: FileRecord) {
        self.entries.insert(record.path.clone(), record);
    }
}

/// Statistics returned after completing a scan run.
#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ScanStats {
    /// Total number of files encountered in the target directory
    pub files_scanned: usize,
    /// Files whose contents had to be read and BLAKE3 hashed
    pub files_hashed: usize,
    /// Files that were already cached with identical size and mtime (hash reused)
    pub files_skipped: usize,
    /// Total byte count of all scanned files
    pub total_bytes: u64,
    /// Byte count of files that were actually read and hashed during this run
    pub hashed_bytes: u64,
    /// Number of duplicate files detected (matching BLAKE3 hash)
    pub duplicates_found: usize,
    /// Number of image thumbnails generated or reused
    pub thumbnails_processed: usize,
}

/// Progress struct emitted during scanning and long operations
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub done: u64,
    pub total: Option<u64>,
    pub bytes_done: u64,
    pub current: String,
    pub phase: String, // "walking" | "indexing" | "completed" | "cancelled" | "error"
    /// Scan job this event belongs to (used by the UI to cancel it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
}

static SCAN_JOBS: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

/// Register a scan job and return its id plus its cancellation flag.
/// Starting a scan for a root that is already scanning cancels the old run.
pub fn start_scan_job(root_id: i64) -> (String, Arc<AtomicBool>) {
    let job_id = format!("job-scan-{}", root_id);
    let flag = Arc::new(AtomicBool::new(false));
    let mut lock = SCAN_JOBS.lock().unwrap_or_else(|e| e.into_inner());
    let jobs = lock.get_or_insert_with(HashMap::new);
    if let Some(old) = jobs.insert(job_id.clone(), flag.clone()) {
        old.store(true, Ordering::SeqCst);
    }
    (job_id, flag)
}

/// Is any scan running right now?
pub fn scan_running() -> bool {
    let lock = SCAN_JOBS.lock().unwrap_or_else(|e| e.into_inner());
    lock.as_ref().map(|j| !j.is_empty()).unwrap_or(false)
}

pub fn finish_scan_job(job_id: &str, flag: &Arc<AtomicBool>) {
    let mut lock = SCAN_JOBS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(jobs) = lock.as_mut() {
        if jobs.get(job_id).map(|f| Arc::ptr_eq(f, flag)).unwrap_or(false) {
            jobs.remove(job_id);
        }
    }
}

pub fn cancel_scan_job(job_id: &str) {
    let lock = SCAN_JOBS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(flag) = lock.as_ref().and_then(|j| j.get(job_id)) {
        flag.store(true, Ordering::SeqCst);
    }
}

/// Result of indexing a root into the catalog.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSummary {
    pub files: u64,
    pub bytes: u64,
    pub added: u64,
    pub updated: u64,
    pub missing: u64,
    pub cancelled: bool,
    pub path: String,
}

struct Scanned {
    abs: PathBuf,
    name: String,
    size: u64,
    mtime_ns: i64,
}

/// Walks a root (or a volume-relative `subpath` inside its volume) and merges
/// the result into the catalog. Unchanged files keep their id, tags and hash;
/// files that disappeared are flagged as missing.
pub fn scan_root_into_catalog(
    root_id: i64,
    subpath: Option<&str>,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<ScanSummary, String> {
    let (root, mount) = crate::volume::resolve_scan_target(root_id)
        .ok_or_else(|| format!("Root #{} is not configured. Add the folder first.", root_id))?;

    let root_path = PathBuf::from(&root.rel_path);
    let target = match subpath.map(|s| s.trim().trim_matches(|c| c == '/' || c == '\\')) {
        Some(sp) if !sp.is_empty() => {
            let candidate = mount.join(sp.replace('/', std::path::MAIN_SEPARATOR_STR));
            // Never escape the volume with "..".
            let ck = path_key(&canonical(&candidate));
            if !is_within(&ck, &path_key(&mount)) {
                return Err(format!("Path '{}' is outside the volume", sp));
            }
            canonical(&candidate)
        }
        _ => root_path.clone(),
    };
    if !target.is_dir() {
        return Err(format!("Path not accessible: {}", target.display()));
    }

    progress(Progress {
        done: 0,
        total: None,
        bytes_done: 0,
        current: format!("Scanning {}", target.display()),
        phase: "walking".into(),
        job_id: None,
    });

    let exempt = ExemptSet::from_config();
    let mut found: Vec<Scanned> = Vec::new();
    let mut bytes: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    let mut cancelled = false;

    for entry in walk_files(&target, &exempt) {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let size = meta.len();
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as i64)
            .unwrap_or(0);
        bytes += size;
        let name = entry.file_name().to_string_lossy().to_string();
        found.push(Scanned { abs: entry.path().to_path_buf(), name, size, mtime_ns });

        if last_emit.elapsed().as_millis() >= 120 {
            last_emit = std::time::Instant::now();
            progress(Progress {
                done: found.len() as u64,
                total: None,
                bytes_done: bytes,
                current: found.last().map(|f| f.name.clone()).unwrap_or_default(),
                phase: "walking".into(),
                job_id: None,
            });
        }
    }

    progress(Progress {
        done: found.len() as u64,
        total: Some(found.len() as u64),
        bytes_done: bytes,
        current: "Updating catalog".into(),
        phase: "indexing".into(),
        job_id: None,
    });

    let target_key = path_key(&target);
    let mut summary = ScanSummary {
        files: found.len() as u64,
        bytes,
        cancelled,
        path: target.to_string_lossy().to_string(),
        ..Default::default()
    };

    // Rows already cataloged under the scanned folder, keyed like the walk.
    // Only this subtree is read from the catalog, never the whole index.
    let existing: HashMap<String, FileRow> = with_store(|s| {
        s.files
            .select("path_within(files.abs_path, ?1)", &[&target_key])
            .into_iter()
            .map(|f| (path_key(Path::new(&f.abs_path)), f))
            .collect()
    });
    // Ids of catalog rows found by this scan.
    let mut seen: std::collections::HashSet<i64> = std::collections::HashSet::new();

    // Merge in chunks, one transaction each, so other work (and the UI) gets
    // the catalog between chunks even during a first scan of a whole drive.
    const MERGE_CHUNK: usize = 2000;
    let mut found = found.into_iter();
    loop {
        let chunk: Vec<_> = found.by_ref().take(MERGE_CHUNK).collect();
        if chunk.is_empty() {
            break;
        }
        with_store_mut(|s| {
            // Precompute sorted mount lookup once per chunk instead of scanning
            // drives and allocating path keys on every single file.
            let mut mount_lookup: Vec<(String, i64, PathBuf)> = s
                .drives
                .iter()
                .filter_map(|d| {
                    let mp = d.mount_path.as_ref()?;
                    let p = PathBuf::from(mp);
                    Some((path_key(&p), d.id, p))
                })
                .collect();
            mount_lookup.sort_by(|a, b| b.0.len().cmp(&a.0.len()));

            for sc in chunk {
                let key = path_key(&sc.abs);
                let (volume_id, rel) = match mount_lookup.iter().find(|(mk, _, _)| is_within(&key, mk)) {
                    Some((_, vid, mp)) => (*vid, crate::store::relative_to(mp, &sc.abs)),
                    None => (root.volume_id, crate::store::relative_to(&mount, &sc.abs)),
                };
                let ext = Path::new(&sc.name).extension().map(|e| e.to_string_lossy().to_string());
                let kind = ext.as_deref().map(determine_kind);
                let abs = sc.abs.to_string_lossy().to_string();
                let parent = parent_of_rel(&rel);

                if let Some(cur) = existing.get(&key) {
                    seen.insert(cur.id);
                    let content_changed = cur.size != sc.size || cur.mtime_ns != sc.mtime_ns;
                    let unchanged = !content_changed
                        && !cur.missing
                        && cur.name == sc.name
                        && cur.ext == ext
                        && cur.kind == kind
                        && cur.volume_id == volume_id
                        && cur.root_id == root.id
                        && cur.parent_path == parent
                        && cur.rel_path == rel
                        && cur.abs_path == abs;
                    if unchanged {
                        // Untouched rows are not written at all.
                        continue;
                    }
                    if let Some(mut f) = s.files.get_mut(cur.id) {
                        if content_changed {
                            f.content_hash = None;
                            summary.updated += 1;
                        }
                        f.size = sc.size;
                        f.mtime_ns = sc.mtime_ns;
                        f.name = sc.name;
                        f.ext = ext;
                        f.kind = kind;
                        f.volume_id = volume_id;
                        f.parent_path = parent;
                        f.rel_path = rel;
                        f.abs_path = abs;
                        f.root_id = root.id;
                        f.missing = false;
                        continue;
                    }
                    // The row was removed meanwhile (e.g. trashed): add it anew.
                }
                let id = s.alloc_file_id();
                s.files.push(FileRow {
                    id,
                    volume_id,
                    parent_path: parent,
                    rel_path: rel,
                    name: sc.name,
                    ext,
                    size: sc.size,
                    mtime_ns: sc.mtime_ns,
                    kind,
                    has_thumb: false,
                    missing: false,
                    offline: false,
                    root_id: root.id,
                    abs_path: abs,
                    content_hash: None,
                    tag_ids: Vec::new(),
                });
                seen.insert(id);
                summary.added += 1;
            }
        });
    }

    // A cancelled walk is incomplete: do not flag unseen files as missing.
    if !cancelled {
        let gone: Vec<i64> = existing.values().filter(|f| !f.missing && !seen.contains(&f.id)).map(|f| f.id).collect();
        if !gone.is_empty() {
            summary.missing += with_store_mut(|s| s.files.update_ids(&gone, |f| f.missing = true)) as u64;
        }
    }

    progress(Progress {
        done: summary.files,
        total: Some(summary.files),
        bytes_done: summary.bytes,
        current: if cancelled {
            format!("Scan cancelled: {} files indexed", summary.files)
        } else {
            format!("Scan complete: {} files indexed", summary.files)
        },
        phase: if cancelled { "cancelled".into() } else { "completed".into() },
        job_id: None,
    });

    Ok(summary)
}


/// Configuration options for scanning.
#[derive(Debug, Clone)]
pub struct ScanOptions {
    /// Path to persist and load the scan index (default: <scanned_folder>/.arkiv_cache.json)
    pub cache_path: Option<PathBuf>,
    /// Whether to generate thumbnails for supported image files
    pub generate_thumbs: bool,
    /// Custom thumbnail cache directory
    pub thumbs_dir: Option<PathBuf>,
    /// Max thumbnail dimension in pixels (e.g. 256)
    pub thumb_size: u32,
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            cache_path: None,
            generate_thumbs: false,
            thumbs_dir: None,
            thumb_size: 256,
        }
    }
}

/// Scanner engine for high-performance file management and incremental verification.
pub struct Scanner {
    index: ScanIndex,
    options: ScanOptions,
}

impl Scanner {
    pub fn new(options: ScanOptions) -> Self {
        let index = if let Some(ref cache_path) = options.cache_path {
            ScanIndex::load_from_file(cache_path).unwrap_or_default()
        } else {
            ScanIndex::new()
        };

        Self { index, options }
    }

    pub fn with_cache_path<P: Into<PathBuf>>(cache_path: P) -> Self {
        let options = ScanOptions {
            cache_path: Some(cache_path.into()),
            ..Default::default()
        };
        Self::new(options)
    }

    /// Access reference to the current scanned index.
    pub fn index(&self) -> &ScanIndex {
        &self.index
    }

    /// Recursively scan target directory path.
    ///
    /// Skips re-hashing files whose file size and modification time match
    /// the cached index.
    pub fn scan<P: AsRef<Path>>(&mut self, root_path: P) -> io::Result<ScanStats> {
        let root = root_path.as_ref();
        if !root.exists() {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                format!("Path not found: {}", root.display()),
            ));
        }

        let resolved_cache_path = self.options.cache_path.clone().unwrap_or_else(|| {
            if root.is_dir() {
                root.join(".arkiv_cache.json")
            } else {
                root.parent().unwrap_or(root).join(".arkiv_cache.json")
            }
        });

        // Load index if not loaded or if pointing to resolved path
        if self.index.entries.is_empty() && resolved_cache_path.exists() {
            if let Ok(loaded) = ScanIndex::load_from_file(&resolved_cache_path) {
                self.index = loaded;
            }
        }

        let mut stats = ScanStats::default();

        let thumb_dir = self.options.thumbs_dir.clone().unwrap_or_else(|| {
            if root.is_dir() {
                root.join(".arkiv_thumbs")
            } else {
                root.parent().unwrap_or(root).join(".arkiv_thumbs")
            }
        });

        let thumb_config = ThumbnailConfig {
            output_dir: thumb_dir,
            max_dimension: self.options.thumb_size,
        };

        let exempt = ExemptSet::from_config();
        for entry in walk_files(root, &exempt) {
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy();
            if file_name.starts_with('$')
                || file_name == "pagefile.sys"
                || file_name == "hiberfil.sys"
                || file_name == "dumpstack.log"
            {
                continue;
            }

            // Skip the cache file itself to avoid self-referential hashing
            if let Some(cache_name) = resolved_cache_path.file_name() {
                if entry.file_name() == cache_name {
                    continue;
                }
            }

            // Skip internal thumbnail directory files
            if path.starts_with(&thumb_config.output_dir) {
                continue;
            }

            let metadata = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };

            let file_size = metadata.len();
            let mtime_nanos = metadata
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);

            // Canonicalize or normalize path for consistent keying
            let lookup_path = path.to_path_buf();

            stats.files_scanned += 1;
            stats.total_bytes += file_size;

            // Check if cached file matches both size and modification timestamp
            let needs_hash = match self.index.get(&lookup_path) {
                Some(cached) => cached.size != file_size || cached.mtime_nanos != mtime_nanos,
                None => true,
            };

            if needs_hash {
                let hash = compute_file_blake3(path)?;
                stats.files_hashed += 1;
                stats.hashed_bytes += file_size;

                let mut thumb_path = None;
                if self.options.generate_thumbs && is_supported_image(path) {
                    if let Ok(thumb) = generate_thumbnail(path, &hash, &thumb_config) {
                        thumb_path = Some(thumb.path);
                        stats.thumbnails_processed += 1;
                    }
                }

                self.index.insert(FileRecord {
                    path: lookup_path,
                    size: file_size,
                    mtime_nanos,
                    hash,
                    thumbnail_path: thumb_path,
                });
            } else {
                // Reusing cached hash without opening or reading the file
                stats.files_skipped += 1;

                let existing = self.index.get(&lookup_path).unwrap();
                let hash = existing.hash.clone();

                if self.options.generate_thumbs
                    && existing.thumbnail_path.is_none()
                    && is_supported_image(path)
                {
                    if let Ok(thumb) = generate_thumbnail(path, &hash, &thumb_config) {
                        let mut updated = existing.clone();
                        updated.thumbnail_path = Some(thumb.path);
                        self.index.insert(updated);
                        stats.thumbnails_processed += 1;
                    }
                }
            }
        }

        // Detect duplicates from the current index for scanned paths
        let mut hash_frequency: HashMap<&str, usize> = HashMap::new();
        for record in self.index.entries.values() {
            if record.path.starts_with(root) {
                *hash_frequency.entry(&record.hash).or_insert(0) += 1;
            }
        }
        stats.duplicates_found = hash_frequency.values().filter(|&&count| count > 1).sum();

        // Persist index to cache file
        let _ = self.index.save_to_file(&resolved_cache_path);

        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    /// Verifies that scanning a directory twice results in 0 files hashed on the second run,
    /// fulfilling the requirement that unchanged files bypass re-hashing via the cache index.
    #[test]
    fn test_scan_temp_folder_twice_second_run_hashes_zero_files() {
        let temp_dir = tempdir().expect("Failed to create temporary directory");
        let content_dir = temp_dir.path().join("test_files");
        fs::create_dir_all(&content_dir).expect("Failed to create test_files directory");

        // Create 3 distinct test files
        fs::write(content_dir.join("document.txt"), b"Arkiv test document content")
            .expect("Failed to write document.txt");
        fs::write(content_dir.join("data.json"), b"{\"arkiv\": \"test\", \"id\": 101}")
            .expect("Failed to write data.json");
        fs::write(content_dir.join("notes.md"), b"# Meeting Notes\n- Task 1\n- Task 2")
            .expect("Failed to write notes.md");

        let cache_file = temp_dir.path().join("arkiv_cache.json");
        let mut scanner = Scanner::with_cache_path(&cache_file);

        // --- FIRST SCAN ---
        let stats1 = scanner.scan(&content_dir).expect("First scan failed");
        assert_eq!(stats1.files_scanned, 3, "First run should scan 3 files");
        assert_eq!(stats1.files_hashed, 3, "First run should hash all 3 files");
        assert_eq!(stats1.files_skipped, 0, "First run should have 0 skipped files");
        assert!(stats1.hashed_bytes > 0, "First run should have hashed bytes");

        // --- SECOND SCAN (Same scanner instance) ---
        let stats2 = scanner.scan(&content_dir).expect("Second scan failed");
        assert_eq!(stats2.files_scanned, 3, "Second run should scan 3 files");
        assert_eq!(
            stats2.files_hashed, 0,
            "CRITICAL ASSERTION: Second run must hash exactly 0 files because files are unchanged"
        );
        assert_eq!(
            stats2.files_skipped, 3,
            "Second run should have skipped all 3 unchanged files"
        );
        assert_eq!(
            stats2.hashed_bytes, 0,
            "Second run should have 0 hashed bytes"
        );

        // --- THIRD SCAN (New scanner instance loading from the persisted cache file) ---
        let mut fresh_scanner = Scanner::with_cache_path(&cache_file);
        let stats3 = fresh_scanner.scan(&content_dir).expect("Third scan from loaded cache failed");
        assert_eq!(stats3.files_scanned, 3, "Third run should scan 3 files");
        assert_eq!(
            stats3.files_hashed, 0,
            "CRITICAL ASSERTION: Fresh scanner with loaded cache must also hash 0 files"
        );
        assert_eq!(stats3.files_skipped, 3, "Third run should skip all 3 files");
    }

    #[test]
    fn test_scan_detects_modified_file() {
        let temp_dir = tempdir().expect("Failed to create temporary directory");
        let content_dir = temp_dir.path().join("files");
        fs::create_dir_all(&content_dir).unwrap();

        let file_path = content_dir.join("editable.txt");
        fs::write(&file_path, b"Initial version").unwrap();

        let cache_file = temp_dir.path().join("cache.json");
        let mut scanner = Scanner::with_cache_path(&cache_file);

        let s1 = scanner.scan(&content_dir).unwrap();
        assert_eq!(s1.files_hashed, 1);

        // Modify file content and timestamp
        std::thread::sleep(std::time::Duration::from_millis(15));
        fs::write(&file_path, b"Modified version with more bytes").unwrap();

        let s2 = scanner.scan(&content_dir).unwrap();
        assert_eq!(s2.files_hashed, 1, "Modified file should be re-hashed");
        assert_eq!(s2.files_skipped, 0);
    }

    #[test]
    fn catalog_rescan_keeps_ids_and_tags_and_flags_missing() {
        let t = tempdir().unwrap();
        let _g = crate::store::test_support::isolated_store(t.path());
        let root_dir = t.path().join("photos");
        fs::create_dir_all(root_dir.join("2024")).unwrap();
        fs::write(root_dir.join("2024/a.jpg"), b"a").unwrap();
        fs::write(root_dir.join("b.txt"), b"b").unwrap();
        let root = crate::volume::add_new_root(root_dir.to_str().unwrap()).unwrap();

        let cancel = AtomicBool::new(false);
        let s1 = scan_root_into_catalog(root.id, None, &cancel, |_| {}).unwrap();
        assert_eq!((s1.files, s1.added), (2, 2));

        let a = crate::store::with_store(|s| s.files.all().into_iter().find(|f| f.name == "a.jpg")).unwrap();
        assert!(a.rel_path.ends_with("2024/a.jpg"));
        assert!(a.abs_path.ends_with("a.jpg"));
        let tag = crate::tags::create_new_tag("T".into(), None, None).unwrap();
        crate::tags::tag_file_ids(&[a.id], tag.id).unwrap();

        fs::remove_file(root_dir.join("b.txt")).unwrap();
        let s2 = scan_root_into_catalog(root.id, None, &cancel, |_| {}).unwrap();
        assert_eq!((s2.added, s2.missing), (0, 1));
        let a2 = crate::store::with_store(|s| s.files.all().into_iter().find(|f| f.name == "a.jpg")).unwrap();
        assert_eq!(a2.id, a.id, "ids are stable across rescans");
        assert_eq!(a2.tag_ids, vec![tag.id], "tags survive rescans");

        // cancelled scans never flag files as missing
        cancel.store(true, Ordering::SeqCst);
        let s3 = scan_root_into_catalog(root.id, None, &cancel, |_| {}).unwrap();
        assert!(s3.cancelled);
        assert_eq!(s3.missing, 0);

    }

    #[test]
    fn scan_hashes_are_blake3() {
        let t = tempdir().unwrap();
        let dir = t.path().join("d");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.txt"), b"hello arkiv").unwrap();
        let mut scanner = Scanner::with_cache_path(t.path().join("c.json"));
        scanner.scan(&dir).unwrap();
        let rec = scanner.index().entries.values().next().unwrap();
        assert_eq!(rec.hash, blake3::hash(b"hello arkiv").to_hex().to_string());
    }

    #[test]
    fn legacy_sha256_cache_is_discarded_and_rehashed() {
        let t = tempdir().unwrap();
        let dir = t.path().join("d");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        fs::write(&file, b"payload").unwrap();
        let meta = fs::metadata(&file).unwrap();
        let mtime = meta.modified().unwrap().duration_since(UNIX_EPOCH).unwrap().as_nanos();

        // A cache written by the SHA-256 era: no `version`, field called `sha256`.
        let cache = t.path().join("c.json");
        let legacy = serde_json::json!({
            "entries": { file.to_string_lossy(): {
                "path": file, "size": meta.len(), "mtime_nanos": mtime.to_string().parse::<u64>().unwrap(),
                "sha256": "00".repeat(32), "thumbnail_path": null
            }}
        });
        fs::write(&cache, serde_json::to_vec(&legacy).unwrap()).unwrap();

        let mut scanner = Scanner::with_cache_path(&cache);
        let stats = scanner.scan(&dir).unwrap();
        assert_eq!(stats.files_hashed, 1, "stale SHA-256 entry must not be trusted");
        let rec = scanner.index().entries.values().next().unwrap();
        assert_eq!(rec.hash, blake3::hash(b"payload").to_hex().to_string());

        let saved: serde_json::Value = serde_json::from_slice(&fs::read(&cache).unwrap()).unwrap();
        assert_eq!(saved["version"], SCAN_INDEX_VERSION);
    }
}
