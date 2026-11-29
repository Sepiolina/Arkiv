use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use crate::walk::{walk_files, ExemptSet};

use crate::verify::compute_file_blake3;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DiffStatus {
    Identical,
    Modified,
    OnlyInA,
    OnlyInB,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareItem {
    pub rel_path: String,
    pub name: String,
    pub size_a: Option<u64>,
    pub size_b: Option<u64>,
    pub mtime_a: Option<i64>,
    pub mtime_b: Option<i64>,
    pub hash_a: Option<String>,
    pub hash_b: Option<String>,
    pub status: DiffStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareSummary {
    pub total_a: usize,
    pub total_b: usize,
    pub identical: usize,
    pub modified: usize,
    pub only_a: usize,
    pub only_b: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareResult {
    pub path_a: String,
    pub path_b: String,
    pub summary: CompareSummary,
    pub items: Vec<CompareItem>,
    /// True when files with equal size and modified time were also compared
    /// by content ([`compare_directories_with`] with `verify_contents`).
    #[serde(default)]
    pub verified_contents: bool,
}

#[derive(Debug, Clone)]
struct ScannedFileInfo {
    name: String,
    size: u64,
    mtime: i64,
    full_path: PathBuf,
}

fn collect_dir_files<P: AsRef<Path>>(root: P) -> HashMap<String, ScannedFileInfo> {
    let root = root.as_ref();
    let mut files = HashMap::new();
    if !root.exists() || !root.is_dir() {
        return files;
    }

    // Comparison is about the two folders the user picked: only skip system folders.
    let exempt = ExemptSet::default();
    for entry in walk_files(root, &exempt) {
        let full_path = entry.path().to_path_buf();
        let rel_str = if let Ok(rel) = full_path.strip_prefix(root) {
            rel.to_string_lossy().replace('\\', "/")
        } else {
            entry.file_name().to_string_lossy().to_string()
        };

        let name = entry.file_name().to_string_lossy().to_string();
        let metadata = entry.metadata().ok();
        let size = metadata.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime = metadata
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);

        files.insert(
            rel_str,
            ScannedFileInfo {
                name,
                size,
                mtime,
                full_path,
            },
        );
    }
    files
}

/// Fast non-blocking content comparison to avoid freezing on large files
fn fast_compare_files(path_a: &Path, path_b: &Path, size: u64) -> (bool, Option<String>, Option<String>) {
    use std::fs::File;
    use std::io::Read;

    // Small files up to 2MB: compute BLAKE3 checksums
    if size <= 2 * 1024 * 1024 {
        let ha = compute_file_blake3(path_a).ok();
        let hb = compute_file_blake3(path_b).ok();
        let same = match (&ha, &hb) {
            (Some(h1), Some(h2)) => h1 == h2,
            // Unreadable files cannot be confirmed identical.
            _ => false,
        };
        return (same, ha, hb);
    }

    // Large files (>2MB): perform fast header + footer binary verification
    // This avoids locking the thread on gigabytes of sequential hashing
    let check_chunks = || -> std::io::Result<bool> {
        let mut fa = File::open(path_a)?;
        let mut fb = File::open(path_b)?;
        let mut buf_a = [0u8; 16384];
        let mut buf_b = [0u8; 16384];

        let na = fa.read(&mut buf_a)?;
        let nb = fb.read(&mut buf_b)?;
        if na != nb || buf_a[..na] != buf_b[..nb] {
            return Ok(false);
        }

        // Compare trailing chunk
        if size > 32768 {
            use std::io::Seek;
            let offset = size.saturating_sub(16384);
            fa.seek(std::io::SeekFrom::Start(offset))?;
            fb.seek(std::io::SeekFrom::Start(offset))?;
            let na2 = fa.read(&mut buf_a)?;
            let nb2 = fb.read(&mut buf_b)?;
            if na2 != nb2 || buf_a[..na2] != buf_b[..nb2] {
                return Ok(false);
            }
        }
        Ok(true)
    };

    // The head/tail check only rules files *out*. Equal head and tail still
    // need a full content comparison (a change in the middle is common).
    if !check_chunks().unwrap_or(false) {
        return (false, None, None);
    }
    match (
        crate::verify::compute_file_blake3(path_a),
        crate::verify::compute_file_blake3(path_b),
    ) {
        (Ok(a), Ok(b)) => (a == b, Some(a), Some(b)),
        _ => (false, None, None),
    }
}

/// Compare two directory paths on disk and categorize differences.
///
/// Fast mode: files with equal size *and* equal modified time are treated as
/// identical without reading them (what sync tools do by default). Use
/// [`compare_directories_with`] with `verify_contents = true` to compare those
/// by content too.
pub fn compare_directories<P1: AsRef<Path>, P2: AsRef<Path>>(
    dir_a: P1,
    dir_b: P2,
) -> Result<CompareResult, String> {
    compare_directories_with(dir_a, dir_b, false)
}

/// Like [`compare_directories`]. With `verify_contents`, every pair of
/// same-size files is compared by content (head/tail check first, then
/// BLAKE3), so edits that keep both size and timestamp are found as well.
pub fn compare_directories_with<P1: AsRef<Path>, P2: AsRef<Path>>(
    dir_a: P1,
    dir_b: P2,
    verify_contents: bool,
) -> Result<CompareResult, String> {
    let p_a = dir_a.as_ref();
    let p_b = dir_b.as_ref();

    if !p_a.exists() {
        return Err(format!("Directory A does not exist: {}", p_a.display()));
    }
    if !p_b.exists() {
        return Err(format!("Directory B does not exist: {}", p_b.display()));
    }

    let files_a = collect_dir_files(p_a);
    let files_b = collect_dir_files(p_b);

    let mut all_rel_paths: HashSet<String> = HashSet::new();
    for k in files_a.keys() {
        all_rel_paths.insert(k.clone());
    }
    for k in files_b.keys() {
        all_rel_paths.insert(k.clone());
    }

    let mut items = Vec::new();
    let mut identical_count = 0;
    let mut modified_count = 0;
    let mut only_a_count = 0;
    let mut only_b_count = 0;

    for rel in all_rel_paths {
        match (files_a.get(&rel), files_b.get(&rel)) {
            (Some(fa), Some(fb)) => {
                let name = fa.name.clone();

                // Fast check: If sizes differ, files are definitely modified
                let (status, hash_a, hash_b) = if fa.size != fb.size {
                    modified_count += 1;
                    (DiffStatus::Modified, None, None)
                } else if fa.size == 0 || (!verify_contents && fa.mtime == fb.mtime) {
                    // Identical size and timestamp -> Identical (fast mode)
                    identical_count += 1;
                    (DiffStatus::Identical, None, None)
                } else {
                    // Same size and (different timestamp or verifying) -> content compare
                    let (is_same, ha, hb) = fast_compare_files(&fa.full_path, &fb.full_path, fa.size);
                    if is_same {
                        identical_count += 1;
                        (DiffStatus::Identical, ha, hb)
                    } else {
                        modified_count += 1;
                        (DiffStatus::Modified, ha, hb)
                    }
                };

                items.push(CompareItem {
                    rel_path: rel,
                    name,
                    size_a: Some(fa.size),
                    size_b: Some(fb.size),
                    mtime_a: Some(fa.mtime),
                    mtime_b: Some(fb.mtime),
                    hash_a,
                    hash_b,
                    status,
                });
            }
            (Some(fa), None) => {
                only_a_count += 1;
                items.push(CompareItem {
                    rel_path: rel,
                    name: fa.name.clone(),
                    size_a: Some(fa.size),
                    size_b: None,
                    mtime_a: Some(fa.mtime),
                    mtime_b: None,
                    hash_a: None,
                    hash_b: None,
                    status: DiffStatus::OnlyInA,
                });
            }
            (None, Some(fb)) => {
                only_b_count += 1;
                items.push(CompareItem {
                    rel_path: rel,
                    name: fb.name.clone(),
                    size_a: None,
                    size_b: Some(fb.size),
                    mtime_a: None,
                    mtime_b: Some(fb.mtime),
                    hash_a: None,
                    hash_b: None,
                    status: DiffStatus::OnlyInB,
                });
            }
            (None, None) => {}
        }
    }

    items.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

    Ok(CompareResult {
        verified_contents: verify_contents,
        path_a: p_a.to_string_lossy().to_string(),
        path_b: p_b.to_string_lossy().to_string(),
        summary: CompareSummary {
            total_a: files_a.len(),
            total_b: files_b.len(),
            identical: identical_count,
            modified: modified_count,
            only_a: only_a_count,
            only_b: only_b_count,
        },
        items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn detects_change_in_middle_of_same_size_file() {
        let t = tempdir().unwrap();
        let (a, b) = (t.path().join("a"), t.path().join("b"));
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        let mut data = vec![1u8; 100_000];
        fs::write(a.join("f.bin"), &data).unwrap();
        data[50_000] = 2;
        std::thread::sleep(std::time::Duration::from_millis(1100));
        fs::write(b.join("f.bin"), &data).unwrap();
        fs::write(a.join("only_a.txt"), b"a").unwrap();

        let r = compare_directories(&a, &b).unwrap();
        assert_eq!(r.summary.modified, 1);
        assert_eq!(r.summary.only_a, 1);
        assert_eq!(r.summary.identical, 0);
    }

    #[test]
    fn classifies_identical_modified_and_unique_files() {
        let t = tempfile::tempdir().unwrap();
        let (a, b) = (t.path().join("a"), t.path().join("b"));
        std::fs::create_dir_all(a.join("sub")).unwrap();
        std::fs::create_dir_all(b.join("sub")).unwrap();

        std::fs::write(a.join("same.txt"), b"same").unwrap();
        std::fs::write(b.join("same.txt"), b"same").unwrap();
        std::fs::write(a.join("sub/size.txt"), b"short").unwrap();
        std::fs::write(b.join("sub/size.txt"), b"much longer").unwrap();
        std::fs::write(a.join("only_a.txt"), b"a").unwrap();
        std::fs::write(b.join("only_b.txt"), b"b").unwrap();

        let r = compare_directories(&a, &b).unwrap();
        let status = |rel: &str| r.items.iter().find(|i| i.rel_path == rel).unwrap().status;
        assert_eq!(status("only_a.txt"), DiffStatus::OnlyInA);
        assert_eq!(status("only_b.txt"), DiffStatus::OnlyInB);
        assert_eq!(status("sub/size.txt"), DiffStatus::Modified);
        assert_eq!(r.summary.only_a, 1);
        assert_eq!(r.summary.only_b, 1);
        assert_eq!(r.summary.modified, 1);
        assert_eq!(r.summary.total_a, 3);
        assert_eq!(r.summary.total_b, 3);
        // Results are sorted by relative path.
        let paths: Vec<_> = r.items.iter().map(|i| i.rel_path.clone()).collect();
        let mut sorted = paths.clone();
        sorted.sort();
        assert_eq!(paths, sorted);
    }

    #[test]
    fn verify_contents_finds_edits_that_keep_size_and_timestamp() {
        let t = tempdir().unwrap();
        let (a, b) = (t.path().join("a"), t.path().join("b"));
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        fs::write(a.join("doc.txt"), b"version-1").unwrap();
        fs::write(b.join("doc.txt"), b"version-2").unwrap();
        fs::write(a.join("same.txt"), b"unchanged").unwrap();
        fs::write(b.join("same.txt"), b"unchanged").unwrap();
        // Give both copies the exact same modified time.
        let when = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        for p in [a.join("doc.txt"), b.join("doc.txt"), a.join("same.txt"), b.join("same.txt")] {
            fs::File::options().write(true).open(&p).unwrap().set_modified(when).unwrap();
        }

        let fast = compare_directories(&a, &b).unwrap();
        assert_eq!(fast.summary.identical, 2, "fast mode trusts size + timestamp");
        assert!(!fast.verified_contents);

        let deep = compare_directories_with(&a, &b, true).unwrap();
        assert!(deep.verified_contents);
        let status = |rel: &str| deep.items.iter().find(|i| i.rel_path == rel).unwrap().status;
        assert_eq!(status("doc.txt"), DiffStatus::Modified);
        assert_eq!(status("same.txt"), DiffStatus::Identical);
    }

    #[test]
    fn missing_directory_is_an_error() {
        let t = tempfile::tempdir().unwrap();
        let err = compare_directories(t.path(), t.path().join("nope")).unwrap_err();
        assert!(err.contains("Directory B does not exist"));
    }
}
