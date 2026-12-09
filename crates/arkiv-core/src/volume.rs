use std::collections::HashSet;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::store::{with_store, with_store_mut, Store};
use crate::walk::{canonical, is_within, path_key};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub id: i64,
    pub uuid: String,
    pub label: Option<String>,
    pub mount_path: Option<String>,
    pub total_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
    /// Registered by the user (folder / USB) rather than detected from the OS.
    #[serde(default)]
    pub custom: bool,
    /// Identity written on the drive itself (`.arkiv-volume`), so the drive is
    /// recognised at any drive letter or mount point, on any computer.
    #[serde(default)]
    pub volume_key: Option<String>,
    /// Where the drive's folder sits below its OS mount root ("" for a whole
    /// drive), used to look for it under a new mount point.
    #[serde(default)]
    pub subpath: Option<String>,
    /// Last time the drive was seen connected (epoch milliseconds).
    #[serde(default)]
    pub last_seen: Option<i64>,
    /// Connected right now. Computed when listing, never stored.
    #[serde(default)]
    pub connected: bool,
}

/// Name of the identity file written at the root of a cataloged drive.
pub const VOLUME_MARKER: &str = ".arkiv-volume";

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The identity stored on the drive mounted at `dir`, if any.
pub fn read_marker(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join(VOLUME_MARKER)).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("id")?.as_str().map(str::to_string).filter(|s| !s.trim().is_empty())
}

/// The operating system's own drive (`/`, or the Windows system drive). It
/// never moves, and Arkiv does not write to its root.
pub(crate) fn is_os_root(mount: &Path) -> bool {
    let k = path_key(mount);
    if k == "/" {
        return true;
    }
    #[cfg(windows)]
    {
        let sys = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
        if k.trim_end_matches('/').eq_ignore_ascii_case(sys.trim_end_matches(['\\', '/'])) {
            return true;
        }
    }
    false
}

/// Make sure the drive carries an identity file, and remember its id.
/// Adopts an existing one (the drive was cataloged elsewhere, or earlier).
/// Read-only media and the OS drive keep path-based identity.
fn ensure_marker(d: &mut DriveInfo) {
    let Some(mount) = d.mount_path.clone() else { return };
    let mount = PathBuf::from(mount);
    if is_os_root(&mount) || !mount.is_dir() {
        return;
    }
    if let Some(existing) = read_marker(&mount) {
        d.volume_key = Some(existing);
        return;
    }
    let id = d.volume_key.clone().unwrap_or_else(|| format!("{:032x}", rand::random::<u128>()));
    let body = serde_json::json!({
        "id": id,
        "label": d.label,
        "note": "Arkiv uses this file to recognise this drive at any drive letter or mount point. It is safe to delete; the drive is then matched by its path.",
    });
    if std::fs::write(mount.join(VOLUME_MARKER), serde_json::to_vec_pretty(&body).unwrap_or_default()).is_ok() {
        d.volume_key = Some(id);
    }
}

/// `child` relative to the deepest of `mounts` that contains it ("" for the mount itself).
fn subpath_below(child: &Path, mounts: &[PathBuf]) -> String {
    let ck = path_key(child);
    mounts
        .iter()
        .filter(|m| is_within(&ck, &path_key(m)))
        .max_by_key(|m| path_key(m).len())
        .map(|m| crate::store::relative_to(m, child))
        .unwrap_or_default()
}

/// Is `d` connected right now (mounted where we think, and the same drive)?
fn is_connected(d: &DriveInfo) -> bool {
    let Some(m) = d.mount_path.as_deref() else { return false };
    let p = Path::new(m);
    if !p.is_dir() {
        return false;
    }
    match &d.volume_key {
        Some(k) => read_marker(p).as_deref() == Some(k.as_str()),
        None => true,
    }
}

/// Find drives that came back at a different mount point (another drive
/// letter, `/Volumes/Name 1`, another computer) and move their catalog
/// there. `candidates` are the mount roots to look under. Returns
/// `(drive id, old mount, new mount)` for every drive that moved.
pub fn reconcile_volumes_with(candidates: &[PathBuf]) -> Vec<(i64, String, String)> {
    let drives = with_store(|s| s.drives.clone());
    let mut seen: Vec<i64> = Vec::new();
    let mut moves: Vec<(i64, String, String)> = Vec::new();
    for d in &drives {
        if is_connected(d) {
            seen.push(d.id);
            continue;
        }
        let Some(key) = d.volume_key.as_deref() else { continue };
        let sub = d.subpath.clone().unwrap_or_default();
        let here = d.mount_path.as_deref().map(|m| path_key(Path::new(m)));
        for root in candidates {
            let cand = if sub.is_empty() { root.clone() } else { root.join(&sub) };
            if Some(path_key(&cand)) == here {
                continue;
            }
            if read_marker(&cand).as_deref() == Some(key) {
                moves.push((d.id, d.mount_path.clone().unwrap_or_default(), cand.to_string_lossy().to_string()));
                seen.push(d.id);
                break;
            }
        }
    }
    if seen.is_empty() {
        return moves;
    }
    let now = now_ms();
    with_store_mut(|s| {
        for (id, old, new) in &moves {
            relocate_volume(s, *id, Path::new(old), Path::new(new));
        }
        for d in s.drives.iter_mut().filter(|d| seen.contains(&d.id)) {
            d.last_seen = Some(now);
        }
    });
    moves
}

/// Reconcile against the drives the OS reports right now.
pub fn reconcile_volumes() -> Vec<(i64, String, String)> {
    let mounts: Vec<PathBuf> = detect_system_drives()
        .into_iter()
        .filter_map(|d| d.mount_path.map(PathBuf::from))
        .collect();
    reconcile_volumes_with(&mounts)
}

/// Point drive `id` at `new` and rewrite the stored paths of its files and
/// folders. A placeholder entry the OS detection made for `new` meanwhile
/// (no folders, no files) is dropped.
fn relocate_volume(s: &mut Store, id: i64, old: &Path, new: &Path) {
    let new_s = new.to_string_lossy().to_string();
    let new_key = path_key(new);
    // Drop an empty duplicate created for the new mount point.
    let dupes: Vec<i64> = s
        .drives
        .iter()
        .filter(|d| d.id != id && d.mount_path.as_deref().map(|m| path_key(Path::new(m))) == Some(new_key.clone()))
        .map(|d| d.id)
        .collect();
    for dup in dupes {
        let used = s.roots.iter().any(|r| r.volume_id == dup)
            || !s.files.ids_where("files.volume_id = ?1 LIMIT 1", &[&dup]).is_empty();
        if !used {
            s.drives.retain(|d| d.id != dup);
        }
    }
    if let Some(d) = s.drives.iter_mut().find(|d| d.id == id) {
        d.mount_path = Some(new_s.clone());
        d.uuid = format!("vol-{}", new_key);
    }
    let ids = s.files.ids_where("files.volume_id = ?1", &[&id]);
    s.files.update_ids(&ids, |f| {
        f.abs_path = if f.rel_path.is_empty() {
            new_s.clone()
        } else {
            new.join(&f.rel_path).to_string_lossy().to_string()
        };
        f.offline = false;
    });
    let old_key = path_key(old);
    for r in s.roots.iter_mut() {
        let rk = path_key(Path::new(&r.rel_path));
        if r.volume_id == id || is_within(&rk, &old_key) {
            let rel = crate::store::relative_to(old, Path::new(&r.rel_path));
            r.rel_path = if rel.is_empty() { new_s.clone() } else { new.join(rel).to_string_lossy().to_string() };
            r.volume_id = id;
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Root {
    pub id: i64,
    pub volume_id: i64,
    /// Absolute path of the indexed folder (name kept for frontend compatibility).
    pub rel_path: String,
    pub alias: Option<String>,
    pub mounted: bool,
}

#[cfg(windows)]
mod win_disk {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetVolumeInformationW(
            lpRootPathName: *const u16,
            lpVolumeNameBuffer: *mut u16,
            nVolumeNameSize: u32,
            lpVolumeSerialNumber: *mut u32,
            lpMaximumComponentLength: *mut u32,
            lpFileSystemFlags: *mut u32,
            lpFileSystemNameBuffer: *mut u16,
            nFileSystemNameSize: u32,
        ) -> i32;
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
    }

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    pub fn logical_drive_roots() -> Vec<String> {
        let mask = unsafe { GetLogicalDrives() };
        (0..26u8)
            .filter(|i| mask & (1 << i) != 0)
            .map(|i| format!("{}:\\", (b'A' + i) as char))
            .filter(|root| {
                // Skip empty card readers / optical drives without media.
                let t = unsafe { GetDriveTypeW(wide(root).as_ptr()) };
                // 0 = unknown, 1 = no root dir
                t > 1
            })
            .collect()
    }

    pub fn get_volume_label(path: &str) -> Option<String> {
        let w = wide(path);
        let mut buf = [0u16; 260];
        let ok = unsafe {
            GetVolumeInformationW(
                w.as_ptr(),
                buf.as_mut_ptr(),
                buf.len() as u32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
            )
        };
        if ok == 0 {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..len]).trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    }
}

/// (total, available) bytes for the filesystem containing `path`.
pub fn get_disk_space_for_path(path: &str) -> Option<(u64, u64)> {
    let p = Path::new(path);
    if !p.exists() {
        return None;
    }
    let total = fs2::total_space(p).ok()?;
    let avail = fs2::available_space(p).ok()?;
    Some((total, avail))
}

#[cfg(target_os = "linux")]
fn decode_mount_field(s: &str) -> String {
    // /proc/mounts escapes space, tab, newline and backslash as octal.
    s.replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

/// Detect real system volumes (ids are assigned when merged into the store).
pub fn detect_system_drives() -> Vec<DriveInfo> {
    let mut detected: Vec<(String, Option<String>)> = Vec::new();

    #[cfg(windows)]
    {
        for root in win_disk::logical_drive_roots() {
            let letter = root.chars().next().unwrap_or('?');
            let label = win_disk::get_volume_label(&root)
                .map(|l| format!("{} ({}:)", l, letter))
                .unwrap_or_else(|| format!("Local Disk ({}:)", letter));
            detected.push((root, Some(label)));
        }
    }

    #[cfg(target_os = "macos")]
    {
        detected.push(("/".to_string(), Some("System (/)".to_string())));
        if let Ok(entries) = std::fs::read_dir("/Volumes") {
            for entry in entries.filter_map(|e| e.ok()) {
                // The boot volume appears as a symlink to "/"
                let is_link = entry.file_type().map(|t| t.is_symlink()).unwrap_or(true);
                if is_link || !entry.path().is_dir() {
                    continue;
                }
                detected.push((
                    entry.path().to_string_lossy().to_string(),
                    Some(entry.file_name().to_string_lossy().to_string()),
                ));
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        detected.push(("/".to_string(), Some("System (/)".to_string())));
        if let Ok(mounts) = std::fs::read_to_string("/proc/mounts") {
            for line in mounts.lines() {
                let mut parts = line.split_whitespace();
                let dev = parts.next().unwrap_or("");
                let mp = decode_mount_field(parts.next().unwrap_or(""));
                let fstype = parts.next().unwrap_or("");
                if !dev.starts_with("/dev/") || fstype == "squashfs" {
                    continue;
                }
                let interesting = mp == "/home"
                    || mp.starts_with("/media/")
                    || mp.starts_with("/run/media/")
                    || mp.starts_with("/mnt/");
                if !interesting || detected.iter().any(|(p, _)| *p == mp) {
                    continue;
                }
                let label = Path::new(&mp)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string());
                detected.push((mp, label));
            }
        }
    }

    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        detected.push(("/".to_string(), Some("System (/)".to_string())));
    }

    detected
        .into_iter()
        .map(|(mount, label)| {
            let space = get_disk_space_for_path(&mount);
            DriveInfo {
                id: 0,
                uuid: format!("vol-{}", path_key(Path::new(&mount))),
                label,
                mount_path: Some(mount),
                total_bytes: space.map(|s| s.0),
                available_bytes: space.map(|s| s.1),
                custom: false,
                ..Default::default()
            }
        })
        .collect()
}

/// Merge freshly detected system drives into the store (stable ids by mount path).
fn merge_detected(store: &mut Store, detected: Vec<DriveInfo>) -> bool {
    let mut changed = false;
    for mut d in detected {
        let key = d.mount_path.as_deref().map(|m| path_key(Path::new(m)));
        if let Some(existing) = store
            .drives
            .iter_mut()
            .find(|e| e.mount_path.as_deref().map(|m| path_key(Path::new(m))) == key)
        {
            if existing.label != d.label && d.label.is_some() && !existing.custom {
                existing.label = d.label.clone();
                changed = true;
            }
            continue;
        }
        d.id = store.alloc_drive_id();
        store.drives.push(d);
        changed = true;
    }
    changed
}

fn ensure_system_drives_known() {
    let needs = with_store(|s| !s.drives.iter().any(|d| !d.custom));
    if needs {
        let detected = detect_system_drives();
        with_store_mut(|s| {
            merge_detected(s, detected);
        });
    }
}

fn with_live_space(mut d: DriveInfo) -> DriveInfo {
    d.connected = is_connected(&d);
    if let Some(mp) = d.mount_path.as_deref() {
        match get_disk_space_for_path(mp) {
            Some((t, a)) => {
                d.total_bytes = Some(t);
                d.available_bytes = Some(a);
            }
            None => {
                d.available_bytes = None;
            }
        }
    }
    d
}

/// Known volumes with live free-space numbers and connection status. Drives
/// that came back at a new mount point are reconnected first.
pub fn list_detected_drives() -> Vec<DriveInfo> {
    ensure_system_drives_known();
    reconcile_volumes();
    with_store(|s| s.drives.clone())
        .into_iter()
        .map(with_live_space)
        .collect()
}

/// Re-detect connected volumes (new USB sticks etc.).
pub fn scan_and_refresh_drives() -> Vec<DriveInfo> {
    reconcile_volumes();
    let detected = detect_system_drives();
    let changed = with_store(|s| {
        let known: Vec<String> = s
            .drives
            .iter()
            .filter_map(|d| d.mount_path.as_deref().map(|m| path_key(Path::new(m))))
            .collect();
        detected.iter().any(|d| {
            d.mount_path
                .as_deref()
                .map(|m| !known.contains(&path_key(Path::new(m))))
                .unwrap_or(false)
        })
    });
    if changed {
        with_store_mut(|s| {
            merge_detected(s, detected);
        });
    }
    list_detected_drives()
}

/// Register a folder or removable drive as a volume.
pub fn register_drive(
    mount_path: &str,
    label: Option<String>,
    total_bytes: Option<u64>,
    available_bytes: Option<u64>,
) -> Result<DriveInfo, String> {
    let trimmed = mount_path.trim();
    if trimmed.is_empty() {
        return Err("Mount path is empty".into());
    }
    let p = canonical(Path::new(trimmed));
    if !p.is_dir() {
        return Err(format!("Folder not found: {}", trimmed));
    }
    ensure_system_drives_known();
    let mount = p.to_string_lossy().to_string();
    let key = path_key(&p);
    let space = get_disk_space_for_path(&mount);

    let drive = with_store_mut(|s| {
        if let Some(existing) = s
            .drives
            .iter_mut()
            .find(|d| d.mount_path.as_deref().map(|m| path_key(Path::new(m))) == Some(key.clone()))
        {
            if let Some(l) = label.clone().filter(|l| !l.trim().is_empty()) {
                existing.label = Some(l);
            }
            return existing.clone();
        }
        let inferred = label
            .clone()
            .filter(|l| !l.trim().is_empty())
            .or_else(|| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .or_else(|| Some(mount.clone()));
        let id = s.alloc_drive_id();
        let mut d = DriveInfo {
            id,
            uuid: format!("vol-{}", key),
            label: inferred,
            mount_path: Some(mount.clone()),
            total_bytes: total_bytes.or(space.map(|x| x.0)),
            available_bytes: available_bytes.or(space.map(|x| x.1)),
            custom: true,
            ..Default::default()
        };
        let mounts: Vec<PathBuf> = s
            .drives
            .iter()
            .filter(|x| !x.custom)
            .filter_map(|x| x.mount_path.as_deref().map(PathBuf::from))
            .collect();
        d.subpath = Some(subpath_below(&p, &mounts));
        d.last_seen = Some(now_ms());
        ensure_marker(&mut d);
        s.drives.push(d.clone());

        // Files already indexed under this folder now belong to the new volume.
        rehome_files(s);
        d
    });
    Ok(with_live_space(drive))
}

/// Recompute volume ids / relative paths of every file and root after the
/// set of volumes changed.
fn rehome_files(s: &mut Store) {
    // One streaming pass (rows are not all held in memory); only rows whose
    // volume or relative path actually changes are written.
    let mut assignments: Vec<(i64, i64, String)> = Vec::new();
    s.files.for_each(|f| {
        if let Some(vol) = s.volume_for_path(Path::new(&f.abs_path)) {
            let rel = s.volume_relative(vol, Path::new(&f.abs_path));
            if vol.id != f.volume_id || rel != f.rel_path {
                assignments.push((f.id, vol.id, rel));
            }
        }
    });
    for (id, vid, rel) in assignments {
        if let Some(mut f) = s.files.get_mut(id) {
            f.volume_id = vid;
            f.parent_path = crate::store::parent_of_rel(&rel);
            f.rel_path = rel;
        }
    }
    let root_vols: Vec<(usize, i64)> = s
        .roots
        .iter()
        .enumerate()
        .filter_map(|(i, r)| s.volume_for_path(Path::new(&r.rel_path)).map(|v| (i, v.id)))
        .collect();
    for (i, vid) in root_vols {
        s.roots[i].volume_id = vid;
    }
}

/// Forget a volume together with its roots and indexed files.
pub fn unregister_drive(id: i64) {
    with_store_mut(|s| {
        s.drives.retain(|d| d.id != id);
        s.roots.retain(|r| r.volume_id != id);
        let ids: HashSet<i64> = s.files.ids_where("files.volume_id = ?1", &[&id]).into_iter().collect();
        s.files.remove_ids(&ids);
        rehome_files(s);
    });
}

/// Add a folder to the catalog. The folder must exist.
pub fn add_new_root(path_str: &str) -> Result<Root, String> {
    let trimmed = path_str.trim();
    if trimmed.is_empty() {
        return Err("Folder path is empty".into());
    }
    let p = canonical(Path::new(trimmed));
    if !p.is_dir() {
        return Err(format!("Folder not found or not accessible: {}", trimmed));
    }
    ensure_system_drives_known();
    // A drive that came back under a new letter is the same drive: move its
    // catalog first so this folder joins it instead of a duplicate.
    reconcile_volumes();

    let abs = p.to_string_lossy().to_string();
    let key = path_key(&p);

    // Make sure a volume contains this root; otherwise register the folder itself.
    let has_volume = with_store(|s| s.volume_for_path(&p).is_some());
    if !has_volume {
        register_drive(&abs, None, None, None)?;
    }

    Ok(with_store_mut(|s| {
        if let Some(existing) = s
            .roots
            .iter()
            .find(|r| path_key(Path::new(&r.rel_path)) == key)
        {
            return existing.clone();
        }
        let volume_id = s.volume_for_path(&p).map(|v| v.id).unwrap_or(0);
        // Give the drive an identity of its own so it is recognised later
        // under any drive letter or mount point.
        if let Some(d) = s.drives.iter_mut().find(|d| d.id == volume_id) {
            if d.volume_key.is_none() {
                ensure_marker(d);
            }
            if d.subpath.is_none() {
                d.subpath = Some(String::new());
            }
            d.last_seen = Some(now_ms());
        }
        let alias = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .filter(|n| !n.is_empty())
            .or_else(|| Some(abs.clone()));
        let root = Root {
            id: s.alloc_root_id(),
            volume_id,
            rel_path: abs.clone(),
            alias,
            mounted: true,
        };
        s.roots.push(root.clone());
        root
    }))
}

pub fn get_configured_roots() -> Vec<Root> {
    with_store(|s| s.roots.clone())
        .into_iter()
        .map(|mut r| {
            r.mounted = Path::new(&r.rel_path).is_dir();
            r
        })
        .collect()
}

/// Stop tracking a folder and drop the files indexed only through it.
pub fn delete_root(id: i64) {
    with_store_mut(|s| {
        let Some(root) = s.roots.iter().find(|r| r.id == id).cloned() else {
            return;
        };
        s.roots.retain(|r| r.id != id);
        let root_key = path_key(Path::new(&root.rel_path));
        // Keep files that are still covered by another root.
        let other_roots: Vec<String> = s
            .roots
            .iter()
            .map(|r| path_key(Path::new(&r.rel_path)))
            .collect();
        let drop_ids: HashSet<i64> = s
            .files
            .select("path_within(files.abs_path, ?1)", &[&root_key])
            .into_iter()
            .filter(|f| {
                let fk = path_key(Path::new(&f.abs_path));
                !other_roots.iter().any(|ok| is_within(&fk, ok))
            })
            .map(|f| f.id)
            .collect();
        s.files.remove_ids(&drop_ids);
    });
}

/// Resolve a root id (or a volume id, for older frontends) to (root, volume mount).
pub fn resolve_scan_target(id: i64) -> Option<(Root, PathBuf)> {
    with_store(|s| {
        let root = s
            .roots
            .iter()
            .find(|r| r.id == id)
            .cloned()
            .or_else(|| s.roots.iter().find(|r| r.volume_id == id).cloned())?;
        let mount = s
            .volume_for_path(Path::new(&root.rel_path))
            .and_then(|v| v.mount_path.clone())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(&root.rel_path));
        Some((root, mount))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::isolated_store;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn roots_persist_and_get_a_volume() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let folder = t.path().join("docs");
        fs::create_dir_all(&folder).unwrap();

        let r = add_new_root(folder.to_str().unwrap()).unwrap();
        assert!(r.volume_id > 0);
        // Adding again returns the same root
        let r2 = add_new_root(folder.to_str().unwrap()).unwrap();
        assert_eq!(r.id, r2.id);

        crate::store::reload_store();
        let roots = get_configured_roots();
        assert_eq!(roots.len(), 1);
        assert!(roots[0].mounted);
    }

    #[test]
    fn missing_folder_is_rejected() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        assert!(add_new_root(t.path().join("nope").to_str().unwrap()).is_err());
    }
}
