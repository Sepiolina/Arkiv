use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::ArkivError;
use crate::store::{with_store, with_store_mut};
use crate::walk::path_key;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VerifyReport {
    pub checked: u64,
    pub ok: u64,
    pub changed: u64,
    pub missing: u64,
    pub unreadable: u64,
    #[serde(default)]
    pub changed_ids: Vec<i64>,
    #[serde(default)]
    pub missing_ids: Vec<i64>,
    #[serde(default)]
    pub unreadable_ids: Vec<i64>,
}

/// Computes the BLAKE3 hash of a file on disk using a caller-owned buffer,
/// supporting cancellation and live byte-level progress updates.
///
/// Returns `Ok(None)` if `cancel` is set before finishing.
pub(crate) fn compute_file_blake3_with_buf(
    path: &Path,
    buf: &mut [u8],
    cancel: &AtomicBool,
    bytes_done: &AtomicU64,
) -> io::Result<Option<String>> {
    let mut file = fs::File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(None);
        }
        let n = file.read(buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        bytes_done.fetch_add(n as u64, Ordering::Relaxed);
    }
    Ok(Some(hasher.finalize().to_hex().to_string()))
}

/// Computes the BLAKE3 hash of a file on disk (hex). This is the one content
/// hash used everywhere in Arkiv. Read-only operation.
pub fn compute_file_blake3<P: AsRef<Path>>(path: P) -> io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    // 1 MiB heap buffer: measurably faster than 64 KiB on large files.
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    Ok(format!("{}", hasher.finalize()))
}

/// Verifies the integrity of indexed files under a root (`0` = all roots).
///
/// The first verification of a file records its BLAKE3 baseline. Later runs
/// report files whose content no longer matches the baseline (bit rot,
/// silent modification), files that disappeared, and unreadable files.
/// Files are never modified; only baselines are stored in the catalog.
pub fn verify_root_files(root_id: i64) -> Result<VerifyReport, ArkivError> {
    let targets: Vec<(i64, PathBuf, Option<String>, u64, i64)> = with_store(|s| {
        if root_id != 0 && !s.roots.iter().any(|r| r.id == root_id) {
            return Err(ArkivError::NotFound(format!("Root #{}", root_id)));
        }
        let root_key = s
            .roots
            .iter()
            .find(|r| r.id == root_id)
            .map(|r| path_key(Path::new(&r.rel_path)));
        let rows = match &root_key {
            None => s.files.all(),
            Some(rk) => s.files.select("files.root_id = ?1 OR path_within(files.abs_path, ?2)", &[&root_id, rk]),
        };
        Ok(rows
            .into_iter()
            .map(|f| (f.id, PathBuf::from(&f.abs_path), f.content_hash.clone(), f.size, f.mtime_ns))
            .collect())
    })?;

    let mut report = VerifyReport::default();
    let mut baselines: Vec<(i64, String)> = Vec::new();

    for (id, path, stored, _size, _mtime) in targets {
        // Files on a disconnected drive are offline, not missing.
        if !path.exists() {
            let drive_online = with_store(|s| {
                s.volume_for_path(&path)
                    .and_then(|v| v.mount_path.clone())
                    .map(|m| Path::new(&m).is_dir())
                    .unwrap_or(false)
            });
            if !drive_online {
                continue;
            }
            report.checked += 1;
            report.missing += 1;
            report.missing_ids.push(id);
            continue;
        }
        report.checked += 1;
        match compute_file_blake3(&path) {
            Ok(current) => match stored {
                Some(ref h) if !h.eq_ignore_ascii_case(&current) => {
                    report.changed += 1;
                    report.changed_ids.push(id);
                }
                Some(_) => report.ok += 1,
                None => {
                    report.ok += 1;
                    baselines.push((id, current));
                }
            },
            Err(_) => {
                report.unreadable += 1;
                report.unreadable_ids.push(id);
            }
        }
    }

    let missing: Vec<i64> = report.missing_ids.clone();
    if !baselines.is_empty() || !missing.is_empty() {
        with_store_mut(|s| {
            for (id, h) in &baselines {
                if let Some(mut f) = s.files.get_mut(*id) {
                    f.content_hash = Some(h.clone());
                }
            }
            s.files.update_ids(&missing, |f| f.missing = true);
        });
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_compute_file_blake3() {
        let temp = TempDir::new().unwrap();
        let file_path = temp.path().join("test_blake3.txt");
        fs::write(&file_path, b"Arkiv verification hash test").unwrap();

        let hash1 = compute_file_blake3(&file_path).unwrap();
        let hash2 = compute_file_blake3(&file_path).unwrap();

        assert_eq!(hash1, hash2);
        assert_eq!(hash1.len(), 64);
    }

    #[test]
    fn verify_records_baseline_then_detects_changes() {
        let temp = TempDir::new().unwrap();
        let _g = crate::store::test_support::isolated_store(temp.path());
        let d = temp.path().join("root");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("a.txt"), b"original").unwrap();
        let root = crate::volume::add_new_root(d.to_str().unwrap()).unwrap();
        crate::scan::scan_root_into_catalog(root.id, None, &Default::default(), |_| {}).unwrap();

        let r1 = verify_root_files(root.id).unwrap();
        assert_eq!((r1.checked, r1.ok, r1.changed), (1, 1, 0));

        fs::write(d.join("a.txt"), b"tampered").unwrap();
        let r2 = verify_root_files(root.id).unwrap();
        assert_eq!(r2.changed, 1);

        fs::remove_file(d.join("a.txt")).unwrap();
        let r3 = verify_root_files(root.id).unwrap();
        assert_eq!(r3.missing, 1);
    }
}
