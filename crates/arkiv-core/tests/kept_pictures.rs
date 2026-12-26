//! What happens to the small pictures Arkiv keeps of files. One test: it points
//! the data folder of this whole process somewhere else.

use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use arkiv_core::shred::{self, ShredMethod};
use arkiv_core::store;
use arkiv_core::*;

#[test]
fn kept_pictures_go_with_their_files_and_never_stay_beside_a_locked_catalog() {
    let t = tempfile::tempdir().unwrap();
    for var in ["APPDATA", "HOME", "XDG_DATA_HOME"] {
        std::env::set_var(var, t.path().join("home"));
    }
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("D");
    fs::create_dir_all(drive.join("Pics")).unwrap();
    for (i, n) in ["a.png", "b.png", "c.png"].iter().enumerate() {
        image::RgbImage::from_pixel(40 + i as u32, 30, image::Rgb([200, 90, 10])).save(drive.join("Pics").join(n)).unwrap();
    }
    register_drive(&drive.to_string_lossy(), Some("D".into()), None, None).unwrap();
    let root = add_new_root(&drive.join("Pics").to_string_lossy()).unwrap();
    let job = start_scan_job(root.id);
    scan_root_into_catalog(root.id, None, &job.1, |_| {}).unwrap();
    let id = |n: &str| store::with_store(|s| s.files.all().into_iter().find(|f| f.name == n).unwrap().id);

    let dir = preview::cache_dir();
    assert!(dir.starts_with(t.path()), "the real data folder must not be used: {}", dir.display());
    let kept = || -> Vec<PathBuf> { fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.path()).collect() };

    let ids = [id("a.png"), id("b.png"), id("c.png")];
    for i in ids {
        assert!(resolve_thumb_url(i).is_some());
    }
    assert_eq!(kept().len(), 3);

    assert_eq!(shred::shred_catalog_files(&[ids[0]], ShredMethod::Quick, &mut |_, _, _| {}).files, 1);
    assert_eq!(kept().len(), 2, "safe delete takes the picture along");
    assert_eq!(trash_selected_files(&[ids[1]]).ok, 1);
    assert_eq!(kept().len(), 1, "so does the trash");

    store::set_passphrase(None, Some("correct horse battery")).unwrap();
    assert!(resolve_thumb_url(ids[2]).is_some(), "still shown");
    let started = Instant::now();
    while !kept().is_empty() && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(kept().is_empty(), "nothing readable is left beside an encrypted catalog");
}
