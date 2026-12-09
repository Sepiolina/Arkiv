//! Safe delete of cataloged files, picked paths and Arkiv's trash.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use arkiv_core::shred::{self, ShredMethod};
use arkiv_core::store;
use arkiv_core::*;

static GLOBAL: Mutex<()> = Mutex::new(());

fn setup() -> (tempfile::TempDir, PathBuf, Root) {
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("D");
    fs::create_dir_all(drive.join("Docs/old")).unwrap();
    fs::write(drive.join("Docs/a.txt"), b"aaaa").unwrap();
    fs::write(drive.join("Docs/b.txt"), b"bb").unwrap();
    fs::write(drive.join("Docs/old/c.txt"), b"c").unwrap();
    register_drive(&drive.to_string_lossy(), Some("D".into()), None, None).unwrap();
    let root = add_new_root(&drive.join("Docs").to_string_lossy()).unwrap();
    let job = start_scan_job(root.id);
    scan_root_into_catalog(root.id, None, &job.1, |_| {}).unwrap();
    (t, drive, root)
}

fn names() -> Vec<String> {
    let mut v: Vec<String> = store::with_store(|s| s.files.all().into_iter().map(|f| f.name).collect());
    v.sort();
    v
}

#[test]
fn shredding_cataloged_files_removes_them_from_disk_and_catalog() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let (_t, drive, _) = setup();
    let id = store::with_store(|s| s.files.all().into_iter().find(|f| f.name == "a.txt").unwrap().id);
    let r = shred::shred_catalog_files(&[id], ShredMethod::Quick, &mut |_, _, _| {});
    assert_eq!((r.files, r.bytes), (1, 4));
    assert!(!drive.join("Docs/a.txt").exists());
    assert_eq!(names(), vec!["b.txt", "c.txt"]);
}

#[test]
fn shredding_a_folder_forgets_everything_under_it() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let (_t, drive, _) = setup();
    let r = shred::shred_and_forget(&[drive.join("Docs/old")], ShredMethod::Thorough, &mut |_, _, _| {});
    assert_eq!((r.files, r.folders), (1, 1));
    assert!(!drive.join("Docs/old").exists());
    assert_eq!(names(), vec!["a.txt", "b.txt"]);
}

#[test]
fn emptying_the_trash_shreds_trashed_files() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let (_t, drive, _) = setup();
    let id = store::with_store(|s| s.files.all().into_iter().find(|f| f.name == "b.txt").unwrap().id);
    let rep = trash_selected_files(&[id]);
    assert_eq!(rep.ok, 1);
    let before = shred::trash_summary();
    assert_eq!((before.files, before.bytes), (1, 2));
    let r = shred::empty_trash(ShredMethod::Quick, &mut |_, _, _| {});
    assert_eq!(r.files, 1);
    assert!(r.failed.is_empty(), "{:?}", r.failed);
    assert_eq!(shred::trash_summary().files, 0);
    assert!(drive.join(".arkiv_trash").is_dir(), "the trash folder itself stays");
    // Undo can no longer bring it back, and says so instead of crashing.
    let undo = undo_operation_batch(&rep.batch);
    assert!(undo.ok == 0);
}
