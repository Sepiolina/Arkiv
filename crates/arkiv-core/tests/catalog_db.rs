//! SQLite catalog: encryption at rest, locking, migration, incremental writes.

use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use arkiv_core::persist::{self, Db};
use arkiv_core::store::{self, Store};
use arkiv_core::{ArkivError, BatchInfo, FileRow, OpLogEntry};

static GLOBAL: Mutex<()> = Mutex::new(());

/// The catalog is process-global state: tests take turns.
fn isolated(dir: &Path) -> MutexGuard<'static, ()> {
    let g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    store::set_store_path_override(Some(dir.join("catalog.db")));
    g
}

fn db_path(dir: &Path) -> std::path::PathBuf {
    dir.join("catalog.db")
}

fn file(id: i64, name: &str) -> FileRow {
    FileRow {
        id,
        volume_id: 1,
        rel_path: format!("docs/{name}"),
        parent_path: "docs".into(),
        name: name.into(),
        abs_path: format!("/mnt/x/docs/{name}"),
        size: 10 + id as u64,
        ..Default::default()
    }
}

fn add_files(names: &[&str]) {
    store::with_store_mut(|s| {
        for n in names {
            let id = s.alloc_file_id();
            s.files.push(file(id, n));
        }
    });
    store::flush();
}

fn names() -> Vec<String> {
    store::with_store(|s| s.files.iter().map(|f| f.name.clone()).collect())
}

const SECRET: &str = "very-secret-holiday-photos.jpg";

#[test]
fn plain_catalog_persists_across_restart() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    add_files(&["a.txt", "b.txt"]);
    store::reload_store();
    assert_eq!(names(), vec!["a.txt", "b.txt"]);
    // Ids continue where they left off.
    store::with_store_mut(|s| assert_eq!(s.alloc_file_id(), 3));
}

#[test]
fn encryption_hides_everything_on_disk_and_survives_restart() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    add_files(&[SECRET]);

    // Before: the name is readable in the file (this is what we are fixing).
    let before: Vec<u8> = fs::read_dir(t.path())
        .unwrap()
        .flatten()
        .flat_map(|e| fs::read(e.path()).unwrap())
        .collect();
    assert!(before.windows(SECRET.len()).any(|w| w == SECRET.as_bytes()));
    assert!(persist::probe(&db_path(t.path())) == persist::Probe::Plain);

    store::set_passphrase(None, Some("correct horse battery")).unwrap();
    add_files(&["written-after-encryption.txt"]);

    // After: no SQLite header, and none of the names appear anywhere in the
    // database file or its write-ahead log.
    for entry in fs::read_dir(t.path()).unwrap().flatten() {
        let bytes = fs::read(entry.path()).unwrap();
        assert!(!bytes.starts_with(b"SQLite format 3"), "{:?}", entry.path());
        for needle in [SECRET, "written-after-encryption", "docs"] {
            assert!(
                !bytes.windows(needle.len()).any(|w| w == needle.as_bytes()),
                "{needle} leaked into {:?}",
                entry.path()
            );
        }
    }

    // Restart: locked until the passphrase is given.
    store::reload_store();
    store::set_store_path_override(Some(db_path(t.path()))); // full close, like a new process
    let status = store::catalog_status();
    assert!(status.encrypted && status.locked);
    assert!(names().is_empty(), "locked catalog must read as empty");

    store::unlock("correct horse battery").unwrap();
    assert!(!store::catalog_status().locked);
    assert_eq!(names(), vec![SECRET, "written-after-encryption.txt"]);
}

#[test]
fn wrong_passphrase_is_rejected_and_changes_nothing() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    add_files(&["a.txt"]);
    store::set_passphrase(None, Some("passphrase-one")).unwrap();
    store::set_store_path_override(Some(db_path(t.path())));

    assert!(matches!(store::unlock("nope-nope-nope"), Err(ArkivError::WrongPassphrase)));
    assert!(store::catalog_status().locked);
    store::unlock("passphrase-one").unwrap();
    assert_eq!(names(), vec!["a.txt"]);
}

#[test]
fn locked_catalog_discards_writes() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    add_files(&["a.txt"]);
    store::set_passphrase(None, Some("passphrase-one")).unwrap();
    store::lock_catalog().unwrap();

    // Writes while locked go nowhere and cannot touch the file.
    let size_before = fs::metadata(db_path(t.path())).unwrap().len();
    add_files(&["intruder.txt"]);
    assert_eq!(fs::metadata(db_path(t.path())).unwrap().len(), size_before);
    assert!(matches!(
        store::set_passphrase(Some("passphrase-one"), None),
        Err(ArkivError::CatalogLocked)
    ));

    store::unlock("passphrase-one").unwrap();
    assert_eq!(names(), vec!["a.txt"]);
}

#[test]
fn change_and_remove_passphrase() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    add_files(&["a.txt", "b.txt"]);
    store::set_passphrase(None, Some("first-passphrase")).unwrap();

    // Changing requires the current passphrase.
    assert!(matches!(
        store::set_passphrase(Some("not-the-one"), Some("second-passphrase")),
        Err(ArkivError::WrongPassphrase)
    ));
    assert!(store::set_passphrase(None, Some("second-passphrase")).is_err());
    store::set_passphrase(Some("first-passphrase"), Some("second-passphrase")).unwrap();

    store::set_store_path_override(Some(db_path(t.path())));
    assert!(matches!(store::unlock("first-passphrase"), Err(ArkivError::WrongPassphrase)));
    store::unlock("second-passphrase").unwrap();
    assert_eq!(names().len(), 2);

    // Remove encryption again: plain file, data intact, no leftovers.
    store::set_passphrase(Some("second-passphrase"), None).unwrap();
    assert_eq!(persist::probe(&db_path(t.path())), persist::Probe::Plain);
    store::set_store_path_override(Some(db_path(t.path())));
    assert!(!store::catalog_status().encrypted);
    assert_eq!(names().len(), 2);
    let stray: Vec<_> = fs::read_dir(t.path())
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.ends_with(".old") || n.ends_with(".converting"))
        .collect();
    assert!(stray.is_empty(), "{stray:?}");
}

#[test]
fn short_passphrases_are_refused() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    assert!(matches!(
        store::set_passphrase(None, Some("short")),
        Err(ArkivError::InvalidOperation(_))
    ));
    assert!(!store::catalog_status().encrypted);
}

#[test]
fn legacy_json_catalog_is_migrated_then_shredded_on_encryption() {
    let t = tempfile::tempdir().unwrap();
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());

    // A catalog as the JSON-era app wrote it.
    let mut legacy = Store::default();
    legacy.next_file_id = 3;
    legacy.files.push(file(1, SECRET));
    legacy.files.push(file(2, "b.txt"));
    legacy.files.at_mut(0).tag_ids = vec![7, 9];
    fs::write(t.path().join("arkiv_store.json"), serde_json::to_vec(&legacy).unwrap()).unwrap();

    store::set_store_path_override(Some(db_path(t.path())));
    assert_eq!(names(), vec![SECRET, "b.txt"]);
    assert_eq!(store::with_store(|s| s.files[0].tag_ids.clone()), vec![7, 9]);
    store::with_store_mut(|s| assert_eq!(s.alloc_file_id(), 3));

    // The JSON is kept (renamed) as a backup, and reported as plaintext.
    assert!(!t.path().join("arkiv_store.json").exists());
    assert!(t.path().join("arkiv_store.migrated.json").exists());
    assert_eq!(store::catalog_status().plaintext_leftovers.len(), 1);

    // Enabling encryption removes the readable copy.
    store::set_passphrase(None, Some("long-enough-secret")).unwrap();
    assert!(!t.path().join("arkiv_store.migrated.json").exists());
    assert!(store::catalog_status().plaintext_leftovers.is_empty());
}

#[test]
fn unreadable_catalog_is_kept_as_backup_not_overwritten() {
    let t = tempfile::tempdir().unwrap();
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    fs::write(db_path(t.path()), b"garbage").unwrap();
    store::set_store_path_override(Some(db_path(t.path())));
    assert!(names().is_empty());
    let kept = fs::read_dir(t.path())
        .unwrap()
        .flatten()
        .any(|e| e.file_name().to_string_lossy().contains("corrupt"));
    assert!(kept);
}

#[test]
fn tags_batches_and_undo_log_round_trip() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    store::with_store_mut(|s| {
        let id = s.alloc_file_id();
        let mut f = file(id, "a.txt");
        f.tag_ids = vec![5, 2, 9];
        f.content_hash = Some("abc".into());
        s.files.push(f.clone());
        s.next_tag_id = 10;
        s.batches.push(BatchInfo {
            batch: "b1".into(),
            ts: 1,
            action: "move".into(),
            count: 1,
            undone: false,
            items: vec![],
        });
        s.op_log.push(OpLogEntry {
            batch: "b1".into(),
            file_id: id,
            action: "trash".into(),
            from_abs_path: "/a".into(),
            to_abs_path: "/b".into(),
            ts: 2,
            snapshot: Some(f),
        });
    });
    store::flush();
    store::reload_store();
    store::with_store(|s| {
        assert_eq!(s.files[0].tag_ids, vec![5, 2, 9], "tag order is preserved");
        assert_eq!(s.files[0].content_hash.as_deref(), Some("abc"));
        assert_eq!(s.next_tag_id, 10);
        assert_eq!(s.batches.len(), 1);
        assert_eq!(s.op_log[0].snapshot.as_ref().unwrap().name, "a.txt");
    });

    // Removing log entries and tags is persisted too.
    store::with_store_mut(|s| {
        s.op_log.clear();
        s.batches.clear();
        s.files.at_mut(0).tag_ids.clear();
    });
    store::flush();
    store::reload_store();
    store::with_store(|s| {
        assert!(s.op_log.is_empty() && s.batches.is_empty() && s.files[0].tag_ids.is_empty());
    });
}

#[test]
fn only_changed_rows_are_written() {
    let t = tempfile::tempdir().unwrap();
    let mut db = Db::open(&t.path().join("d.db"), None).unwrap();
    let mut s = db.load().unwrap();
    for i in 1..=1000 {
        s.files.push(file(i, &format!("f{i}.txt")));
    }
    s.next_file_id = 1001;
    let first = db.delta(&s);
    assert_eq!(first.row_count(), 1000);
    db.apply(&first).unwrap();
    first.settle(&mut s);

    // Nothing changed -> nothing to write.
    assert!(db.delta(&s).is_empty());

    // One edit -> one row.
    s.files.at_mut(500).missing = true;
    let d = db.delta(&s);
    assert_eq!(d.row_count(), 1);
    db.apply(&d).unwrap();
    d.settle(&mut s);
    assert!(db.delta(&s).is_empty());

    // One deletion -> one row; one insertion -> one row (+ counter).
    s.files.remove_ids(&[1].into());
    s.files.push(file(1001, "new.txt"));
    s.next_file_id = 1002;
    assert_eq!(db.delta(&s).row_count(), 2);

    // Reopen from disk: what was applied is what comes back.
    db.save(&mut s).unwrap();
    drop(db);
    let mut db2 = Db::open(&t.path().join("d.db"), None).unwrap();
    let back = db2.load().unwrap();
    assert_eq!(back.files.len(), 1000);
    assert!(back.files.iter().any(|f| f.id == 1001));
    assert!(!back.files.iter().any(|f| f.id == 1));
    assert!(back.files.iter().find(|f| f.id == 501).unwrap().missing);
    assert!(db2.delta(&back).is_empty(), "a freshly loaded catalog has nothing pending");
}

#[test]
fn a_failed_write_is_retried_not_lost() {
    let t = tempfile::tempdir().unwrap();
    let mut db = Db::open(&t.path().join("d.db"), None).unwrap();
    let mut s = db.load().unwrap();
    s.files.push(file(1, "a.txt"));
    s.next_file_id = 2;
    let d = db.delta(&s);
    drop(d); // simulate a write that never happened
    assert_eq!(db.delta(&s).row_count(), 1, "the row is still pending");
}

#[test]
fn every_persisted_field_is_noticed_when_it_changes() {
    let t = tempfile::tempdir().unwrap();
    let mut db = Db::open(&t.path().join("d.db"), None).unwrap();
    let mut s = db.load().unwrap();
    s.files.push(file(1, "a.txt"));
    s.next_file_id = 2;
    db.save(&mut s).unwrap();

    type Edit = Box<dyn Fn(&mut FileRow)>;
    let edits: Vec<(&str, Edit)> = vec![
        ("volume_id", Box::new(|f| f.volume_id += 1)),
        ("root_id", Box::new(|f| f.root_id += 1)),
        ("rel_path", Box::new(|f| f.rel_path.push('x'))),
        ("parent_path", Box::new(|f| f.parent_path.push('x'))),
        ("name", Box::new(|f| f.name.push('x'))),
        ("ext", Box::new(|f| f.ext = Some("x".into()))),
        ("kind", Box::new(|f| f.kind = Some(arkiv_core::Kind::Pdf))),
        ("size", Box::new(|f| f.size += 1)),
        ("mtime_ns", Box::new(|f| f.mtime_ns += 1)),
        ("has_thumb", Box::new(|f| f.has_thumb = !f.has_thumb)),
        ("missing", Box::new(|f| f.missing = !f.missing)),
        ("offline", Box::new(|f| f.offline = !f.offline)),
        ("abs_path", Box::new(|f| f.abs_path.push('x'))),
        ("content_hash", Box::new(|f| f.content_hash = Some("h".into()))),
        ("tag_ids", Box::new(|f| f.tag_ids.push(3))),
    ];
    for (field, edit) in edits {
        let original = s.files[0].clone();
        edit(s.files.at_mut(0));
        let d = db.delta(&s);
        assert_eq!(d.row_count(), 1, "change to `{field}` was not detected");
        db.apply(&d).unwrap();
    d.settle(&mut s);
        assert!(db.delta(&s).is_empty(), "`{field}` not settled after write");
        let _ = original;
    }
    // Everything written is read back identically.
    drop(db);
    let mut db2 = Db::open(&t.path().join("d.db"), None).unwrap();
    let back = db2.load().unwrap();
    assert_eq!(back.files[0].tag_ids, vec![3]);
    assert_eq!(back.files[0].content_hash.as_deref(), Some("h"));
    assert!(db2.delta(&back).is_empty());
}

fn log_entry(ts: i64) -> OpLogEntry {
    OpLogEntry {
        batch: format!("b{ts}"),
        file_id: ts,
        action: "move".into(),
        from_abs_path: format!("/from/{ts}"),
        to_abs_path: format!("/to/{ts}"),
        ts,
        snapshot: None,
    }
}

#[test]
fn undo_log_is_pruned_row_by_row_and_reopens_in_order() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("d.db");
    let mut db = Db::open(&path, None).unwrap();
    let mut s = db.load().unwrap();
    for ts in 0..5 {
        s.op_log.push(log_entry(ts));
    }
    assert_eq!(db.save(&mut s).unwrap(), 5);

    // Pruning old history deletes exactly those rows; nothing is rewritten.
    s.op_log.retain(|e| e.ts != 0 && e.ts != 2);
    assert_eq!(db.delta(&s).row_count(), 2);
    db.save(&mut s).unwrap();
    s.op_log.push(log_entry(9));
    assert_eq!(db.delta(&s).row_count(), 1);
    db.save(&mut s).unwrap();
    assert!(db.delta(&s).is_empty());

    drop(db);
    let mut db2 = Db::open(&path, None).unwrap();
    let mut back = db2.load().unwrap();
    let order: Vec<i64> = back.op_log.iter().map(|e| e.ts).collect();
    assert_eq!(order, vec![1, 3, 4, 9]);
    assert!(db2.delta(&back).is_empty());
    // New entries after a reopen continue the sequence (no key collisions).
    back.op_log.push(log_entry(10));
    db2.save(&mut back).unwrap();
    drop(db2);
    let order: Vec<i64> = Db::open(&path, None).unwrap().load().unwrap().op_log.iter().map(|e| e.ts).collect();
    assert_eq!(order, vec![1, 3, 4, 9, 10]);
}

#[test]
fn an_edit_made_while_a_write_is_in_flight_is_not_lost() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("d.db");
    let mut db = Db::open(&path, None).unwrap();
    let mut s = db.load().unwrap();
    s.files.push(file(1, "a.txt"));
    let d = db.delta(&s);
    // The background saver released the store lock; the UI edits the row again.
    s.files.get_mut(1).unwrap().size = 777;
    db.apply(&d).unwrap();
    d.settle(&mut s);
    assert_eq!(db.delta(&s).row_count(), 1, "the later edit is still pending");
    db.save(&mut s).unwrap();
    drop(db);
    let back = Db::open(&path, None).unwrap().load().unwrap();
    assert_eq!(back.files.get(1).unwrap().size, 777);
}

#[test]
fn rescanning_an_unchanged_folder_writes_nothing() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    let data = t.path().join("data");
    fs::create_dir_all(data.join("sub")).unwrap();
    for i in 0..20 {
        fs::write(data.join(format!("sub/f{i}.txt")), format!("{i}")).unwrap();
    }
    let root = arkiv_core::add_new_root(&data.to_string_lossy()).unwrap();
    let job = arkiv_core::start_scan_job(root.id);
    arkiv_core::scan_root_into_catalog(root.id, None, &job.1, |_| {}).unwrap();
    store::flush();
    store::with_store(|s| assert_eq!(s.files.len(), 20));
    let pending = |s: &Store| s.files.has_changes();
    store::with_store(|s| assert!(!pending(s)));

    arkiv_core::scan_root_into_catalog(root.id, None, &job.1, |_| {}).unwrap();
    store::with_store(|s| assert!(!pending(s), "an unchanged rescan must not rewrite rows"));

    fs::write(data.join("sub/f3.txt"), "changed content").unwrap();
    arkiv_core::scan_root_into_catalog(root.id, None, &job.1, |_| {}).unwrap();
    store::with_store(|s| assert_eq!(s.files.pending().upserts.len(), 1));
}
