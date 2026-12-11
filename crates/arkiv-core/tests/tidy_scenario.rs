//! "Tidy up my drive", end to end on real files: a messy drive is sorted by
//! type, date, tag and the user's own groups; names never clash, programs and
//! projects stay whole, nothing is lost, a second run does nothing, and Undo
//! puts every byte back where it was.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use arkiv_core::tidy::{self, StayReason, TidyGroup, TidyHow, TidyRequest};
use arkiv_core::*;

static SERIAL: Mutex<()> = Mutex::new(());

fn write(p: &Path, data: &[u8]) {
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, data).unwrap();
}

/// Set a file's modified date to `days` after 2000-01-01.
fn set_date(p: &Path, unix_secs: u64) {
    let f = fs::File::options().write(true).open(p).unwrap();
    f.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(unix_secs)).unwrap();
}

/// Every file under `dir` (relative path → bytes), skipping nothing.
fn snapshot(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    for e in walkdir::WalkDir::new(dir).into_iter().flatten() {
        if e.file_type().is_file() {
            let rel = e.path().strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/");
            out.insert(rel, fs::read(e.path()).unwrap());
        }
    }
    out
}

fn dirs(dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = walkdir::WalkDir::new(dir)
        .min_depth(1)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_dir())
        .map(|e| e.path().strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/"))
        .collect();
    out.sort();
    out
}

/// A drive the way people's drives look.
fn messy_drive(root: &Path) {
    write(&root.join("DCIM/100CANON/IMG_0001.jpg"), b"canon photo one");
    write(&root.join("DCIM/100CANON/IMG_0002.jpg"), b"canon photo two");
    write(&root.join("DCIM/100CANON/Thumbs.db"), b"windows thumbnail cache");
    write(&root.join("Phone/IMG_0001.jpg"), b"phone photo, same name, other picture");
    write(&root.join("Phone/Holiday 2019/beach.heic"), b"beach");
    write(&root.join("Downloads/movie.mp4"), b"a movie");
    write(&root.join("Downloads/song.mp3"), b"a song");
    write(&root.join("Downloads/report.pdf"), b"a report");
    write(&root.join("Downloads/setup.exe"), b"an installer");
    write(&root.join("Downloads/big.mkv.crdownload"), b"still downloading");
    write(&root.join("notes.txt"), b"top level notes");
    write(&root.join("Café/menü.docx"), "non-ascii".as_bytes());
    // A code project and an installed program: must not be split up.
    write(&root.join("Projects/site/package.json"), b"{}");
    write(&root.join("Projects/site/index.js"), b"console.log(1)");
    write(&root.join("Projects/site/img/logo.png"), b"logo");
    write(&root.join("Games/Chess/chess.exe"), b"game");
    write(&root.join("Games/Chess/engine.dll"), b"dll1");
    write(&root.join("Games/Chess/ui.dll"), b"dll2");
    fs::create_dir_all(root.join("Empty folder")).unwrap();
}

fn add_and_scan(dir: &Path) -> Root {
    let root = add_new_root(dir.to_str().unwrap()).unwrap();
    scan_root_into_catalog(root.id, None, &AtomicBool::new(false), |_| {}).unwrap();
    root
}

fn rescan(root: &Root) -> ScanSummary {
    scan_root_into_catalog(root.id, None, &AtomicBool::new(false), |_| {}).unwrap()
}

/// Every catalog row of the drive points at a file that is really there.
fn catalog_matches_disk() -> usize {
    let rows = query::get_catalog_files();
    for r in &rows {
        assert!(Path::new(&r.abs_path).is_file(), "catalog points at a missing file: {}", r.abs_path);
        assert!(!r.missing, "{} is flagged missing", r.abs_path);
    }
    rows.len()
}

fn run(plan_id: &str) -> tidy::TidyReport {
    let mut last = None;
    let rep = tidy::run_tidy(plan_id, &mut |p| last = Some(p.clone())).unwrap();
    let last = last.expect("progress was reported");
    assert_eq!(last.phase, "done");
    assert_eq!(last.done, last.total);
    rep
}

#[test]
fn messy_drive_by_type_then_undo() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("USB");
    messy_drive(&drive);
    let before = snapshot(&drive);
    let dirs_before = dirs(&drive);
    let root = add_and_scan(&drive);
    let rows_before = catalog_matches_disk();

    // Tag a photo: tags must follow the file.
    let tag = create_new_tag("Family".into(), None, None).unwrap();
    let canon = query::get_catalog_files().into_iter().find(|r| r.name == "IMG_0002.jpg").unwrap();
    tag_file_ids(&[canon.id], tag.id).unwrap();

    // 1. Look first.
    let plan = tidy::plan_tidy(&TidyRequest { root_id: root.id, ..Default::default() }).unwrap();
    assert!(snapshot(&drive) == before, "planning moves nothing");
    let group = |name: &str| plan.groups.iter().find(|g| g.name == name).map(|g| g.files).unwrap_or(0);
    assert_eq!(group("Pictures"), 4, "{:?}", plan.groups);
    assert_eq!(group("Videos"), 1);
    assert_eq!(group("Music"), 1);
    assert_eq!(group("Documents"), 3, "pdf, txt and docx");
    assert_eq!(group("Programs"), 1, "the installer in Downloads");
    assert_eq!(plan.groups[0].name, "Pictures", "groups come in a fixed, friendly order");
    let stays = |r: StayReason| plan.staying.iter().find(|s| s.reason == r).map(|s| s.files).unwrap_or(0);
    assert_eq!(stays(StayReason::AppOrProject), 6, "the project and the game stay whole");
    assert_eq!(stays(StayReason::Hidden), 2, "Thumbs.db and the unfinished download");
    assert_eq!(plan.moving_files, 10);
    assert_eq!(plan.renamed, 0, "folders are kept, so the two IMG_0001.jpg do not clash");
    assert!(!plan.examples.is_empty());
    assert!(plan.examples[0].to.starts_with("Sorted/Pictures/"), "{:?}", plan.examples);

    // 2. Tidy up.
    let rep = run(&plan.plan_id);
    assert_eq!((rep.moved, rep.failed, rep.skipped), (10, 0, 0), "{:?}", rep.messages);
    assert!(!rep.batch.is_empty());
    let after = snapshot(&drive);
    for (rel, want) in [
        ("Sorted/Pictures/DCIM/100CANON/IMG_0001.jpg", "canon photo one"),
        ("Sorted/Pictures/Phone/IMG_0001.jpg", "phone photo, same name, other picture"),
        ("Sorted/Pictures/Phone/Holiday 2019/beach.heic", "beach"),
        ("Sorted/Videos/Downloads/movie.mp4", "a movie"),
        ("Sorted/Documents/notes.txt", "top level notes"),
        ("Sorted/Documents/Café/menü.docx", "non-ascii"),
        ("Sorted/Programs/Downloads/setup.exe", "an installer"),
        ("Projects/site/img/logo.png", "logo"),
        ("Games/Chess/ui.dll", "dll2"),
        ("Downloads/big.mkv.crdownload", "still downloading"),
    ] {
        assert_eq!(after.get(rel).map(|b| String::from_utf8_lossy(b).to_string()).as_deref(), Some(want), "{}", rel);
    }
    assert_eq!(after.len(), before.len(), "no file lost or duplicated");
    let mut a: Vec<&Vec<u8>> = after.values().collect();
    let mut b: Vec<&Vec<u8>> = before.values().collect();
    a.sort();
    b.sort();
    assert_eq!(a, b, "every byte is still there");
    // Folders the files left empty are gone; folders that still hold
    // something (or were empty before) are not.
    assert!(!drive.join("Phone").exists());
    assert!(!drive.join("Café").exists());
    assert!(drive.join("DCIM/100CANON/Thumbs.db").exists());
    assert!(drive.join("Downloads").exists(), "the unfinished download keeps its folder");
    assert!(drive.join("Empty folder").is_dir(), "an empty folder the user made is not ours to remove");
    assert!(rep.removed_folders >= 3, "{}", rep.removed_folders);

    // The catalog followed every file, with its tags.
    assert_eq!(catalog_matches_disk(), rows_before);
    let moved = query::get_catalog_files().into_iter().find(|r| r.id == canon.id).unwrap();
    assert!(moved.abs_path.ends_with("IMG_0002.jpg") && moved.abs_path.contains("Sorted"));
    assert_eq!(moved.tag_ids, vec![tag.id]);
    let again = rescan(&root);
    assert_eq!((again.added, again.missing), (0, 0), "a rescan finds nothing new or lost");

    // 3. A second run has nothing to do.
    let plan2 = tidy::plan_tidy(&TidyRequest { root_id: root.id, ..Default::default() }).unwrap();
    assert_eq!(plan2.moving_files, 0);
    assert_eq!(plan2.staying.iter().find(|s| s.reason == StayReason::AlreadySorted).map(|s| s.files), Some(10));

    // 4. Undo puts everything back, byte for byte, folder for folder.
    let hist = list_operation_batches(10);
    assert_eq!(hist[0].action, "tidy");
    assert_eq!(hist[0].count, 10);
    assert!(hist[0].items.iter().all(|i| i.file_id != 0), "folders are not listed as files");
    let undo = undo_operation_batch(&rep.batch);
    assert_eq!((undo.ok, undo.failed), (10, 0), "{:?}", undo.messages);
    assert!(snapshot(&drive) == before);
    assert_eq!(dirs(&drive), dirs_before, "the Sorted folders are gone, the old ones are back");
    assert_eq!(catalog_matches_disk(), rows_before);
    let back = query::get_catalog_files().into_iter().find(|r| r.id == canon.id).unwrap();
    assert_eq!(back.abs_path, canon.abs_path);
    assert_eq!(back.tag_ids, vec![tag.id]);
    assert!(list_operation_batches(10)[0].undone);
    let again = rescan(&root);
    assert_eq!((again.added, again.missing), (0, 0));
}

#[test]
fn flat_folders_number_names_instead_of_overwriting() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("Card");
    write(&drive.join("a/IMG_0001.jpg"), b"one");
    write(&drive.join("b/IMG_0001.jpg"), b"two");
    write(&drive.join("c/IMG_0001.jpg"), b"three");
    // Already sorted earlier: stays, and its name is taken.
    write(&drive.join("Sorted/Pictures/IMG_0001.jpg"), b"zero");
    let before = snapshot(&drive);
    let root = add_and_scan(&drive);

    let req = TidyRequest { root_id: root.id, keep_folders: false, ..Default::default() };
    let plan = tidy::plan_tidy(&req).unwrap();
    assert_eq!(plan.moving_files, 3);
    assert_eq!(plan.renamed, 3, "every new IMG_0001.jpg needs a number");
    let rep = run(&plan.plan_id);
    assert_eq!(rep.moved, 3, "{:?}", rep.messages);
    assert_eq!(rep.renamed, 3);
    let after = snapshot(&drive);
    let names: Vec<&str> = after.keys().map(String::as_str).collect();
    assert_eq!(
        names,
        vec![
            "Sorted/Pictures/IMG_0001 (2).jpg",
            "Sorted/Pictures/IMG_0001 (3).jpg",
            "Sorted/Pictures/IMG_0001 (4).jpg",
            "Sorted/Pictures/IMG_0001.jpg"
        ]
    );
    assert_eq!(after["Sorted/Pictures/IMG_0001.jpg"], b"zero", "never overwritten");
    assert_eq!(catalog_matches_disk(), 4);

    // Undo: the pre-existing Sorted folder stays (it was not ours), the rest
    // goes back.
    let undo = undo_operation_batch(&rep.batch);
    assert_eq!(undo.ok, 3, "{:?}", undo.messages);
    assert!(snapshot(&drive) == before);
    assert!(drive.join("Sorted/Pictures").is_dir());
}

#[test]
fn by_date_by_tag_and_by_my_groups() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("Disk");
    write(&drive.join("old.jpg"), b"2019");
    write(&drive.join("new.jpg"), b"2024");
    write(&drive.join("homework-math.pdf"), b"school");
    write(&drive.join("song.flac"), b"music");
    set_date(&drive.join("old.jpg"), 1_563_000_000); // 2019-07-13
    set_date(&drive.join("new.jpg"), 1_709_600_000); // 2024-03-05
    set_date(&drive.join("homework-math.pdf"), 1_709_600_000);
    set_date(&drive.join("song.flac"), 1_709_600_000);
    let root = add_and_scan(&drive);

    // By date: year, then month.
    let plan = tidy::plan_tidy(&TidyRequest { root_id: root.id, how: TidyHow::Date, ..Default::default() }).unwrap();
    let folders: Vec<(&str, u64)> = plan.groups.iter().map(|g| (g.folder.as_str(), g.files)).collect();
    assert_eq!(folders, vec![("Sorted/2024/03 March", 3), ("Sorted/2019/07 July", 1)], "newest first");
    assert_eq!(plan.groups[0].name, "2024 · March");
    let years = tidy::plan_tidy(&TidyRequest { root_id: root.id, how: TidyHow::Date, years_only: true, ..Default::default() })
        .unwrap();
    assert_eq!(years.groups.iter().map(|g| g.folder.as_str()).collect::<Vec<_>>(), vec!["Sorted/2024", "Sorted/2019"]);

    // By tag: untagged files stay unless an "everything else" folder is given.
    let school = create_new_tag("School".into(), None, Some("#22c55e".into())).unwrap();
    let pdf = query::get_catalog_files().into_iter().find(|r| r.name.starts_with("homework")).unwrap();
    tag_file_ids(&[pdf.id], school.id).unwrap();
    let plan = tidy::plan_tidy(&TidyRequest { root_id: root.id, how: TidyHow::Tag, ..Default::default() }).unwrap();
    assert_eq!(plan.moving_files, 1);
    assert_eq!(plan.groups[0].folder, "Sorted/School");
    assert_eq!(plan.groups[0].color.as_deref(), Some("#22c55e"));
    assert_eq!(plan.staying.iter().find(|s| s.reason == StayReason::NoGroup).map(|s| s.files), Some(3));
    let plan = tidy::plan_tidy(&TidyRequest {
        root_id: root.id,
        how: TidyHow::Tag,
        others_folder: Some("Everything else".into()),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(plan.moving_files, 4);
    assert_eq!(plan.groups.last().unwrap().folder, "Sorted/Everything else");

    // My groups: first match wins; a word, a kind or an extension is enough.
    let groups = vec![
        TidyGroup { name: "School stuff".into(), icon: Some("🎒".into()), words: vec!["HOMEWORK".into()], ..Default::default() },
        TidyGroup { name: "Fun".into(), kinds: vec![query::Kind::Image], extensions: vec![".FLAC".into()], ..Default::default() },
    ];
    let plan = tidy::plan_tidy(&TidyRequest { root_id: root.id, how: TidyHow::Groups, groups, ..Default::default() }).unwrap();
    let got: Vec<(&str, u64)> = plan.groups.iter().map(|g| (g.name.as_str(), g.files)).collect();
    assert_eq!(got, vec![("Fun", 3), ("School stuff", 1)]);
    assert_eq!(plan.groups[1].icon.as_deref(), Some("🎒"));
    let rep = run(&plan.plan_id);
    assert_eq!(rep.moved, 4, "{:?}", rep.messages);
    assert!(drive.join("Sorted/School stuff/homework-math.pdf").is_file());
    assert!(drive.join("Sorted/Fun/song.flac").is_file());
    assert_eq!(catalog_matches_disk(), 4);
    assert_eq!(undo_operation_batch(&rep.batch).ok, 4);
    assert!(drive.join("song.flac").is_file());
    assert!(!drive.join("Sorted").exists());
}

#[test]
fn a_stale_preview_never_moves_the_wrong_thing() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("D");
    write(&drive.join("a.jpg"), b"a");
    write(&drive.join("b.jpg"), b"b");
    write(&drive.join("c.mp3"), b"c");
    let root = add_and_scan(&drive);

    let plan = tidy::plan_tidy(&TidyRequest { root_id: root.id, ..Default::default() }).unwrap();
    // After the preview: one file is deleted, and someone puts a file where
    // another one is headed.
    fs::remove_file(drive.join("b.jpg")).unwrap();
    write(&drive.join("Sorted/Music/c.mp3"), b"someone else's");

    assert!(tidy::run_tidy("plan-nope", &mut |_| {}).is_err(), "an unknown preview is refused");
    let rep = run(&plan.plan_id);
    assert_eq!((rep.moved, rep.skipped, rep.failed), (2, 1, 0), "{:?}", rep.messages);
    assert_eq!(rep.renamed, 1);
    assert_eq!(fs::read(drive.join("Sorted/Music/c.mp3")).unwrap(), b"someone else's");
    assert_eq!(fs::read(drive.join("Sorted/Music/c (2).mp3")).unwrap(), b"c");
    assert!(tidy::run_tidy(&plan.plan_id, &mut |_| {}).is_err(), "a preview is used once");

    // Nothing to do: no history entry. The deleted file is known to be gone.
    let n = list_operation_batches(50).len();
    let plan = tidy::plan_tidy(&TidyRequest { root_id: root.id, ..Default::default() }).unwrap();
    assert_eq!(plan.moving_files, 0);
    assert_eq!(plan.staying.iter().find(|s| s.reason == StayReason::Missing).map(|s| s.files), Some(1));
    let rep = run(&plan.plan_id);
    assert_eq!(rep.moved, 0);
    assert!(rep.batch.is_empty());
    assert_eq!(list_operation_batches(50).len(), n);
}

#[test]
fn only_one_folder_of_the_drive() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("Drive");
    write(&drive.join("Downloads/x.pdf"), b"x");
    write(&drive.join("Downloads/y.png"), b"y");
    write(&drive.join("Work/z.pdf"), b"z");
    let root = add_and_scan(&drive);
    let inside: PathBuf = drive.join("Downloads");
    let plan = tidy::plan_tidy(&TidyRequest {
        root_id: root.id,
        inside: Some(inside.to_string_lossy().to_string()),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(plan.total_files, 2);
    assert_eq!(plan.moving_files, 2);
    run(&plan.plan_id);
    assert!(drive.join("Downloads/Sorted/Documents/x.pdf").is_file());
    assert!(drive.join("Work/z.pdf").is_file(), "outside the chosen folder: untouched");
    assert!(drive.join("Downloads").is_dir(), "the chosen folder itself is never removed");

    let outside = tidy::plan_tidy(&TidyRequest {
        root_id: root.id,
        inside: Some(t.path().to_string_lossy().to_string()),
        ..Default::default()
    });
    assert!(outside.is_err());
}

#[test]
fn places_list_counts_files() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("Stick");
    write(&drive.join("a.txt"), b"12345");
    write(&drive.join("b/c.txt"), b"123");
    let root = add_and_scan(&drive);
    let places = tidy::tidy_places();
    let p = places.iter().find(|p| p.root_id == root.id).unwrap();
    assert_eq!((p.files, p.bytes, p.available), (2, 8, true));
    assert_eq!(p.name, "Stick");
}

#[test]
fn a_folder_that_repeats_its_group_is_not_doubled() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("Old laptop");
    write(&drive.join("Videos/Birthday.mp4"), b"v");
    write(&drive.join("Photos/2024/Oslo/IMG_1.jpg"), b"p");
    write(&drive.join("music/Bonobo/01.flac"), b"m");
    write(&drive.join("Downloads/clip.mp4"), b"d");
    let root = add_and_scan(&drive);
    let plan = tidy::plan_tidy(&TidyRequest { root_id: root.id, ..Default::default() }).unwrap();
    run(&plan.plan_id);
    for rel in ["Sorted/Videos/Birthday.mp4", "Sorted/Pictures/2024/Oslo/IMG_1.jpg", "Sorted/Music/Bonobo/01.flac", "Sorted/Videos/Downloads/clip.mp4"] {
        assert!(drive.join(rel).is_file(), "{}: {:?}", rel, snapshot(&drive).keys().collect::<Vec<_>>());
    }
}
