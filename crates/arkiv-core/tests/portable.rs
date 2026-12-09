//! Portable use: a cataloged drive comes back under another drive letter or
//! mount point (USB stick moved to another computer, `/Volumes/SSD 1`, ...).

use std::fs;
use std::path::Path;
use std::sync::Mutex;

use arkiv_core::store;
use arkiv_core::volume::{self, VOLUME_MARKER};
use arkiv_core::*;

static GLOBAL: Mutex<()> = Mutex::new(());

fn scan(root_id: i64) -> ScanSummary {
    let job = start_scan_job(root_id);
    scan_root_into_catalog(root_id, None, &job.1, |_| {}).unwrap()
}

/// A folder standing in for a removable drive mounted at `mount`.
fn plug_in(mount: &Path) -> DriveInfo {
    let d = register_drive(&mount.to_string_lossy(), Some("USB".into()), None, None).unwrap();
    // As a whole drive it sits at the root of its mount point.
    store::with_store_mut(|s| {
        if let Some(x) = s.drives.iter_mut().find(|x| x.id == d.id) {
            x.subpath = Some(String::new());
        }
    });
    d
}

#[test]
fn a_drive_that_comes_back_under_another_letter_keeps_its_catalog() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));

    let e = t.path().join("E");
    fs::create_dir_all(e.join("Photos/2024")).unwrap();
    fs::write(e.join("Photos/2024/a.jpg"), b"aaaa").unwrap();
    fs::write(e.join("Photos/b.jpg"), b"bb").unwrap();

    let drive = plug_in(&e);
    assert!(e.join(VOLUME_MARKER).exists(), "the drive carries its identity");
    let key = volume::read_marker(&e).unwrap();
    assert_eq!(drive.volume_key.as_deref(), Some(key.as_str()));

    let root = add_new_root(&e.join("Photos").to_string_lossy()).unwrap();
    assert_eq!(scan(root.id).added, 2, "the identity file is not cataloged");
    let tag = create_new_tag("Trip".into(), None, None).unwrap();
    let a_id = store::with_store(|s| s.files.all().into_iter().find(|f| f.name == "a.jpg").unwrap().id);
    tag_file_ids(&[a_id], tag.id).unwrap();

    // Unplug, plug in again as "F".
    let f = t.path().join("F");
    fs::rename(&e, &f).unwrap();
    assert!(!list_detected_drives().iter().find(|d| d.id == drive.id).unwrap().connected);

    let moves = volume::reconcile_volumes_with(&[t.path().join("X"), f.clone()]);
    assert_eq!(moves.len(), 1);
    let d = list_detected_drives().into_iter().find(|d| d.id == drive.id).unwrap();
    assert_eq!(d.mount_path.as_deref(), Some(f.to_string_lossy().as_ref()));
    assert!(d.connected && d.last_seen.is_some());

    // Paths follow the drive; nothing else changes.
    let a = store::with_store(|s| s.files.get(a_id)).unwrap();
    assert_eq!(Path::new(&a.abs_path), f.join("Photos/2024/a.jpg"));
    assert!(Path::new(&a.abs_path).exists());
    assert_eq!(a.tag_ids, vec![tag.id], "tags survive the move");
    let r = get_configured_roots().into_iter().find(|r| r.id == root.id).unwrap();
    assert_eq!(Path::new(&r.rel_path), f.join("Photos"));
    assert!(r.mounted);

    // Rescanning finds the same files: no duplicates, nothing missing.
    let again = scan(root.id);
    assert_eq!((again.added, again.missing), (0, 0));
    assert_eq!(store::with_store(|s| s.files.len()), 2);

    // Browsing the drive works at the new location.
    let page = browse_files(drive.id, "Photos", "name", None);
    assert_eq!(page.rows.len(), 1);
    assert!(page.rows[0].abs_path.starts_with(&*f.to_string_lossy()));
}

#[test]
fn a_different_drive_at_the_old_letter_is_not_mistaken_for_it() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));

    let e = t.path().join("E");
    fs::create_dir_all(&e).unwrap();
    fs::write(e.join("x.txt"), b"x").unwrap();
    let drive = plug_in(&e);
    let root = add_new_root(&e.to_string_lossy()).unwrap();
    scan(root.id);

    // Another stick shows up at the same letter.
    fs::rename(&e, t.path().join("away")).unwrap();
    fs::create_dir_all(&e).unwrap();
    fs::write(e.join("other.txt"), b"o").unwrap();

    let d = list_detected_drives().into_iter().find(|d| d.id == drive.id).unwrap();
    assert!(!d.connected, "same letter, different drive: shown as not connected");
    assert!(volume::reconcile_volumes_with(&[e.clone()]).is_empty());
}

#[test]
fn identity_survives_a_restart_and_drives_without_one_still_work() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    let db = t.path().join("catalog.db");
    store::set_store_path_override(Some(db.clone()));

    let e = t.path().join("E");
    fs::create_dir_all(&e).unwrap();
    let drive = plug_in(&e);
    // Reopen the catalog: the identity and last-seen time were saved.
    store::set_store_path_override(Some(db));
    let d = list_detected_drives().into_iter().find(|d| d.id == drive.id).unwrap();
    assert_eq!(d.volume_key, drive.volume_key);
    assert!(d.connected && d.last_seen.is_some());

    // Someone deleted the identity file: the drive is matched by its path.
    fs::remove_file(e.join(VOLUME_MARKER)).unwrap();
    store::with_store_mut(|s| s.drives.iter_mut().for_each(|x| x.volume_key = None));
    assert!(list_detected_drives().iter().find(|x| x.id == drive.id).unwrap().connected);
}
