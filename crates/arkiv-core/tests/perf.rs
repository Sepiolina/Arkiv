//! Load test with a large synthetic catalog. Run with:
//!   cargo test --release -p arkiv-core --test perf -- --ignored --nocapture
//! Set ARKIV_PERF_ENCRYPT=1 to run the same load against an encrypted catalog
//! (leave it unset, not empty, for a plain one).

use arkiv_core::gallery::{gallery_files, gallery_folders, gallery_index, GalleryFilter};
use std::time::Instant;

use arkiv_core::*;

#[test]
#[ignore]
fn large_catalog_operations_stay_fast() {
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    const N: i64 = 300_000;

    let time0 = Instant::now();
    store::with_store_mut(|s| {
        s.drives.push(DriveInfo { id: 1, mount_path: Some("/".into()), ..Default::default() });
        for i in 0..N {
            let folder = format!("Projects/p{}/src/m{}", i % 300, i % 7);
            let name = format!("file_{}.{}", i, if i % 3 == 0 { "jpg" } else { "txt" });
            s.files.push(FileRow {
                id: i + 1,
                volume_id: 1,
                rel_path: format!("{}/{}", folder, name),
                parent_path: folder.clone(),
                abs_path: format!("/{}/{}", folder, name),
                ext: Some(if i % 3 == 0 { "jpg".into() } else { "txt".into() }),
                kind: Some(if i % 3 == 0 { Kind::Image } else { Kind::Doc }),
                name,
                size: (i as u64 * 7919) % 5_000_000,
                mtime_ns: i * 1_000_000_000,
                ..Default::default()
            });
        }
    });

    let encrypted = std::env::var("ARKIV_PERF_ENCRYPT").is_ok();
    let pass = "perf-test-passphrase";
    store::flush();
    println!("{:<34} {:>8.1} ms  (300k rows, insert + first write)", "initial full write", time0.elapsed().as_secs_f64() * 1000.0);
    if encrypted {
        let t0 = Instant::now();
        store::set_passphrase(None, Some(pass)).unwrap();
        println!("{:<34} {:>8.1} ms", "encrypt existing catalog", t0.elapsed().as_secs_f64() * 1000.0);
    }

    let time = |label: &str, f: &mut dyn FnMut() -> usize| {
        let t0 = Instant::now();
        let n = f();
        println!("{:<34} {:>8.1} ms  ({} items)", label, t0.elapsed().as_secs_f64() * 1000.0, n);
        t0.elapsed().as_millis()
    };

    let mut worst = 0u128;
    worst = worst.max(time("browse volume root", &mut || {
        let p = browse_files(1, "", "name", None);
        p.rows.len() + p.folders.map(|f| f.len()).unwrap_or(0)
    }));
    worst = worst.max(time("browse deep folder", &mut || {
        browse_files(1, "Projects/p42/src/m3", "size:desc", None).rows.len()
    }));
    worst = worst.max(time("search 'file_12' (page 1)", &mut || {
        search_files("file_12", &Filters::default(), "name", None).rows.len()
    }));
    worst = worst.max(time("search 'file_99' (typing, warm cache)", &mut || {
        search_files("file_99", &Filters::default(), "name", None).rows.len()
    }));
    worst = worst.max(time("search 'jpg 12 p4', best first", &mut || {
        search_files("jpg 12 p4", &Filters::default(), "best", None).rows.len()
    }));
    worst = worst.max(time("search 'f' (everything), best first", &mut || {
        search_files("f", &Filters::default(), "best", None).rows.len()
    }));
    time("search 'projetcs' (typing mistake)", &mut || {
        let p = search_files("projetcs", &Filters::default(), "best", None);
        assert!(p.close);
        p.rows.len()
    });
    worst = worst.max(time("search 'holliday' (nothing like it)", &mut || {
        search_files("holliday", &Filters::default(), "best", None).rows.len()
    }));
    worst = worst.max(time("quick find 'file_77'", &mut || quick_find("file_77").files.len()));
    worst = worst.max(time("search all, sorted by size", &mut || {
        search_files("", &Filters::default(), "size:desc", None).rows.len()
    }));
    let all = GalleryFilter::default();
    worst = worst.max(time("gallery, 100,000 pictures", &mut || gallery_index(&all).ids.len()));
    worst = worst.max(time("gallery folders", &mut || gallery_folders(&all).len()));
    let first: Vec<i64> = gallery_index(&all).ids.into_iter().take(200).collect();
    worst = worst.max(time("gallery, 200 files on screen", &mut || gallery_files(&first).len()));
    worst = worst.max(time("stats", &mut || calculate_stats().largest.len()));
    let tag = create_new_tag("perf".into(), None, None).unwrap();
    worst = worst.max(time("tag 1000 files (UI-visible part)", &mut || {
        let ids: Vec<i64> = (1..=1000).collect();
        tag_file_ids(&ids, tag.id).unwrap();
        ids.len()
    }));
    time("save: 1000 tagged files (delta)", &mut || {
        store::flush();
        std::fs::metadata(t.path().join("catalog.db")).unwrap().len() as usize
    });
    time("save: 1 file changed (delta)", &mut || {
        store::with_store_mut(|s| s.files.get_mut(1235).unwrap().missing = true);
        store::flush();
        1
    });
    time("save: marked dirty, nothing changed", &mut || {
        store::with_store_mut(|_| {});
        store::flush();
        0
    });
    let tag2 = create_new_tag("perf-bulk".into(), None, None).unwrap();
    worst = worst.max(time("tag 10,000 files", &mut || {
        let ids: Vec<i64> = (50_001..=60_000).collect();
        tag_file_ids(&ids, tag2.id).unwrap();
        ids.len()
    }));
    time("save: 10,000 tagged files (delta)", &mut || {
        store::flush();
        10_000
    });
    worst = worst.max(time("untag 10,000 files", &mut || {
        let ids: Vec<i64> = (50_001..=60_000).collect();
        untag_file_ids(&ids, tag2.id);
        ids.len()
    }));
    // The scan path: every new file allocates an id.
    worst = worst.max(time("add 20,000 new files (scan merge)", &mut || {
        store::with_store_mut(|s| {
            for i in 0..20_000 {
                let id = s.alloc_file_id();
                s.files.push(FileRow {
                    id,
                    volume_id: 1,
                    name: format!("new_{i}.txt"),
                    rel_path: format!("New/new_{i}.txt"),
                    parent_path: "New".into(),
                    abs_path: format!("/New/new_{i}.txt"),
                    ..Default::default()
                });
            }
        });
        20_000
    }));
    time("save: 20,000 new files (delta)", &mut || {
        store::flush();
        20_000
    });

    time("reload catalog from open database", &mut || {
        store::reload_store();
        store::with_store(|s| s.files.len())
    });
    time("cold start: new process + unlock", &mut || {
        store::set_store_path_override(Some(t.path().join("catalog.db")));
        if encrypted {
            store::unlock(pass).unwrap();
        }
        store::with_store(|s| s.files.len())
    });
    println!("database size on disk: {:.1} MB", std::fs::metadata(t.path().join("catalog.db")).unwrap().len() as f64 / 1e6);

    // Memory and open time of a fresh process opening this catalog.
    store::flush();
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["cold_start_memory", "--exact", "--ignored", "--nocapture"])
        .env("ARKIV_PERF_DB", t.path().join("catalog.db"))
        .envs(if encrypted { vec![("ARKIV_PERF_PASS", pass)] } else { vec![] })
        .output()
        .unwrap();
    for line in String::from_utf8_lossy(&out.stdout).lines().filter(|l| l.starts_with("MEMORY")) {
        println!("{}", line);
    }

    // Interactive operations must feel instant even with 300k files.
    assert!(worst < 1500, "slowest interactive op took {} ms", worst);
}

/// Run by `large_catalog_operations_stay_fast` in a child process.
#[test]
#[ignore]
fn cold_start_memory() {
    let Ok(db) = std::env::var("ARKIV_PERF_DB") else { return };
    let rss_kb = || -> u64 {
        std::fs::read_to_string("/proc/self/status")
            .ok()
            .and_then(|s| {
                s.lines()
                    .find(|l| l.starts_with("VmRSS:"))
                    .and_then(|l| l.split_whitespace().nth(1)?.parse().ok())
            })
            .unwrap_or(0)
    };
    let before = rss_kb();
    let t0 = Instant::now();
    store::set_store_path_override(Some(db.into()));
    if let Ok(p) = std::env::var("ARKIV_PERF_PASS") {
        store::unlock(&p).unwrap();
    }
    let n = store::with_store(|s| s.files.len());
    let open_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let t1 = Instant::now();
    let hits = search_files("file_12", &Filters::default(), "name", None).total;
    let rows = browse_files(1, "Projects/p42/src/m3", "name", None).rows.len();
    let first_query_ms = t1.elapsed().as_secs_f64() * 1000.0;
    let after = rss_kb();
    println!(
        "MEMORY fresh process: {} files | open {:.0} ms | first search+browse {:.0} ms ({} hits, {} rows) | resident +{:.1} MB",
        n,
        open_ms,
        first_query_ms,
        hits,
        rows,
        after.saturating_sub(before) as f64 / 1024.0
    );
}

/// Tidy a drive of 50,000 real files (by type, keeping folders), then undo.
#[test]
#[ignore]
fn tidy_a_big_drive() {
    use std::sync::atomic::AtomicBool;
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    let drive = t.path().join("drive");
    const N: usize = 50_000;
    let exts = ["jpg", "mp4", "mp3", "pdf", "docx", "zip", "txt", "heic"];
    for i in 0..N {
        let p = drive.join(format!("folder{}/sub{}/file{}.{}", i % 200, i % 13, i, exts[i % exts.len()]));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, b"x").unwrap();
    }
    let root = add_new_root(drive.to_str().unwrap()).unwrap();
    scan_root_into_catalog(root.id, None, &AtomicBool::new(false), |_| {}).unwrap();

    let t0 = Instant::now();
    let plan = tidy::plan_tidy(&tidy::TidyRequest { root_id: root.id, ..Default::default() }).unwrap();
    let plan_s = t0.elapsed().as_secs_f64();
    assert_eq!(plan.moving_files, N as u64);
    let t1 = Instant::now();
    let rep = tidy::run_tidy(&plan.plan_id, &mut |_| {}).unwrap();
    let run_s = t1.elapsed().as_secs_f64();
    assert_eq!(rep.moved, N as u64);
    let t2 = Instant::now();
    let undo = undo_operation_batch(&rep.batch);
    let undo_s = t2.elapsed().as_secs_f64();
    assert_eq!(undo.ok, N as u32);
    println!("tidy {N} files: plan {plan_s:.2}s, move {run_s:.2}s, undo {undo_s:.2}s");
    assert!(plan_s < 5.0, "plan took {plan_s:.2}s");
}
