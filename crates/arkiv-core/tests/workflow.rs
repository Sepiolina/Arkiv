//! End-to-end workflow through the public API, in the order the UI uses it.

use std::fs;
use std::sync::atomic::AtomicBool;

use arkiv_core::*;

#[test]
fn full_user_workflow() {
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));

    // A folder with two identical photos, one same-size different file, and a doc.
    let root_dir = t.path().join("Photos");
    fs::create_dir_all(root_dir.join("2024")).unwrap();
    fs::write(root_dir.join("beach.jpg"), b"sunny-beach-bytes").unwrap();
    fs::write(root_dir.join("2024/beach-copy.jpg"), b"sunny-beach-bytes").unwrap();
    fs::write(root_dir.join("other.jpg"), b"other-photo-bytes").unwrap(); // same size
    fs::write(root_dir.join("notes.txt"), b"hello").unwrap();

    // 1. Add folder + scan
    let root = add_new_root(root_dir.to_str().unwrap()).unwrap();
    let summary = scan_root_into_catalog(root.id, None, &AtomicBool::new(false), |_| {}).unwrap();
    assert_eq!(summary.files, 4);

    // 2. Browse the volume and search
    // Browse into the scanned folder: 3 direct files + the "2024" sub-folder.
    let folder_rel = search_files("notes.txt", &Filters::default(), "name", None).rows[0]
        .parent_path
        .clone();
    let page = browse_files(root.volume_id, &folder_rel, "name", None);
    assert_eq!(page.rows.len(), 3);
    assert!(page.rows.iter().all(|r| !r.offline));
    let sub = page.folders.unwrap();
    assert_eq!(sub.len(), 1);
    assert_eq!((sub[0].name.as_str(), sub[0].file_count), ("2024", 1));
    let found = search_files("beach", &Filters::default(), "name", None);
    assert_eq!(found.rows.len(), 2);

    // 3. Duplicates: only the two identical files, not the same-size one
    let dups = find_duplicates(None);
    assert_eq!(dups.groups.len(), 1);
    assert_eq!(dups.groups[0].count, 2);
    let copy = dups.groups[0].files.iter().find(|f| f.name == "beach-copy.jpg").unwrap().clone();

    // 4. Trash the copy, then undo
    let rep = trash_selected_files(&[copy.id]);
    assert_eq!(rep.ok, 1, "{:?}", rep.messages);
    assert!(!root_dir.join("2024/beach-copy.jpg").exists());
    assert!(find_duplicates(None).groups.is_empty());
    let undo = undo_operation_batch(&rep.batch);
    assert_eq!(undo.ok, 1, "{:?}", undo.messages);
    assert!(root_dir.join("2024/beach-copy.jpg").exists());

    // Rescanning must not mistake the hidden trash folder for content
    let again = scan_root_into_catalog(root.id, None, &AtomicBool::new(false), |_| {}).unwrap();
    assert_eq!(again.files, 4);
    assert_eq!(again.added, 0);

    // 5. Tags survive a restart
    let tag = create_new_tag("Vacation".into(), Some("Trips".into()), None).unwrap();
    tag_file_ids(&[copy.id], tag.id).unwrap();
    store::reload_store();
    let mut f = Filters::default();
    f.tag_ids = Some(vec![tag.id]);
    assert_eq!(search_files("", &f, "name", None).rows.len(), 1);

    // 6. Encrypted archive of selected files, then extract elsewhere
    let ids: Vec<i64> = search_files("", &Filters::default(), "name", None)
        .rows
        .iter()
        .filter(|r| r.ext.as_deref() == Some("jpg"))
        .map(|r| r.id)
        .collect();
    let out = create_new_archive(&ids, "backup", Some("pw")).unwrap();
    assert!(out.ends_with("backup.arkiv"));
    let dest = t.path().join("restored");
    extract_existing_archive(&out, dest.to_str().unwrap(), Some("pw")).unwrap();
    assert_eq!(fs::read(dest.join("beach.jpg")).unwrap(), b"sunny-beach-bytes");
    assert_eq!(fs::read(dest.join("2024/beach-copy.jpg")).unwrap(), b"sunny-beach-bytes");
    assert!(extract_existing_archive(&out, t.path().join("x").to_str().unwrap(), Some("bad")).is_err());

    // 7. Verify: baseline, then detect silent corruption
    assert_eq!(verify_root_files(root.id).unwrap().changed, 0);
    fs::write(root_dir.join("notes.txt"), b"HELLO").unwrap(); // same size, new content
    assert_eq!(verify_root_files(root.id).unwrap().changed, 1);

    // 8. Stats and history
    let stats = calculate_stats();
    assert!(stats.total_files >= 4);
    assert!(list_operation_batches(10).iter().any(|b| b.action == "trash" && b.undone));
}
