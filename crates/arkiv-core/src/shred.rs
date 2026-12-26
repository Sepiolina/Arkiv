//! Safe delete ("shred"): overwrite a file's contents before deleting it, so
//! it cannot be brought back with undelete or recovery tools.
//!
//! For each file:
//! 1. make it writable, then overwrite every byte in place (1 pass of random
//!    data, or 3 passes: zeros, ones, random), flushing to the disk after
//!    each pass;
//! 2. truncate it to zero length;
//! 3. rename it to a random name (so the old name is not left in the
//!    directory), then delete it.
//!
//! Folders are processed contents first, then renamed and removed.
//! Symbolic links are deleted, never followed.
//!
//! What overwriting cannot guarantee (shown to the user before shredding):
//! SSDs and USB flash drives remap writes (wear levelling), copy-on-write
//! filesystems (APFS, Btrfs, ZFS) write new data elsewhere, and backups,
//! snapshots and cloud sync may hold copies. Full-disk encryption is the
//! reliable answer there.

use std::fs::{self, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use rand::{RngCore, SeedableRng};
use serde::{Deserialize, Serialize};

use crate::error::ArkivError;
use crate::walk::{canonical, is_within, path_key};

const BUF: usize = 1 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShredMethod {
    /// One pass of random data. Enough for any modern hard disk.
    Quick,
    /// Zeros, ones, then random data.
    Thorough,
}

impl ShredMethod {
    pub fn parse(s: &str) -> Result<Self, ArkivError> {
        match s {
            "quick" => Ok(ShredMethod::Quick),
            "thorough" => Ok(ShredMethod::Thorough),
            other => Err(ArkivError::InvalidOperation(format!("Unknown method: {other}"))),
        }
    }
    fn passes(self) -> &'static [Pass] {
        match self {
            ShredMethod::Quick => &[Pass::Random],
            ShredMethod::Thorough => &[Pass::Fill(0x00), Pass::Fill(0xFF), Pass::Random],
        }
    }
}

#[derive(Clone, Copy)]
enum Pass {
    Fill(u8),
    Random,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShredReport {
    pub files: usize,
    pub folders: usize,
    pub bytes: u64,
    /// (path, reason)
    pub failed: Vec<(String, String)>,
}

/// What a selection holds, for the confirmation dialog.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShredPreview {
    pub files: usize,
    pub folders: usize,
    pub bytes: u64,
    /// Paths that will be refused (system folders, Arkiv's own data).
    pub refused: Vec<(String, String)>,
}

// ==================== Safety ====================

/// Folders that must never be shredded, whatever the user picks.
fn protected_paths() -> Vec<PathBuf> {
    let mut v = vec![crate::config::get_app_home_dir(), crate::config::determine_data_dir()];
    for var in ["HOME", "USERPROFILE", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "APPDATA", "LOCALAPPDATA"] {
        if let Some(p) = std::env::var_os(var) {
            v.push(PathBuf::from(p));
        }
    }
    for p in ["/", "/bin", "/boot", "/dev", "/etc", "/home", "/lib", "/opt", "/proc", "/root", "/sbin", "/sys", "/usr", "/var", "/System", "/Library", "/Applications", "/Users", "/Volumes", "/media", "/mnt"] {
        v.push(PathBuf::from(p));
    }
    if let Some(Ok(home)) = std::env::var_os("HOME").map(|h| PathBuf::from(h).canonicalize()) {
        for sub in ["Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos", "Movies", "Library"] {
            v.push(home.join(sub));
        }
    }
    v
}

/// Why `p` may not be shredded, if it may not.
pub fn refusal_reason(p: &Path) -> Option<String> {
    let key = path_key(&canonical(p));
    // A bare drive or volume root ("C:\", "/", "E:").
    if p.parent().is_none() || canonical(p).parent().is_none() {
        return Some("Whole drives can't be shredded.".into());
    }
    for prot in protected_paths() {
        let pk = path_key(&canonical(&prot));
        if key == pk {
            return Some("This is a system or personal top-level folder.".into());
        }
        // Never anything that contains Arkiv itself, and nothing inside its
        // data folder (the catalog). Other files next to a portable Arkiv
        // are fine.
        if prot == crate::config::get_app_home_dir() && is_within(&pk, &key) {
            return Some("This folder holds Arkiv itself.".into());
        }
        if prot == crate::config::determine_data_dir() && (is_within(&pk, &key) || is_within(&key, &pk)) {
            return Some("This is part of Arkiv's catalog.".into());
        }
    }
    None
}

// ==================== Core ====================

fn make_writable(p: &Path) {
    if let Ok(md) = fs::symlink_metadata(p) {
        let mut perm = md.permissions();
        if perm.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            perm.set_readonly(false);
            let _ = fs::set_permissions(p, perm);
        }
    }
}

/// A random name of the same shape, in the same folder.
fn random_sibling(p: &Path) -> PathBuf {
    let dir = p.parent().unwrap_or(Path::new("."));
    loop {
        let name = hex::encode(rand::random::<[u8; 12]>());
        let c = dir.join(name);
        if !c.exists() {
            return c;
        }
    }
}

fn overwrite(p: &Path, method: ShredMethod, progress: &mut dyn FnMut(u64)) -> io::Result<u64> {
    let mut f = OpenOptions::new().write(true).open(p)?;
    let len = f.metadata()?.len();
    let mut buf = vec![0u8; BUF];
    let mut rng = rand::rngs::StdRng::from_rng(rand::rngs::OsRng).map_err(io::Error::other)?;
    for pass in method.passes() {
        f.seek(SeekFrom::Start(0))?;
        if let Pass::Fill(b) = pass {
            buf.fill(*b);
        }
        let mut left = len;
        while left > 0 {
            let n = left.min(BUF as u64) as usize;
            if let Pass::Random = pass {
                rng.fill_bytes(&mut buf[..n]);
            }
            f.write_all(&buf[..n])?;
            left -= n as u64;
            progress(n as u64);
        }
        f.flush()?;
        f.sync_all()?;
    }
    f.set_len(0)?;
    f.sync_all()?;
    Ok(len)
}

/// Shred one file. Symbolic links are removed without touching their target.
pub fn shred_file(p: &Path, method: ShredMethod) -> io::Result<u64> {
    shred_file_with(p, method, &mut |_| {})
}

fn shred_file_with(p: &Path, method: ShredMethod, progress: &mut dyn FnMut(u64)) -> io::Result<u64> {
    let md = fs::symlink_metadata(p)?;
    if md.file_type().is_symlink() {
        fs::remove_file(p)?;
        return Ok(0);
    }
    if !md.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
    }
    // The small picture Arkiv kept of it must go too.
    if let Some(picture) = crate::preview::kept_picture_of(p, &md) {
        overwrite(&picture, method, &mut |_| {})?;
        fs::remove_file(&picture)?;
    }
    make_writable(p);
    let len = overwrite(p, method, progress)?;
    let hidden = random_sibling(p);
    let target = if fs::rename(p, &hidden).is_ok() { hidden } else { p.to_path_buf() };
    fs::remove_file(&target)?;
    Ok(len)
}

/// Count what `paths` hold (without following links).
pub fn preview_shred(paths: &[PathBuf]) -> ShredPreview {
    let mut out = ShredPreview::default();
    for p in paths {
        if let Some(why) = refusal_reason(p) {
            out.refused.push((p.display().to_string(), why));
            continue;
        }
        match fs::symlink_metadata(p) {
            Ok(md) if md.is_dir() => {
                for e in walkdir::WalkDir::new(p).follow_links(false).into_iter().filter_map(|e| e.ok()) {
                    if e.file_type().is_dir() {
                        out.folders += 1;
                    } else {
                        out.files += 1;
                        if e.file_type().is_file() {
                            out.bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                        }
                    }
                }
            }
            Ok(md) => {
                out.files += 1;
                if md.is_file() {
                    out.bytes += md.len();
                }
            }
            Err(e) => out.refused.push((p.display().to_string(), e.to_string())),
        }
    }
    out
}

/// Shred files and folders. `progress(bytes_done, bytes_total, current)`.
/// Paths that fail are reported; the rest carry on. Folders are only
/// removed when everything inside them was shredded.
pub fn shred_paths(
    paths: &[PathBuf],
    method: ShredMethod,
    progress: &mut dyn FnMut(u64, u64, &str),
) -> ShredReport {
    let preview = preview_shred(paths);
    let total = preview.bytes * method.passes().len() as u64;
    let mut done = 0u64;
    let mut report = ShredReport { failed: preview.refused.clone(), ..Default::default() };
    let refused: Vec<String> = preview.refused.iter().map(|(p, _)| p.clone()).collect();

    for p in paths {
        if refused.contains(&p.display().to_string()) {
            continue;
        }
        let is_dir = fs::symlink_metadata(p).map(|m| m.is_dir()).unwrap_or(false);
        let files: Vec<PathBuf> = if is_dir {
            walkdir::WalkDir::new(p)
                .follow_links(false)
                .into_iter()
                .filter_map(|e| e.ok())
                .filter(|e| !e.file_type().is_dir())
                .map(|e| e.into_path())
                .collect()
        } else {
            vec![p.clone()]
        };
        for f in files {
            let name = f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            progress(done, total, &name);
            match shred_file_with(&f, method, &mut |n| {
                done += n;
            }) {
                Ok(len) => {
                    report.files += 1;
                    report.bytes += len;
                }
                Err(e) => report.failed.push((f.display().to_string(), e.to_string())),
            }
        }
        if is_dir {
            // Deepest first; rename each to a random name before removing it.
            let mut dirs: Vec<PathBuf> = walkdir::WalkDir::new(p)
                .follow_links(false)
                .contents_first(true)
                .into_iter()
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_dir())
                .map(|e| e.into_path())
                .collect();
            dirs.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
            for d in dirs {
                make_writable(&d);
                let hidden = random_sibling(&d);
                let target = if fs::rename(&d, &hidden).is_ok() { hidden } else { d.clone() };
                match fs::remove_dir(&target) {
                    Ok(()) => report.folders += 1,
                    Err(e) => {
                        // Put the name back so the user can find what is left.
                        if target != d {
                            let _ = fs::rename(&target, &d);
                        }
                        report.failed.push((d.display().to_string(), format!("Folder not removed: {e}")));
                    }
                }
            }
        }
    }
    progress(total, total, "");
    report
}

// ==================== Catalog integration ====================

/// Drop catalog rows for files that no longer exist under any of `paths`.
pub fn forget_missing_under(paths: &[PathBuf]) -> usize {
    let keys: Vec<String> = paths.iter().map(|p| path_key(&canonical(p))).collect();
    crate::store::with_store_mut(|s| {
        s.files.retain(|f| {
            let k = path_key(Path::new(&f.abs_path));
            let under = keys.iter().any(|pk| k == *pk || is_within(&k, pk));
            !(under && !Path::new(&f.abs_path).exists())
        })
    })
}

/// Shred files or folders picked from disk, and forget them in the catalog.
pub fn shred_and_forget(paths: &[PathBuf], method: ShredMethod, progress: &mut dyn FnMut(u64, u64, &str)) -> ShredReport {
    // Resolve before shredding: canonical() needs the path to exist.
    let resolved: Vec<PathBuf> = paths.iter().map(|p| canonical(p)).collect();
    let report = shred_paths(paths, method, progress);
    if !crate::store::catalog_status().locked {
        forget_missing_under(&resolved);
    }
    report
}

/// Shred cataloged files by id and remove them from the catalog.
pub fn shred_catalog_files(ids: &[i64], method: ShredMethod, progress: &mut dyn FnMut(u64, u64, &str)) -> ShredReport {
    let paths: Vec<PathBuf> = crate::store::with_store(|s| {
        ids.iter().filter_map(|id| s.files.get(*id)).map(|f| PathBuf::from(f.abs_path)).collect()
    });
    let present: Vec<PathBuf> = paths.iter().filter(|p| fs::symlink_metadata(p).is_ok()).cloned().collect();
    let report = shred_paths(&present, method, progress);
    let gone: std::collections::HashSet<i64> = ids.iter().copied().collect();
    crate::store::with_store_mut(|s| {
        s.files.retain(|f| !(gone.contains(&f.id) && !Path::new(&f.abs_path).exists()));
    });
    report
}

// ==================== Arkiv trash ====================

/// Every `.arkiv_trash` folder Arkiv can see right now, plus the fallback
/// trash in its data folder.
fn trash_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = crate::store::with_store(|s| {
        s.drives
            .iter()
            .filter_map(|d| d.mount_path.as_ref())
            .map(|m| Path::new(m).join(".arkiv_trash"))
            .collect()
    });
    dirs.push(crate::config::determine_data_dir().join("trash"));
    dirs.sort();
    dirs.dedup();
    dirs.into_iter().filter(|d| d.is_dir()).collect()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrashSummary {
    pub files: usize,
    pub bytes: u64,
    pub locations: Vec<String>,
}

pub fn trash_summary() -> TrashSummary {
    let dirs = trash_dirs();
    let mut s = TrashSummary { locations: dirs.iter().map(|d| d.display().to_string()).collect(), ..Default::default() };
    for d in &dirs {
        for e in walkdir::WalkDir::new(d).follow_links(false).into_iter().filter_map(|e| e.ok()) {
            if e.file_type().is_file() {
                s.files += 1;
                s.bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    s
}

/// Shred everything in Arkiv's trash. Those deletions can no longer be undone.
pub fn empty_trash(method: ShredMethod, progress: &mut dyn FnMut(u64, u64, &str)) -> ShredReport {
    let dirs = trash_dirs();
    // Shred the contents, keep the (now empty) trash folders themselves.
    let mut items = Vec::new();
    for d in &dirs {
        if let Ok(rd) = fs::read_dir(d) {
            items.extend(rd.filter_map(|e| e.ok()).map(|e| e.path()));
        }
    }
    shred_paths(&items, method, progress)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn file_is_overwritten_before_it_is_removed() {
        let t = tempdir().unwrap();
        let p = t.path().join("secret.txt");
        fs::write(&p, b"top secret contents").unwrap();
        // Overwrite only, to look at the bytes.
        let len = overwrite(&p, ShredMethod::Thorough, &mut |_| {}).unwrap();
        assert_eq!(len, 19);
        assert_eq!(fs::metadata(&p).unwrap().len(), 0);
        fs::write(&p, b"again").unwrap();
        assert_eq!(shred_file(&p, ShredMethod::Quick).unwrap(), 5);
        assert!(!p.exists());
        assert_eq!(fs::read_dir(t.path()).unwrap().count(), 0, "no renamed leftovers");
    }

    #[test]
    fn folders_are_shredded_recursively_and_links_not_followed() {
        let t = tempdir().unwrap();
        let outside = t.path().join("keep.txt");
        fs::write(&outside, b"keep me").unwrap();
        let d = t.path().join("Private");
        fs::create_dir_all(d.join("a/b")).unwrap();
        fs::write(d.join("x.bin"), vec![1u8; 3 * BUF + 5]).unwrap();
        fs::write(d.join("a/b/y.txt"), b"y").unwrap();
        let ro = d.join("a/readonly.txt");
        fs::write(&ro, b"ro").unwrap();
        let mut perm = fs::metadata(&ro).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(&ro, perm).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, d.join("link")).unwrap();

        let pv = preview_shred(&[d.clone()]);
        assert_eq!(pv.folders, 3);
        assert!(pv.refused.is_empty());

        let mut last = (0, 0);
        let r = shred_paths(&[d.clone()], ShredMethod::Thorough, &mut |done, total, _| last = (done, total));
        assert!(r.failed.is_empty(), "{:?}", r.failed);
        assert_eq!(r.folders, 3);
        assert_eq!(r.bytes, 3 * BUF as u64 + 5 + 1 + 2);
        assert_eq!(last.0, last.1);
        assert!(!d.exists());
        assert_eq!(fs::read(&outside).unwrap(), b"keep me", "symlink target untouched");
        assert_eq!(fs::read_dir(t.path()).unwrap().count(), 1);
    }

    #[test]
    fn dangerous_paths_are_refused() {
        assert!(refusal_reason(Path::new("/")).is_some());
        if let Some(home) = std::env::var_os("HOME") {
            assert!(refusal_reason(Path::new(&home)).is_some());
        }
        // Anything that contains Arkiv itself.
        let app = crate::config::get_app_home_dir();
        if let Some(parent) = app.parent() {
            assert!(refusal_reason(parent).is_some());
        }
        let t = tempdir().unwrap();
        assert!(refusal_reason(t.path()).is_none());
        let r = shred_paths(&[PathBuf::from("/")], ShredMethod::Quick, &mut |_, _, _| {});
        assert_eq!(r.files, 0);
        assert_eq!(r.failed.len(), 1);
    }

    #[test]
    fn missing_paths_are_reported_not_fatal() {
        let t = tempdir().unwrap();
        let ok = t.path().join("a.txt");
        fs::write(&ok, b"a").unwrap();
        let r = shred_paths(&[t.path().join("nope"), ok.clone()], ShredMethod::Quick, &mut |_, _, _| {});
        assert_eq!(r.files, 1);
        assert_eq!(r.failed.len(), 1);
        assert!(!ok.exists());
    }
}
