//! SQLite catalog: encryption at rest, locking, migration, incremental writes.

use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use arkiv_core::persist::{self, Db};
use arkiv_core::store::{self, LegacyStore};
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
    store::with_store(|s| s.files.all().into_iter().map(|f| f.name).collect())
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
    let mut legacy = LegacyStore { next_file_id: 3, ..Default::default() };
    legacy.files.push(file(1, SECRET));
    legacy.files.push(file(2, "b.txt"));
    legacy.files[0].tag_ids = vec![7, 9];
    fs::write(t.path().join("arkiv_store.json"), serde_json::to_vec(&legacy).unwrap()).unwrap();

    store::set_store_path_override(Some(db_path(t.path())));
    assert_eq!(names(), vec![SECRET, "b.txt"]);
    assert_eq!(store::with_store(|s| s.files.get(1).unwrap().tag_ids), vec![7, 9]);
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
    let id = store::with_store_mut(|s| {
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
        id
    });
    // Reopen from disk (no flush needed: every mutation is committed).
    store::set_store_path_override(Some(db_path(t.path())));
    store::with_store(|s| {
        let f = s.files.get(id).unwrap();
        assert_eq!(f.tag_ids, vec![5, 2, 9], "tag order is preserved");
        assert_eq!(f.content_hash.as_deref(), Some("abc"));
        assert_eq!(s.next_tag_id, 10);
        assert_eq!(s.batches.len(), 1);
        assert_eq!(s.op_log[0].snapshot.as_ref().unwrap().name, "a.txt");
    });

    // Removing log entries and tags is persisted too.
    store::with_store_mut(|s| {
        s.op_log.clear();
        s.batches.clear();
        s.files.get_mut(id).unwrap().tag_ids.clear();
    });
    store::set_store_path_override(Some(db_path(t.path())));
    store::with_store(|s| {
        assert!(s.op_log.is_empty() && s.batches.is_empty() && s.files.get(id).unwrap().tag_ids.is_empty());
    });
}

#[test]
fn a_mutation_is_durable_as_soon_as_it_returns() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    add_files(&["a.txt"]);
    // Simulate the process dying right after the call: the catalog is closed
    // without any flush and reopened from disk.
    store::with_store_mut(|s| s.files.get_mut(1).unwrap().missing = true);
    store::set_store_path_override(Some(db_path(t.path())));
    assert!(store::with_store(|s| s.files.get(1).unwrap().missing));
}

#[test]
fn only_changed_rows_are_written() {
    let t = tempfile::tempdir().unwrap();
    let mut s = Db::open(&t.path().join("d.db"), None).unwrap().load().unwrap();
    s.begin();
    for i in 1..=1000 {
        s.files.push(file(i, &format!("f{i}.txt")));
    }
    s.commit().unwrap();
    let w0 = s.files.write_count();
    assert_eq!(w0, 1000);

    // Touching a row without changing it writes nothing.
    s.begin();
    let _ = s.files.get_mut(500).unwrap();
    s.files.update_ids(&[1, 2, 3], |_| {});
    s.commit().unwrap();
    assert_eq!(s.files.write_count(), w0);

    // One edit -> one row; one deletion + one insertion -> two rows.
    s.begin();
    s.files.get_mut(501).unwrap().missing = true;
    s.files.remove_ids(&[1].into());
    s.files.push(file(1001, "new.txt"));
    s.commit().unwrap();
    assert_eq!(s.files.write_count(), w0 + 3);

    // Reopen from disk: what was committed is what comes back.
    drop(s);
    let back = Db::open(&t.path().join("d.db"), None).unwrap().load().unwrap();
    assert_eq!(back.files.len(), 1000);
    assert!(back.files.contains(1001));
    assert!(!back.files.contains(1));
    assert!(back.files.get(501).unwrap().missing);
    assert!(back.pending().is_empty(), "a freshly loaded catalog has nothing pending");
}

#[test]
fn a_failed_commit_rolls_back_and_the_catalog_stays_usable() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("d.db");
    let mut s = Db::open(&path, None).unwrap().load().unwrap();
    s.files.push(file(1, "a.txt"));
    // A write lands, then the transaction is abandoned (e.g. a panic mid-way):
    s.begin();
    s.files.push(file(2, "b.txt"));
    s.tags.push(arkiv_core::Tag { id: 4, name: "x".into(), category: None, color: None, count: None });
    s.rollback();
    assert!(s.files.get(2).is_none() && s.tags.is_empty());
    // And the next mutation works normally.
    s.begin();
    s.files.push(file(3, "c.txt"));
    s.commit().unwrap();
    drop(s);
    let back = Db::open(&path, None).unwrap().load().unwrap();
    let ids: Vec<i64> = back.files.all().iter().map(|f| f.id).collect();
    assert_eq!(ids, vec![1, 3]);
}

#[test]
fn every_persisted_field_round_trips() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("d.db");
    let mut s = Db::open(&path, None).unwrap().load().unwrap();
    s.files.push(file(1, "a.txt"));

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
        ("tag_ids", Box::new(|f| f.tag_ids = vec![3, 1, 2])),
    ];
    for (field, edit) in edits {
        let before = s.files.write_count();
        edit(&mut s.files.get_mut(1).unwrap());
        assert_eq!(s.files.write_count(), before + 1, "change to `{field}` was not written");
        let expected = s.files.get(1).unwrap();
        let reread = Db::open(&path, None).unwrap().load().unwrap().files.get(1).unwrap();
        assert_eq!(reread, expected, "`{field}` did not round-trip");
    }
    assert_eq!(s.files.get(1).unwrap().tag_ids, vec![3, 1, 2], "tag order is preserved");
}

#[test]
fn schema_1_catalogs_are_upgraded_in_place() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("d.db");
    {
        let mut s = Db::open(&path, None).unwrap().load().unwrap();
        s.files.push(file(1, "old.txt"));
    }
    // Make it look like a catalog written by the previous release.
    {
        let c = rusqlite::Connection::open(&path).unwrap();
        c.execute_batch(
            "DROP INDEX files_volume_parent; DROP INDEX files_stats;
             CREATE INDEX files_volume_parent ON files(volume_id, parent_path);
             ALTER TABLE drives DROP COLUMN volume_key;
             ALTER TABLE drives DROP COLUMN subpath;
             ALTER TABLE drives DROP COLUMN last_seen;
             PRAGMA user_version = 1;",
        )
        .unwrap();
    }
    let s = Db::open(&path, None).unwrap().load().unwrap();
    assert_eq!(s.files.get(1).unwrap().name, "old.txt");
    drop(s);
    let c = rusqlite::Connection::open(&path).unwrap();
    let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    assert_eq!(v, persist::SCHEMA_VERSION);
    let n: i64 = c
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND
               ((name = 'files_volume_parent' AND sql LIKE '%size%') OR name = 'files_stats')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 2, "v2 covering indexes are in place");
    let cols: i64 = c
        .query_row(
            "SELECT count(*) FROM pragma_table_info('drives') WHERE name IN ('volume_key', 'subpath', 'last_seen')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(cols, 3, "v3 drive identity columns are in place");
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
    let mut s = Db::open(&path, None).unwrap().load().unwrap();
    for ts in 0..5 {
        s.op_log.push(log_entry(ts));
    }
    assert_eq!(s.save().unwrap(), 5);

    // Pruning old history deletes exactly those rows; nothing is rewritten.
    s.op_log.retain(|e| e.ts != 0 && e.ts != 2);
    assert_eq!(s.pending().row_count(), 2);
    s.save().unwrap();
    s.op_log.push(log_entry(9));
    assert_eq!(s.pending().row_count(), 1);
    s.save().unwrap();
    assert!(s.pending().is_empty());

    drop(s);
    let mut back = Db::open(&path, None).unwrap().load().unwrap();
    let order: Vec<i64> = back.op_log.iter().map(|e| e.ts).collect();
    assert_eq!(order, vec![1, 3, 4, 9]);
    assert!(back.pending().is_empty());
    // New entries after a reopen continue the sequence (no key collisions).
    back.op_log.push(log_entry(10));
    back.save().unwrap();
    drop(back);
    let order: Vec<i64> = Db::open(&path, None).unwrap().load().unwrap().op_log.iter().map(|e| e.ts).collect();
    assert_eq!(order, vec![1, 3, 4, 9, 10]);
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
    store::with_store(|s| assert_eq!(s.files.len(), 20));
    let writes = || store::with_store(|s| s.files.write_count());
    let w0 = writes();

    arkiv_core::scan_root_into_catalog(root.id, None, &job.1, |_| {}).unwrap();
    assert_eq!(writes(), w0, "an unchanged rescan must not rewrite rows");

    fs::write(data.join("sub/f3.txt"), "changed content").unwrap();
    let s3 = arkiv_core::scan_root_into_catalog(root.id, None, &job.1, |_| {}).unwrap();
    assert_eq!(writes(), w0 + 1);
    assert_eq!(s3.updated, 1);

    fs::remove_file(data.join("sub/f4.txt")).unwrap();
    let s4 = arkiv_core::scan_root_into_catalog(root.id, None, &job.1, |_| {}).unwrap();
    assert_eq!(s4.missing, 1);
}

#[test]
fn prepare_to_unplug_writes_everything_and_releases_the_files() {
    let t = tempfile::tempdir().unwrap();
    let _g = isolated(t.path());
    add_files(&["a.txt", "b.txt"]);
    let wal = t.path().join("catalog.db-wal");
    assert!(wal.exists(), "an open catalog has a write-ahead log beside it");

    store::close_for_unplug().unwrap();
    assert!(!wal.exists(), "everything is in the main file; no side files left on the drive");
    assert!(!t.path().join("catalog.db-shm").exists());
    let st = store::catalog_status();
    assert!(st.closed);
    assert!(names().is_empty(), "closed: nothing is read");
    store::with_store_mut(|s| s.files.push(file(99, "lost.txt")));
    assert!(!t.path().join("catalog.db-wal").exists(), "closed: nothing is written or reopened");

    store::reopen_catalog();
    assert_eq!(names(), vec!["a.txt", "b.txt"]);
    assert!(!store::catalog_status().closed);
}
