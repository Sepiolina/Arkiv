use std::fs;
use std::process::Command;
use tempfile::tempdir;

#[test]
fn test_cli_scan_temp_folder_twice_second_run_hashes_zero_files() {
    let temp_dir = tempdir().expect("Failed to create temporary directory");
    let test_folder = temp_dir.path().join("scan_target");
    fs::create_dir_all(&test_folder).expect("Failed to create scan target folder");

    // Seed test folder with sample files
    fs::write(test_folder.join("alpha.txt"), b"First text file").unwrap();
    fs::write(test_folder.join("beta.json"), b"{\"type\": \"sample\"}").unwrap();
    fs::write(test_folder.join("gamma.bin"), &[0u8, 1, 2, 3, 4, 5]).unwrap();

    let cache_file = temp_dir.path().join("cli_cache.json");

    let bin_path = env!("CARGO_BIN_EXE_arkiv-cli");

    // First CLI scan execution
    let output1 = Command::new(bin_path)
        .arg("scan")
        .arg(&test_folder)
        .arg("--cache")
        .arg(&cache_file)
        .arg("--json")
        .output()
        .expect("Failed to execute arkiv-cli scan");

    assert!(output1.status.success(), "First scan command failed: {:?}", String::from_utf8_lossy(&output1.stderr));
    let stdout1 = String::from_utf8_lossy(&output1.stdout);
    let json1: serde_json::Value = serde_json::from_str(&stdout1).expect("Failed to parse first scan JSON");

    assert_eq!(json1["stats"]["files_scanned"], 3);
    assert_eq!(json1["stats"]["files_hashed"], 3);
    assert_eq!(json1["stats"]["files_skipped"], 0);

    // Second CLI scan execution on the exact same folder
    let output2 = Command::new(bin_path)
        .arg("scan")
        .arg(&test_folder)
        .arg("--cache")
        .arg(&cache_file)
        .arg("--json")
        .output()
        .expect("Failed to execute arkiv-cli scan for second run");

    assert!(output2.status.success(), "Second scan command failed: {:?}", String::from_utf8_lossy(&output2.stderr));
    let stdout2 = String::from_utf8_lossy(&output2.stdout);
    let json2: serde_json::Value = serde_json::from_str(&stdout2).expect("Failed to parse second scan JSON");

    assert_eq!(json2["stats"]["files_scanned"], 3);
    // ASSERTION: Second run hashes 0 files!
    assert_eq!(
        json2["stats"]["files_hashed"], 0,
        "Second CLI scan run must hash 0 files because cache index is valid"
    );
    assert_eq!(json2["stats"]["files_skipped"], 3);
}

#[test]
fn cli_reports_the_crate_version() {
    let out = Command::new(env!("CARGO_BIN_EXE_arkiv-cli"))
        .arg("--version")
        .output()
        .expect("Failed to execute arkiv-cli --version");
    assert!(out.status.success());
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(text.contains(env!("CARGO_PKG_VERSION")), "unexpected version output: {}", text);
}

#[test]
fn cli_fails_cleanly_on_missing_path() {
    let out = Command::new(env!("CARGO_BIN_EXE_arkiv-cli"))
        .args(["scan", "/definitely/not/a/real/path"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("does not exist"));
}
