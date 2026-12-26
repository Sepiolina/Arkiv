//! The "move a USB SSD onto the notebook" story, end to end, on real files:
//! plan, copy, stop half way, crash, resume, a changed original, then the
//! final check before wiping the drive.

use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

use arkiv_core::transfer::{self, OnConflict, TransferOptions, LOG};

static SERIAL: Mutex<()> = Mutex::new(());

fn write(p: &Path, data: &[u8]) {
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, data).unwrap();
}

/// A drive like a real one: thousands of small files, a few big ones,
/// nested and empty folders, non-ASCII names, OS bookkeeping.
fn make_drive(root: &Path) -> (usize, u64) {
    let mut files = 0;
    let mut bytes = 0u64;
    for year in 2019..2024 {
        for i in 0..400 {
            let data = format!("photo {year} {i} ").repeat(1 + i % 50).into_bytes();
            write(&root.join(format!("Photos/{year}/IMG_{i:04}.jpg")), &data);
            files += 1;
            bytes += data.len() as u64;
        }
    }
    let big = vec![0xA5u8; 24 * 1024 * 1024 + 123];
    write(&root.join("Videos/holiday.mp4"), &big);
    files += 1;
    bytes += big.len() as u64;
    for name in ["Документы/отчёт.txt", "日本語/ファイル.md", "Mixed Case/Space Name.txt", "Résumé.pdf", ".hidden/config"] {
        write(&root.join(name), name.as_bytes());
        files += 1;
        bytes += name.len() as u64;
    }
    fs::create_dir_all(root.join("Projects/empty/deeper")).unwrap();
    write(&root.join("System Volume Information/IndexerVolumeGuid"), b"os");
    write(&root.join(".Spotlight-V100/store"), b"os");
    (files, bytes)
}

fn opts(src: &Path, dest: &Path) -> TransferOptions {
    TransferOptions { sources: vec![src.display().to_string()], dest: dest.display().to_string(), ..Default::default() }
}

#[test]
fn usb_ssd_to_notebook() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    let ssd = t.path().join("WD Blue");
    let pc = t.path().join("Notebook/Backup");
    let (files, bytes) = make_drive(&ssd);
    let o = opts(&ssd, &pc);

    // 1. Plan: everything is new and it fits.
    let plan = transfer::plan_transfer(&o).unwrap();
    assert_eq!((plan.files, plan.bytes, plan.new_files), (files, bytes, files));
    assert!(plan.enough_space);
    assert!(plan.targets[0].ends_with("WD Blue"));

    // 2. Start, and press Stop (from another thread, like the UI does) once
    //    a few hundred files are done.
    let log_path = pc.join(LOG);
    let over = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let copy_over = over.clone();
    let stopper = std::thread::spawn(move || {
        // For as long as the copy runs, however slow the computer is.
        while !copy_over.load(std::sync::atomic::Ordering::SeqCst) {
            let lines = fs::read_to_string(&log_path).map(|s| s.lines().count()).unwrap_or(0);
            if lines >= 300 {
                transfer::cancel();
                return;
            }
            std::thread::sleep(std::time::Duration::from_micros(200));
        }
    });
    let r = transfer::run_transfer(&o, &mut |_| {});
    over.store(true, std::sync::atomic::Ordering::SeqCst);
    stopper.join().unwrap();
    let r = r.unwrap();
    assert!(r.cancelled);
    assert!(r.copied_files < files);
    let after_stop = r.copied_files;

    // 3. A crash: a half-written log line and a half-written file are left.
    {
        let mut log = fs::OpenOptions::new().append(true).open(pc.join(LOG)).unwrap();
        write!(log, "{{\"rel\":\"WD Blue/Photos/2023/IMG_0399.jpg\",\"si").unwrap();
    }
    write(&pc.join("WD Blue/Videos/.holiday.mp4.arkiv-part"), &[1u8; 1000]);

    // 4. Resume: only the rest is copied; nothing is copied twice.
    let plan = transfer::plan_transfer(&o).unwrap();
    assert_eq!(plan.done_files, after_stop);
    assert_eq!(plan.new_files + plan.check_files, files - after_stop);
    let mut last = None;
    let r = transfer::run_transfer(&o, &mut |p| last = Some(p.clone())).unwrap();
    assert!(r.complete(), "{r:?}");
    assert_eq!(r.already_files, after_stop);
    assert_eq!(r.copied_files, files - after_stop);
    let last = last.unwrap();
    assert_eq!((last.files_done, last.bytes_done), (files, bytes));

    // Everything is there, byte for byte, with folders and dates kept.
    for e in walkdir::WalkDir::new(&ssd) {
        let e = e.unwrap();
        let rel = e.path().strip_prefix(&ssd).unwrap();
        let first = rel.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned());
        if matches!(first.as_deref(), Some("System Volume Information" | ".Spotlight-V100")) {
            assert!(!pc.join("WD Blue").join(rel).exists(), "{rel:?} should not be copied");
            continue;
        }
        let copy = pc.join("WD Blue").join(rel);
        if e.file_type().is_dir() {
            assert!(copy.is_dir(), "{copy:?}");
        } else {
            assert_eq!(fs::read(e.path()).unwrap(), fs::read(&copy).unwrap(), "{rel:?}");
            let (a, b) = (fs::metadata(e.path()).unwrap(), fs::metadata(&copy).unwrap());
            assert_eq!(a.modified().unwrap(), b.modified().unwrap(), "{rel:?}");
        }
    }
    assert!(!pc.join("WD Blue/Videos/holiday.mp4.arkiv-part").exists());
    // The crash leftover is replaced by the real file.
    assert!(!pc.join("WD Blue/Videos/.holiday.mp4.arkiv-part").exists());

    // 5. A photo is edited on the drive afterwards: only it is copied again,
    //    and the older copy on the notebook is not overwritten.
    std::thread::sleep(std::time::Duration::from_millis(20));
    write(&ssd.join("Photos/2020/IMG_0001.jpg"), b"edited on the drive, different size");
    let plan = transfer::plan_transfer(&o).unwrap();
    assert_eq!((plan.done_files, plan.conflict_files), (files - 1, 1));
    let mut keep = o.clone();
    keep.on_conflict = OnConflict::KeepBoth;
    let r = transfer::run_transfer(&keep, &mut |_| {}).unwrap();
    assert_eq!((r.copied_files, r.kept_both), (1, 1));
    assert_eq!(fs::read(pc.join("WD Blue/Photos/2020/IMG_0001 (2).jpg")).unwrap(), b"edited on the drive, different size");

    // 6. The check before wiping: all good, then a damaged copy is caught.
    let c = transfer::check_transfer(&pc, 0, &mut |_| {}).unwrap();
    assert!(c.mismatched.is_empty() && c.missing.is_empty() && c.unreadable.is_empty(), "{c:?}");
    // One copy per file on the drive: for the edited photo, its newest copy.
    assert_eq!(c.checked, files);
    let mut f = fs::OpenOptions::new().write(true).open(pc.join("WD Blue/Videos/holiday.mp4")).unwrap();
    f.write_all(b"bitrot").unwrap();
    drop(f);
    let c = transfer::check_transfer(&pc, 0, &mut |_| {}).unwrap();
    assert_eq!(c.mismatched, vec!["WD Blue/Videos/holiday.mp4".to_string()]);
}

#[test]
fn several_sources_and_a_file_that_disappears() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    write(&t.path().join("SSD/Music/a.flac"), b"aaaa");
    write(&t.path().join("SSD/Work/report.docx"), b"rrrr");
    write(&t.path().join("SSD/loose.txt"), b"llll");
    let pc = t.path().join("PC");
    let o = TransferOptions {
        sources: vec![
            t.path().join("SSD/Music").display().to_string(),
            t.path().join("SSD/Work").display().to_string(),
            t.path().join("SSD/loose.txt").display().to_string(),
        ],
        dest: pc.display().to_string(),
        ..Default::default()
    };
    let plan = transfer::plan_transfer(&o).unwrap();
    assert_eq!(plan.files, 3);
    assert_eq!(plan.targets.len(), 3);
    // Removed after planning, before copying (an unplug of part of it).
    fs::remove_file(t.path().join("SSD/Work/report.docx")).unwrap();
    let r = transfer::run_transfer(&o, &mut |_| {}).unwrap();
    assert_eq!(r.copied_files, 2);
    assert!(r.complete(), "the file vanished before the run listed it: {r:?}");
    assert_eq!(fs::read(pc.join("Music/a.flac")).unwrap(), b"aaaa");
    assert_eq!(fs::read(pc.join("loose.txt")).unwrap(), b"llll");
}

#[test]
fn the_drive_is_unplugged() {
    let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let t = tempfile::tempdir().unwrap();
    let o = opts(&t.path().join("Volumes/WD Blue"), &t.path().join("PC"));
    let e = transfer::plan_transfer(&o).unwrap_err().to_string();
    assert!(e.contains("plugged in"), "{e}");
}
