//! Load test with a large synthetic catalog. Run with:
//!   cargo test --release -p arkiv-core --test perf -- --ignored --nocapture
//! Set ARKIV_PERF_ENCRYPT=1 to run the same load against an encrypted catalog.

use std::time::Instant;

use arkiv_core::*;

#[test]
#[ignore]
fn large_catalog_operations_stay_fast() {
    let t = tempfile::tempdir().unwrap();
    store::set_store_path_override(Some(t.path().join("catalog.db")));
    const N: i64 = 300_000;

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
    let time0 = Instant::now();
    store::flush();
    println!("{:<34} {:>8.1} ms  (300k rows, first write)", "initial full write", time0.elapsed().as_secs_f64() * 1000.0);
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
    worst = worst.max(time("search all, sorted by size", &mut || {
        search_files("", &Filters::default(), "size:desc", None).rows.len()
    }));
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
        store::with_store_mut(|s| s.files.at_mut(1234).missing = true);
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

    // Interactive operations must feel instant even with 300k files.
    assert!(worst < 1500, "slowest interactive op took {} ms", worst);
}
