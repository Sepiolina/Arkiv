use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::store::{with_store, with_store_mut};
use crate::thumbs::{generate_thumbnail, is_supported_image, ThumbnailConfig};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Image,
    Video,
    Audio,
    Pdf,
    Doc,
    Archive,
    Code,
    Other,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRow {
    pub id: i64,
    pub volume_id: i64,
    /// Path relative to the volume mount, `/`-separated.
    pub rel_path: String,
    pub parent_path: String,
    pub name: String,
    pub ext: Option<String>,
    pub size: u64,
    pub mtime_ns: i64,
    pub kind: Option<Kind>,
    pub has_thumb: bool,
    pub missing: bool,
    pub offline: bool,
    #[serde(default)]
    pub root_id: i64,
    /// Absolute location on disk.
    #[serde(default)]
    pub abs_path: String,
    /// BLAKE3 of the content (computed lazily for duplicates / verification).
    #[serde(default)]
    pub content_hash: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub name: String,
    /// Volume-relative path of the folder.
    pub path: String,
    /// Files anywhere below this folder.
    pub file_count: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePage {
    pub rows: Vec<FileRow>,
    pub cursor: Option<String>,
    /// Total matching rows (all pages).
    #[serde(default)]
    pub total: u64,
    /// Total bytes of all matching rows (all pages).
    #[serde(default)]
    pub total_bytes: u64,
    /// Immediate sub-folders (browse only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folders: Option<Vec<FolderEntry>>,
}

/// Rows per page sent to the UI. Large catalogs are streamed page by page
/// instead of serialising hundreds of thousands of rows at once.
pub const PAGE_SIZE: usize = 1000;

fn parse_cursor(c: Option<&str>) -> usize {
    c.and_then(|s| s.trim().parse::<usize>().ok()).unwrap_or(0)
}

/// Takes one page of already-sorted references and clones only that page.
fn paginate(refs: &[&FileRow], cursor: Option<&str>, online: &HashMap<i64, bool>) -> (Vec<FileRow>, Option<String>) {
    let start = parse_cursor(cursor).min(refs.len());
    let end = (start + PAGE_SIZE).min(refs.len());
    let rows = refs[start..end].iter().map(|f| decorate((*f).clone(), online)).collect();
    let next = if end < refs.len() { Some(end.to_string()) } else { None };
    (rows, next)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Filters {
    pub kind: Option<Kind>,
    pub ext: Option<String>,
    pub min_size: Option<u64>,
    pub max_size: Option<u64>,
    /// Epoch milliseconds.
    pub modified_after: Option<i64>,
    pub tag_id: Option<i64>,
    pub tag_ids: Option<Vec<i64>>,
    /// "any" (default) or "all"
    pub tag_mode: Option<String>,
    /// Only files without any tag.
    pub untagged: Option<bool>,
    pub volume_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DupGroup {
    pub hash: String,
    pub size: u64,
    pub count: u32,
    pub wasted: u64,
    pub files: Vec<FileRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DupPage {
    pub groups: Vec<DupGroup>,
    pub cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KindStat {
    pub kind: Kind,
    pub count: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total_files: u64,
    pub total_bytes: u64,
    pub by_kind: Vec<KindStat>,
    pub largest: Vec<FileRow>,
}

pub fn determine_kind(ext: &str) -> Kind {
    match ext.to_lowercase().as_str() {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "svg" | "bmp" | "avif" | "ico" | "heic"
        | "heif" | "tif" | "tiff" | "raw" | "cr2" | "nef" | "arw" | "dng" => Kind::Image,
        "pdf" => Kind::Pdf,
        "doc" | "docx" | "txt" | "md" | "rtf" | "odt" | "ods" | "odp" | "xls" | "xlsx" | "csv"
        | "ppt" | "pptx" | "pages" | "numbers" | "key" | "epub" => Kind::Doc,
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "m4v" | "flv" | "wmv" | "mpg" | "mpeg"
        | "3gp" | "m2ts" | "mts" => Kind::Video,
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "wma" | "opus" | "aiff" => Kind::Audio,
        "zip" | "tar" | "gz" | "tgz" | "7z" | "rar" | "zst" | "arkiv" | "bz2" | "xz" | "iso" => {
            Kind::Archive
        }
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "json" | "html" | "htm"
        | "css" | "scss" | "toml" | "yaml" | "yml" | "xml" | "c" | "cc" | "cpp" | "h" | "hpp"
        | "cs" | "java" | "kt" | "swift" | "go" | "rb" | "php" | "sh" | "ps1" | "bat"
        | "sql" | "lua" | "dart" | "vue" | "svelte" => Kind::Code,
        _ => Kind::Other,
    }
}

/// Snapshot of the catalog (used by the CLI and diagnostics).
pub fn get_catalog_files() -> Vec<FileRow> {
    with_store(|s| s.files.to_vec())
}

/// Kept for API compatibility: inserts/updates rows keyed by absolute path.
pub fn add_scanned_files_to_catalog(new_files: Vec<FileRow>) {
    with_store_mut(|s| {
        let mut index: HashMap<String, usize> = s
            .files
            .iter()
            .enumerate()
            .map(|(i, f)| (f.abs_path.clone(), i))
            .collect();
        for mut nf in new_files {
            if let Some(&i) = index.get(&nf.abs_path) {
                nf.id = s.files[i].id;
                nf.tag_ids = std::mem::take(&mut s.files.at_mut(i).tag_ids);
                s.files.replace_at(i, nf);
            } else {
                nf.id = s.alloc_file_id();
                index.insert(nf.abs_path.clone(), s.files.len());
                s.files.push(nf);
            }
        }
    });
}

/// Map volume id -> is its mount currently reachable.
fn online_volumes() -> HashMap<i64, bool> {
    with_store(|s| {
        s.drives
            .iter()
            .map(|d| {
                let online = d
                    .mount_path
                    .as_deref()
                    .map(|m| Path::new(m).is_dir())
                    .unwrap_or(false);
                (d.id, online)
            })
            .collect()
    })
}

fn decorate(mut f: FileRow, online: &HashMap<i64, bool>) -> FileRow {
    f.offline = !online.get(&f.volume_id).copied().unwrap_or(false);
    f.has_thumb = is_supported_image(Path::new(&f.name));
    f
}

/// Parses "key" or "key:asc|desc". Without a direction, sizes and dates sort
/// largest/newest first and everything else A→Z.
fn parse_sort(sort: &str) -> (&str, bool) {
    let (key, dir) = match sort.split_once(':') {
        Some((k, d)) => (k.trim(), Some(d.trim())),
        None => (sort.trim(), None),
    };
    let default_desc = matches!(key, "size" | "mtime" | "modified");
    let desc = match dir {
        Some("desc") => true,
        Some("asc") => false,
        _ => default_desc,
    };
    (key, desc)
}

fn kind_rank(k: Option<Kind>) -> u8 {
    k.map(|k| k as u8).unwrap_or(u8::MAX)
}

pub fn sort_refs(rows: &mut [&FileRow], sort: &str) {
    let (key, desc) = parse_sort(sort);
    let by_name = |a: &FileRow, b: &FileRow| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.abs_path.cmp(&b.abs_path))
    };
    rows.sort_by(|a, b| {
        let primary = match key {
            "size" => a.size.cmp(&b.size),
            "mtime" | "modified" => a.mtime_ns.cmp(&b.mtime_ns),
            "kind" => kind_rank(a.kind).cmp(&kind_rank(b.kind)),
            "ext" => a
                .ext
                .as_deref()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b.ext.as_deref().unwrap_or("").to_lowercase()),
            _ => std::cmp::Ordering::Equal,
        };
        let ord = primary.then_with(|| by_name(a, b));
        if desc { ord.reverse() } else { ord }
    });
}

pub fn sort_rows(rows: &mut Vec<FileRow>, sort: &str) {
    let mut refs: Vec<&FileRow> = rows.iter().collect();
    sort_refs(&mut refs, sort);
    let sorted: Vec<FileRow> = refs.into_iter().cloned().collect();
    *rows = sorted;
}

/// Files directly inside `path` (volume-relative) plus a summary of its
/// immediate sub-folders. `volume_id` may also be a root id (older frontends).
pub fn browse_files(volume_id: i64, path: &str, sort: &str, cursor: Option<&str>) -> FilePage {
    let norm_path = path.trim().replace('\\', "/").trim_matches('/').to_string();
    let prefix = if norm_path.is_empty() { String::new() } else { format!("{}/", norm_path) };
    let online = online_volumes();

    with_store(|s| {
        let mut allowed: HashSet<i64> = HashSet::new();
        if volume_id != 0 {
            if s.drives.iter().any(|d| d.id == volume_id) {
                allowed.insert(volume_id);
            } else if let Some(r) = s.roots.iter().find(|r| r.id == volume_id) {
                allowed.insert(r.volume_id);
            }
        }

        let mut here: Vec<&FileRow> = Vec::new();
        let mut folders: HashMap<String, (u64, u64)> = HashMap::new();
        let mut total_bytes = 0u64;

        for f in s.files.iter() {
            if volume_id != 0 && !allowed.contains(&f.volume_id) {
                continue;
            }
            let parent = f.parent_path.trim_matches('/');
            if parent == norm_path {
                total_bytes += f.size;
                here.push(f);
            } else if norm_path.is_empty() || parent.starts_with(&prefix) {
                let rest = if norm_path.is_empty() { parent } else { &parent[prefix.len()..] };
                let first = rest.split('/').next().unwrap_or("");
                if !first.is_empty() {
                    let e = folders.entry(first.to_string()).or_insert((0, 0));
                    e.0 += 1;
                    e.1 += f.size;
                }
            }
        }

        sort_refs(&mut here, sort);
        let total = here.len() as u64;
        let (rows, next) = paginate(&here, cursor, &online);

        let mut folder_list: Vec<FolderEntry> = folders
            .into_iter()
            .map(|(name, (count, bytes))| FolderEntry {
                path: format!("{}{}", prefix, name),
                name,
                file_count: count,
                total_bytes: bytes,
            })
            .collect();
        folder_list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

        FilePage { rows, cursor: next, total, total_bytes, folders: Some(folder_list) }
    })
}

pub fn search_files(text: &str, filters: &Filters, sort: &str, cursor: Option<&str>) -> FilePage {
    let q = text.trim().to_lowercase();
    let ext = filters.ext.as_ref().map(|e| e.trim().trim_start_matches('.').to_lowercase());
    let mut tag_ids: Vec<i64> = filters.tag_ids.clone().unwrap_or_default();
    if tag_ids.is_empty() {
        if let Some(t) = filters.tag_id {
            tag_ids.push(t);
        }
    }
    let all_mode = filters.tag_mode.as_deref() == Some("all");
    let untagged_only = filters.untagged.unwrap_or(false);
    let modified_after_ns = filters.modified_after.map(|ms| ms.saturating_mul(1_000_000));
    let online = online_volumes();

    with_store(|s| {
        let mut refs: Vec<&FileRow> = s.files
            .iter()
            .filter(|f| {
                if !q.is_empty()
                    && !f.name.to_lowercase().contains(&q)
                    && !f.rel_path.to_lowercase().contains(&q)
                {
                    return false;
                }
                if let Some(k) = filters.kind {
                    if f.kind != Some(k) {
                        return false;
                    }
                }
                if let Some(ref e) = ext {
                    if !e.is_empty()
                        && f.ext.as_deref().map(|x| x.to_lowercase()) != Some(e.clone())
                    {
                        return false;
                    }
                }
                if let Some(min) = filters.min_size {
                    if f.size < min {
                        return false;
                    }
                }
                if let Some(max) = filters.max_size {
                    if f.size > max {
                        return false;
                    }
                }
                if let Some(after) = modified_after_ns {
                    if f.mtime_ns < after {
                        return false;
                    }
                }
                if let Some(v) = filters.volume_id {
                    if f.volume_id != v {
                        return false;
                    }
                }
                if untagged_only && !f.tag_ids.is_empty() {
                    return false;
                }
                if !tag_ids.is_empty() {
                    let ok = if all_mode {
                        tag_ids.iter().all(|t| f.tag_ids.contains(t))
                    } else {
                        tag_ids.iter().any(|t| f.tag_ids.contains(t))
                    };
                    if !ok {
                        return false;
                    }
                }
                true
            })
            .collect();
        sort_refs(&mut refs, sort);
        let total = refs.len() as u64;
        let total_bytes = refs.iter().map(|f| f.size).sum();
        let (rows, next) = paginate(&refs, cursor, &online);
        FilePage { rows, cursor: next, total, total_bytes, folders: None }
    })
}

const PARTIAL_BLOCK: u64 = 64 * 1024;

/// Cheap fingerprint: first + last 64 KiB. Used to rule out most non-duplicates
/// before paying for a full content hash.
fn partial_hash(path: &Path, size: u64) -> std::io::Result<String> {
    let mut f = fs::File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; PARTIAL_BLOCK as usize];
    let n = f.read(&mut buf)?;
    hasher.update(&buf[..n]);
    if size > PARTIAL_BLOCK * 2 {
        f.seek(SeekFrom::End(-(PARTIAL_BLOCK as i64)))?;
        let n = f.read(&mut buf)?;
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

#[derive(Clone)]
struct DupCandidate {
    id: i64,
    abs: PathBuf,
    size: u64,
    mtime: i64,
    hash: Option<String>,
}

/// Finds files with identical content (same size *and* same BLAKE3 hash).
///
/// Only files that share a size are read; large files are first compared by a
/// partial fingerprint. Computed hashes are cached in the catalog.
///
/// All groups are returned in one page (`cursor` is always `None`). This is
/// deliberate: the Duplicates view computes the wasted-space total, the text
/// filter and its alternative sort orders over the full list, which would be
/// silently wrong over a partial page. The parameter is kept for API stability.
pub fn find_duplicates(_cursor: Option<&str>) -> DupPage {
    let online = online_volumes();

    let candidates: Vec<DupCandidate> = with_store(|s| {
        let mut by_size: HashMap<u64, Vec<&FileRow>> = HashMap::new();
        for f in &s.files {
            if f.size > 0 && !f.missing && online.get(&f.volume_id).copied().unwrap_or(false) {
                by_size.entry(f.size).or_default().push(f);
            }
        }
        by_size
            .into_values()
            .filter(|v| v.len() > 1)
            .flatten()
            .map(|f| DupCandidate {
                id: f.id,
                abs: PathBuf::from(&f.abs_path),
                size: f.size,
                mtime: f.mtime_ns,
                hash: f.content_hash.clone(),
            })
            .collect()
    });

    // Group by size, then narrow with partial hashes, then full hashes.
    let mut by_size: HashMap<u64, Vec<DupCandidate>> = HashMap::new();
    for c in candidates {
        by_size.entry(c.size).or_default().push(c);
    }

    let mut new_hashes: Vec<(i64, u64, i64, String)> = Vec::new();
    let mut by_hash: HashMap<(u64, String), Vec<i64>> = HashMap::new();

    for (size, group) in by_size {
        // Drop files that vanished, and distrust cached hashes of files that changed.
        let group: Vec<DupCandidate> = group
            .into_iter()
            .filter_map(|mut c| {
                let meta = fs::metadata(&c.abs).ok()?;
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos() as i64)
                    .unwrap_or(0);
                if meta.len() != c.size || mtime != c.mtime {
                    if meta.len() != c.size {
                        return None;
                    }
                    c.hash = None;
                    c.mtime = mtime;
                }
                Some(c)
            })
            .collect();
        let (cached, mut uncached): (Vec<DupCandidate>, Vec<DupCandidate>) =
            group.into_iter().partition(|c| c.hash.is_some());

        // For big files, rule out obvious non-duplicates with a cheap fingerprint.
        // (Only safe when nothing in this size bucket is already fully hashed.)
        if size > PARTIAL_BLOCK * 2 && cached.is_empty() && uncached.len() > 1 {
            let mut buckets: HashMap<String, Vec<DupCandidate>> = HashMap::new();
            for c in uncached.drain(..) {
                if let Ok(ph) = partial_hash(&c.abs, size) {
                    buckets.entry(ph).or_default().push(c);
                }
            }
            uncached = buckets.into_values().filter(|b| b.len() > 1).flatten().collect();
        }
        if cached.len() + uncached.len() < 2 {
            continue;
        }

        for c in cached {
            by_hash.entry((size, c.hash.clone().unwrap_or_default())).or_default().push(c.id);
        }
        for c in uncached {
            if let Ok(h) = crate::verify::compute_file_blake3(&c.abs) {
                new_hashes.push((c.id, c.size, c.mtime, h.clone()));
                by_hash.entry((size, h)).or_default().push(c.id);
            }
        }
    }

    if !new_hashes.is_empty() {
        with_store_mut(|s| {
            for (id, size, mtime, h) in &new_hashes {
                // Only cache if the file did not change meanwhile.
                let unchanged = s.files.get(*id).map(|f| f.size == *size && f.mtime_ns == *mtime);
                if unchanged == Some(true) {
                    if let Some(f) = s.files.get_mut(*id) {
                        f.content_hash = Some(h.clone());
                    }
                }
            }
        });
    }

    let mut groups: Vec<DupGroup> = with_store(|s| {
        let idx: HashMap<i64, &FileRow> = s.files.iter().map(|f| (f.id, f)).collect();
        by_hash
            .into_iter()
            .filter(|(_, ids)| ids.len() > 1)
            .map(|((size, hash), ids)| {
                let mut files: Vec<FileRow> = ids
                    .iter()
                    .filter_map(|id| idx.get(id).map(|f| decorate((*f).clone(), &online)))
                    .collect();
                files.sort_by(|a, b| a.abs_path.cmp(&b.abs_path));
                let count = files.len() as u32;
                DupGroup {
                    hash,
                    size,
                    count,
                    wasted: size * (count as u64).saturating_sub(1),
                    files,
                }
            })
            .filter(|g| g.count > 1)
            .collect()
    });

    groups.sort_by(|a, b| b.wasted.cmp(&a.wasted).then_with(|| a.hash.cmp(&b.hash)));
    DupPage { groups, cursor: None }
}

pub fn calculate_stats() -> Stats {
    let online = online_volumes();
    with_store(|s| {
        let files: Vec<&FileRow> = s.files.iter().filter(|f| !f.missing).collect();
        let total_files = files.len() as u64;
        let total_bytes: u64 = files.iter().map(|f| f.size).sum();

        let kinds = [
            Kind::Image,
            Kind::Video,
            Kind::Audio,
            Kind::Pdf,
            Kind::Doc,
            Kind::Archive,
            Kind::Code,
            Kind::Other,
        ];
        let mut acc: HashMap<Kind, (u64, u64)> = HashMap::new();
        for f in &files {
            let e = acc.entry(f.kind.unwrap_or(Kind::Other)).or_insert((0, 0));
            e.0 += 1;
            e.1 += f.size;
        }
        let by_kind = kinds
            .iter()
            .map(|k| {
                let (count, bytes) = acc.get(k).copied().unwrap_or((0, 0));
                KindStat { kind: *k, count, bytes }
            })
            .collect();

        // Partial selection: O(n) instead of sorting/cloning the whole catalog.
        let mut refs: Vec<&FileRow> = files;
        const TOP: usize = 50;
        if refs.len() > TOP {
            refs.select_nth_unstable_by(TOP - 1, |a, b| b.size.cmp(&a.size));
            refs.truncate(TOP);
        }
        refs.sort_by(|a, b| b.size.cmp(&a.size));
        let largest = refs.into_iter().map(|f| decorate(f.clone(), &online)).collect();

        Stats { total_files, total_bytes, by_kind, largest }
    })
}

fn file_path_by_id(file_id: i64) -> Result<PathBuf, String> {
    let p = with_store(|s| s.files.get(file_id).map(|f| f.abs_path.clone()))
        .ok_or_else(|| format!("File #{} is not in the catalog", file_id))?;
    let path = PathBuf::from(p);
    if !path.exists() {
        return Err(format!(
            "File not found on disk (moved, deleted or drive disconnected): {}",
            path.display()
        ));
    }
    Ok(path)
}

/// Returns a `data:` URL with a cached JPEG thumbnail, or None for non-images.
pub fn resolve_thumb_url(file_id: i64) -> Option<String> {
    let path = file_path_by_id(file_id).ok()?;
    if !is_supported_image(&path) {
        return None;
    }
    let meta = fs::metadata(&path).ok()?;
    if meta.len() > 200 * 1024 * 1024 {
        return None;
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let key = blake3::hash(format!("{}|{}|{}", path.display(), meta.len(), mtime).as_bytes())
        .to_hex()
        .to_string();
    let config = ThumbnailConfig {
        output_dir: crate::config::determine_data_dir().join("thumbs"),
        max_dimension: 256,
    };
    let thumb = generate_thumbnail(&path, &key[..32], &config).ok()?;
    let bytes = fs::read(&thumb.path).ok()?;
    use base64::Engine;
    Some(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Open a catalog file with the system's default application.
pub fn open_file_externally(file_id: i64) -> Result<(), String> {
    let path = file_path_by_id(file_id)?;
    open_path_with_system(&path)
}

pub fn open_path_with_system(path: &Path) -> Result<(), String> {
    use std::process::Command;
    #[cfg(windows)]
    let res = Command::new("explorer").arg(path).spawn();
    #[cfg(target_os = "macos")]
    let res = Command::new("open").arg(path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let res = Command::new("xdg-open").arg(path).spawn();
    res.map(|_| ()).map_err(|e| format!("Could not open {}: {}", path.display(), e))
}

/// Show a catalog file selected in the system file manager.
pub fn reveal_file_in_explorer(file_id: i64) -> Result<(), String> {
    let path = file_path_by_id(file_id)?;
    use std::process::Command;
    #[cfg(windows)]
    let res = {
        use std::os::windows::process::CommandExt;
        // explorer needs `/select,"path"` as a single raw argument.
        Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", path.display()))
            .spawn()
    };
    #[cfg(target_os = "macos")]
    let res = Command::new("open").arg("-R").arg(&path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let res = Command::new("xdg-open")
        .arg(path.parent().unwrap_or(Path::new("/")))
        .spawn();
    res.map(|_| ()).map_err(|e| format!("Could not reveal {}: {}", path.display(), e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::isolated_store;
    use tempfile::tempdir;

    fn row(id: i64, abs: &Path, size: u64) -> FileRow {
        FileRow {
            id,
            volume_id: 1,
            rel_path: abs.file_name().unwrap().to_string_lossy().to_string(),
            parent_path: "/".into(),
            name: abs.file_name().unwrap().to_string_lossy().to_string(),
            size,
            abs_path: abs.to_string_lossy().to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn duplicates_require_identical_content_not_just_size() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let d = t.path().join("files");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("a.txt"), b"same-content").unwrap();
        fs::write(d.join("b.txt"), b"same-content").unwrap();
        fs::write(d.join("c.txt"), b"diff-content").unwrap(); // same size, different bytes

        with_store_mut(|s| {
            s.drives.push(crate::volume::DriveInfo {
                id: 1,
                mount_path: Some(d.to_string_lossy().to_string()),
                ..Default::default()
            });
            s.files.push(row(1, &d.join("a.txt"), 12));
            s.files.push(row(2, &d.join("b.txt"), 12));
            s.files.push(row(3, &d.join("c.txt"), 12));
        });

        let page = find_duplicates(None);
        assert_eq!(page.groups.len(), 1);
        let ids: Vec<i64> = page.groups[0].files.iter().map(|f| f.id).collect();
        assert_eq!(ids, vec![1, 2]);
        assert_eq!(page.groups[0].wasted, 12);
    }

    #[test]
    fn large_duplicates_found_via_partial_then_full_hash() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let d = t.path().join("big");
        fs::create_dir_all(&d).unwrap();
        let mut a = vec![7u8; 300_000];
        fs::write(d.join("a.bin"), &a).unwrap();
        fs::write(d.join("b.bin"), &a).unwrap();
        a[150_000] = 9; // differs only in the middle: partial hash collides, full does not
        fs::write(d.join("c.bin"), &a).unwrap();
        with_store_mut(|s| {
            s.drives.push(crate::volume::DriveInfo {
                id: 1,
                mount_path: Some(d.to_string_lossy().to_string()),
                ..Default::default()
            });
            s.files.push(row(1, &d.join("a.bin"), 300_000));
            s.files.push(row(2, &d.join("b.bin"), 300_000));
            s.files.push(row(3, &d.join("c.bin"), 300_000));
        });
        let page = find_duplicates(None);
        assert_eq!(page.groups.len(), 1);
        assert_eq!(page.groups[0].count, 2);
    }

    #[test]
    fn browse_matches_folder_boundaries() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            let mut a = FileRow { id: 1, volume_id: 1, parent_path: "photos".into(), name: "a".into(), ..Default::default() };
            a.rel_path = "photos/a".into();
            let mut b = FileRow { id: 2, volume_id: 1, parent_path: "photos2".into(), name: "b".into(), ..Default::default() };
            b.rel_path = "photos2/b".into();
            let mut c = FileRow { id: 3, volume_id: 1, parent_path: "photos/x".into(), name: "c".into(), ..Default::default() };
            c.rel_path = "photos/x/c".into();
            s.drives.push(crate::volume::DriveInfo { id: 1, ..Default::default() });
            s.files.extend([a, b, c]);
        });
        let page = browse_files(1, "photos", "name", None);
        let ids: Vec<i64> = page.rows.iter().map(|f| f.id).collect();
        assert_eq!(ids, vec![1], "only direct children, and not photos2/");
        let folders = page.folders.unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].name, "x");
        assert_eq!(folders[0].path, "photos/x");
        assert_eq!(folders[0].file_count, 1);

        let root = browse_files(1, "", "name", None);
        assert!(root.rows.is_empty());
        let names: Vec<String> = root.folders.unwrap().into_iter().map(|f| f.name).collect();
        assert_eq!(names, vec!["photos", "photos2"]);
    }

    #[test]
    fn search_is_paged_and_sorted_both_ways() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            for i in 0..(PAGE_SIZE as i64 + 5) {
                s.files.push(FileRow { id: i + 1, name: format!("f{:05}", i), size: i as u64, ..Default::default() });
            }
        });
        let p1 = search_files("", &Filters::default(), "size:asc", None);
        assert_eq!(p1.rows.len(), PAGE_SIZE);
        assert_eq!(p1.total, PAGE_SIZE as u64 + 5);
        assert_eq!(p1.rows[0].size, 0);
        let p2 = search_files("", &Filters::default(), "size:asc", p1.cursor.as_deref());
        assert_eq!(p2.rows.len(), 5);
        assert!(p2.cursor.is_none());
        let d = search_files("", &Filters::default(), "size:desc", None);
        assert_eq!(d.rows[0].size, PAGE_SIZE as u64 + 4);
    }

    #[test]
    fn search_filters_by_tags() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            s.files.push(FileRow { id: 1, name: "a".into(), tag_ids: vec![1, 2], ..Default::default() });
            s.files.push(FileRow { id: 2, name: "b".into(), tag_ids: vec![1], ..Default::default() });
        });
        let mut f = Filters::default();
        f.tag_ids = Some(vec![1, 2]);
        f.tag_mode = Some("all".into());
        assert_eq!(search_files("", &f, "name", None).rows.len(), 1);
        f.tag_mode = Some("any".into());
        assert_eq!(search_files("", &f, "name", None).rows.len(), 2);
    }

    #[test]
    fn search_untagged_only() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            s.files.push(FileRow { id: 1, name: "a".into(), tag_ids: vec![1], ..Default::default() });
            s.files.push(FileRow { id: 2, name: "b".into(), ..Default::default() });
        });
        let f = Filters { untagged: Some(true), ..Default::default() };
        let rows = search_files("", &f, "name", None).rows;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, 2);
    }
}
