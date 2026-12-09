//! Shared directory walking logic used by scanning, comparison and the CLI.
//!
//! Centralising this avoids the subtle bugs of several hand-rolled walkers
//! (e.g. `filter_entry` must be called on `WalkDir::into_iter()`, not on
//! `WalkDir`) and lets every caller skip the same system/internal folders.

use std::path::{Path, PathBuf};

use walkdir::{DirEntry, WalkDir};

/// Directory names that are never descended into.
pub fn is_skipped_dir_name(name: &str) -> bool {
    name.starts_with('$')
        || name.eq_ignore_ascii_case("System Volume Information")
        || name.eq_ignore_ascii_case("Recovery")
        || name.eq_ignore_ascii_case("Config.Msi")
        || name.eq_ignore_ascii_case("node_modules")
        || name.eq_ignore_ascii_case(".git")
        || name == ".arkiv_thumbs"
        || name == ".arkiv_trash"
        || name == ".Trashes"
        || name == ".Spotlight-V100"
        || name == ".fseventsd"
        || name == "lost+found"
}

/// File names that are never indexed.
pub fn is_skipped_file_name(name: &str) -> bool {
    name.starts_with('$')
        || name.eq_ignore_ascii_case("pagefile.sys")
        || name.eq_ignore_ascii_case("swapfile.sys")
        || name.eq_ignore_ascii_case("hiberfil.sys")
        || name.eq_ignore_ascii_case("dumpstack.log")
        || name.eq_ignore_ascii_case("dumpstack.log.tmp")
        || name == ".arkiv_cache.json"
        || name == crate::volume::VOLUME_MARKER
        || name == crate::vault::VAULT_HEADER
        || name.ends_with(".akv")
        || name == ".DS_Store"
}

/// Strip the Windows verbatim prefix (`\\?\`) that `canonicalize` adds, so that
/// paths stay readable and comparable with user-entered paths.
pub fn simplify_path(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest.to_string());
    }
    p
}

/// Best-effort canonical form of a path (falls back to the input when the path
/// does not exist).
pub fn canonical(p: &Path) -> PathBuf {
    match p.canonicalize() {
        Ok(c) => simplify_path(c),
        Err(_) => p.to_path_buf(),
    }
}

/// Normalised string key used for prefix comparisons.
pub fn path_key(p: &Path) -> String {
    let mut s = p.to_string_lossy().replace('\\', "/");
    if let Some(rest) = s.strip_prefix("//?/") {
        s = rest.to_string();
    }
    if cfg!(windows) || cfg!(target_os = "macos") {
        s = s.to_lowercase();
    }
    let trimmed = s.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Returns true when `child` equals `parent` or lies inside it.
pub fn is_within(child_key: &str, parent_key: &str) -> bool {
    if parent_key == "/" {
        return child_key.starts_with('/');
    }
    child_key == parent_key
        || (child_key.len() > parent_key.len()
            && child_key.starts_with(parent_key)
            && child_key.as_bytes()[parent_key.len()] == b'/')
}

/// A pre-normalised set of exempted paths (computed once per scan instead of
/// once per file).
#[derive(Debug, Clone, Default)]
pub struct ExemptSet {
    keys: Vec<String>,
}

impl ExemptSet {
    /// Each path is kept both as written and with symlinks resolved, so it
    /// matches however the scanned folder was reached.
    pub fn new(paths: &[PathBuf]) -> Self {
        let mut keys: Vec<String> = Vec::new();
        for p in paths {
            for k in [path_key(p), path_key(&canonical(p))] {
                if !k.is_empty() && !keys.contains(&k) {
                    keys.push(k);
                }
            }
        }
        Self { keys }
    }

    pub fn from_config() -> Self {
        Self::new(&crate::config::get_exempted_scan_paths())
    }

    pub fn contains(&self, p: &Path) -> bool {
        if self.keys.is_empty() {
            return false;
        }
        let k = path_key(p);
        self.keys.iter().any(|ex| is_within(&k, ex))
    }

    /// True when the scan root itself is exempted (scanning would find nothing).
    pub fn covers_root(&self, root: &Path) -> bool {
        self.contains(root) || self.contains(&canonical(root))
    }

    /// `p` lies under the walked `root`; check it as written and as it reads
    /// under the root's resolved location (`canon_root`), without touching
    /// the disk again.
    fn contains_walked(&self, root: &Path, canon_root: &Path, p: &Path) -> bool {
        if self.keys.is_empty() {
            return false;
        }
        if self.contains(p) {
            return true;
        }
        match p.strip_prefix(root) {
            Ok(rel) => self.contains(&canon_root.join(rel)),
            Err(_) => false,
        }
    }
}

/// Walk `root` recursively and yield regular files only.
///
/// * Never follows symlinks / junctions (avoids loops on NTFS).
/// * Skips system folders and anything in `exempt` (unless the root itself is
///   exempt, in which case the caller explicitly asked for it).
/// * Silently skips unreadable entries instead of aborting.
pub fn walk_files<'a>(
    root: &'a Path,
    exempt: &'a ExemptSet,
) -> impl Iterator<Item = DirEntry> + 'a {
    let honour_exempt = !exempt.covers_root(root);
    let canon_root = canonical(root);
    let canon_root2 = canon_root.clone();
    WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(move |entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_dir() {
                let name = entry.file_name().to_string_lossy();
                if is_skipped_dir_name(&name) {
                    return false;
                }
                // Secure folders hold only ciphertext; never index them.
                if entry.path().join(crate::vault::VAULT_HEADER).is_file() {
                    return false;
                }
                if honour_exempt && exempt.contains_walked(root, &canon_root, entry.path()) {
                    return false;
                }
            }
            true
        })
        .filter_map(|r| r.ok())
        .filter(move |entry| {
            if !entry.file_type().is_file() {
                return false;
            }
            let name = entry.file_name().to_string_lossy();
            if is_skipped_file_name(&name) {
                return false;
            }
            !(honour_exempt && exempt.contains_walked(root, &canon_root2, entry.path()))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn walks_files_and_skips_internal_dirs() {
        let t = tempdir().unwrap();
        let root = t.path();
        fs::create_dir_all(root.join("a/b")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join(".arkiv_trash")).unwrap();
        fs::write(root.join("a/b/one.txt"), b"1").unwrap();
        fs::write(root.join("two.txt"), b"2").unwrap();
        fs::write(root.join(".git/HEAD"), b"x").unwrap();
        fs::write(root.join(".arkiv_trash/old.txt"), b"x").unwrap();

        let ex = ExemptSet::default();
        let mut names: Vec<String> = walk_files(root, &ex)
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        assert_eq!(names, vec!["one.txt", "two.txt"]);
    }

    #[test]
    fn exempt_subdir_is_skipped_but_exempt_root_is_not() {
        let t = tempdir().unwrap();
        let root = t.path();
        fs::create_dir_all(root.join("skip")).unwrap();
        fs::write(root.join("skip/x.txt"), b"x").unwrap();
        fs::write(root.join("keep.txt"), b"k").unwrap();

        let ex = ExemptSet::new(&[root.join("skip")]);
        let n = walk_files(root, &ex).count();
        assert_eq!(n, 1);

        // When the root itself is exempt, the user explicitly asked for it.
        let ex_root = ExemptSet::new(&[root.to_path_buf()]);
        assert_eq!(walk_files(root, &ex_root).count(), 2);
    }

    /// Regression: exemptions must hold when the scan root is reached through
    /// a symlink (macOS temp folders are /var -> /private/var; users have
    /// symlinked or junctioned folders), in either direction.
    #[cfg(unix)]
    #[test]
    fn exemptions_hold_through_symlinked_roots() {
        let t = tempdir().unwrap();
        let real = t.path().join("real");
        fs::create_dir_all(real.join("skip")).unwrap();
        fs::write(real.join("skip/x.txt"), b"x").unwrap();
        fs::write(real.join("keep.txt"), b"k").unwrap();
        let link = t.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        // Exempt given via the real path, scan via the link.
        assert_eq!(walk_files(&link, &ExemptSet::new(&[real.join("skip")])).count(), 1);
        // Exempt given via the link, scan via the real path.
        assert_eq!(walk_files(&real, &ExemptSet::new(&[link.join("skip")])).count(), 1);
        // Root exempt through the other spelling: still scanned (explicit request).
        assert_eq!(walk_files(&link, &ExemptSet::new(&[real.clone()])).count(), 2);
    }

    #[test]
    fn secure_folders_are_never_walked() {
        let t = tempdir().unwrap();
        fs::write(t.path().join("plain.txt"), b"x").unwrap();
        let v = t.path().join("Private");
        fs::create_dir_all(v.join("data")).unwrap();
        fs::write(v.join(crate::vault::VAULT_HEADER), b"{}").unwrap();
        fs::write(v.join("data").join("00.akv"), b"x").unwrap();
        fs::write(t.path().join("stray.akv"), b"x").unwrap();
        let exempt = ExemptSet::new(&[]);
        let names: Vec<String> = walk_files(t.path(), &exempt)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["plain.txt".to_string()]);
    }

    #[test]
    fn is_within_respects_component_boundaries() {
        assert!(is_within("/a/b", "/a"));
        assert!(is_within("/a", "/a"));
        assert!(!is_within("/ab", "/a"));
        assert!(is_within("/x", "/"));
    }
}
