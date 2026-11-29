use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub portable: bool,
    pub data_dir: String,
    pub theme: Option<String>,
    pub auto_scan_on_mount: Option<bool>,
    pub exempt_self_home_dir: Option<bool>,
    pub custom_home_dir: Option<String>,
    pub custom_exempt_paths: Option<Vec<String>>,
    /// Saved "Sort into folders" rule chains.
    #[serde(default)]
    pub rule_chains: Option<Vec<crate::rules::RuleChain>>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            portable: false,
            data_dir: "data".to_string(),
            theme: Some("dark".to_string()),
            auto_scan_on_mount: Some(false),
            exempt_self_home_dir: Some(true),
            custom_home_dir: None,
            custom_exempt_paths: None,
            rule_chains: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub home_dir: String,
    pub data_dir: String,
    pub resolved_storage_path: String,
    pub is_portable: bool,
    pub exempt_self_home_dir: bool,
    pub is_removable_usb: bool,
    pub exempted_paths: Vec<String>,
    pub storage_exists: bool,
    pub storage_writable: bool,
}

static CONFIG_STORE: Mutex<Option<Config>> = Mutex::new(None);

pub fn is_path_on_removable_drive(path_str: &str) -> bool {
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "kernel32")]
        extern "system" {
            fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
        }

        if let Some(drive_letter) = path_str.chars().find(|c| c.is_ascii_alphabetic()) {
            let root = format!("{}:\\\0", drive_letter);
            let wide: Vec<u16> = OsStr::new(&root).encode_wide().collect();
            unsafe {
                // DRIVE_REMOVABLE = 2
                let dtype = GetDriveTypeW(wide.as_ptr());
                return dtype == 2;
            }
        }
        false
    }

    #[cfg(not(windows))]
    {
        path_str.starts_with("/Volumes") || path_str.starts_with("/media") || path_str.starts_with("/mnt")
    }
}

/// Return the application root directory (where the executable or main project lives)
pub fn get_app_home_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            return parent.to_path_buf();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Platform default location for Arkiv's data when not running portably.
pub fn default_app_data_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return PathBuf::from(appdata).join("Arkiv");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("Arkiv");
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
            if !xdg.is_empty() {
                return PathBuf::from(xdg).join("arkiv");
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home).join(".local").join("share").join("arkiv");
        }
    }
    get_app_home_dir().join("data")
}

/// True when a `portable.txt` marker sits next to the executable.
pub fn portable_marker_present() -> bool {
    get_app_home_dir().join("portable.txt").exists()
}

fn data_dir_for(cfg: &Config) -> PathBuf {
    // 1. Explicit custom directory
    if let Some(ref ch) = cfg.custom_home_dir {
        let trimmed = ch.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    let raw_data_dir = cfg.data_dir.trim();
    if !raw_data_dir.is_empty() && raw_data_dir != "data" {
        let p = PathBuf::from(raw_data_dir);
        if p.is_absolute() {
            return p;
        }
    }

    // 2. Portable mode: keep everything next to the executable (e.g. on a USB stick)
    let home = get_app_home_dir();
    if cfg.portable || portable_marker_present() {
        if !raw_data_dir.is_empty() && raw_data_dir != "data" {
            return home.join(raw_data_dir);
        }
        return home.join("data");
    }

    // 3. Installed mode: per-user application data directory
    let base = default_app_data_dir();
    if !raw_data_dir.is_empty() && raw_data_dir != "data" {
        return base.join(raw_data_dir);
    }
    base
}

/// Determine the active storage and database directory (always absolute).
pub fn determine_data_dir() -> PathBuf {
    data_dir_for(&get_app_config())
}

pub fn normalize_for_exemption(p: &Path) -> String {
    let s = if let Ok(canon) = p.canonicalize() {
        canon.to_string_lossy().to_string()
    } else {
        p.to_string_lossy().to_string()
    };

    let mut normalized = s.replace('\\', "/");
    if normalized.starts_with("//?/") {
        normalized = normalized[4..].to_string();
    }
    #[cfg(windows)]
    {
        normalized = normalized.to_lowercase();
    }
    normalized.trim_end_matches('/').to_string()
}

/// Returns all paths that should be exempted during scanning so the application doesn't scan itself
pub fn get_exempted_scan_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let cfg = get_app_config();

    if cfg.exempt_self_home_dir.unwrap_or(true) {
        let home = get_app_home_dir();
        paths.push(home);

        let data = determine_data_dir();
        paths.push(data);

        if let Some(ref ch) = cfg.custom_home_dir {
            let trimmed = ch.trim();
            if !trimmed.is_empty() {
                paths.push(PathBuf::from(trimmed));
            }
        }
    }

    if let Some(ref customs) = cfg.custom_exempt_paths {
        for cp in customs {
            let trimmed = cp.trim();
            if !trimmed.is_empty() {
                paths.push(PathBuf::from(trimmed));
            }
        }
    }

    // Deduplicate paths
    let mut unique = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for p in paths {
        let key = normalize_for_exemption(&p);
        if !key.is_empty() && seen.insert(key) {
            unique.push(p);
        }
    }

    unique
}

/// Checks if a candidate path is inside or equals any exempted path
pub fn is_path_exempted(candidate: &Path, exempted_paths: &[PathBuf]) -> bool {
    if exempted_paths.is_empty() {
        return false;
    }
    let cand_str = normalize_for_exemption(candidate);
    for ex in exempted_paths {
        let ex_str = normalize_for_exemption(ex);
        if ex_str.is_empty() {
            continue;
        }
        if cand_str == ex_str || cand_str.starts_with(&format!("{}/", ex_str)) {
            return true;
        }
    }
    false
}

/// Inspect current storage status, portable detection, and exemption information
pub fn get_storage_info() -> StorageInfo {
    let cfg = get_app_config();
    let home = get_app_home_dir();
    let resolved_data_dir = determine_data_dir();
    let resolved_storage_path = if resolved_data_dir.is_absolute() {
        resolved_data_dir.clone()
    } else {
        home.join(&resolved_data_dir)
    };

    let storage_exists = resolved_storage_path.exists();
    let storage_writable = if storage_exists {
        // Test write access
        let test_file = resolved_storage_path.join(".arkiv_write_test");
        match fs::write(&test_file, b"ok") {
            Ok(_) => {
                let _ = fs::remove_file(test_file);
                true
            }
            Err(_) => false,
        }
    } else {
        // Test if parent can be written
        if let Some(parent) = resolved_storage_path.parent() {
            parent.exists()
        } else {
            false
        }
    };

    let resolved_path_str = resolved_storage_path.to_string_lossy().to_string();
    let is_removable_usb = is_path_on_removable_drive(&resolved_path_str)
        || is_path_on_removable_drive(&home.to_string_lossy());

    let exempted = get_exempted_scan_paths();
    let exempted_strings = exempted
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();

    StorageInfo {
        home_dir: home.to_string_lossy().to_string(),
        data_dir: cfg.data_dir,
        resolved_storage_path: resolved_path_str,
        is_portable: cfg.portable || home.join("portable.txt").exists(),
        exempt_self_home_dir: cfg.exempt_self_home_dir.unwrap_or(true),
        is_removable_usb,
        exempted_paths: exempted_strings,
        storage_exists,
        storage_writable,
    }
}

/// Location of the bootstrap config file (must not depend on the config itself).
fn bootstrap_config_path() -> PathBuf {
    if portable_marker_present() {
        get_app_home_dir().join("data").join("arkiv_config.json")
    } else {
        default_app_data_dir().join("arkiv_config.json")
    }
}

fn load_persisted_config() -> Config {
    let home = get_app_home_dir();
    let candidates = [
        bootstrap_config_path(),
        home.join("data").join("arkiv_config.json"),
        home.join("arkiv_config.json"),
    ];

    for c in &candidates {
        if let Ok(content) = fs::read_to_string(c) {
            if let Ok(cfg) = serde_json::from_str::<Config>(&content) {
                return cfg;
            }
        }
    }

    Config::default()
}

pub fn get_app_config() -> Config {
    let mut lock = CONFIG_STORE.lock().unwrap_or_else(|e| e.into_inner());
    if lock.is_none() {
        *lock = Some(load_persisted_config());
    }
    lock.as_ref().cloned().unwrap_or_default()
}

pub fn set_app_config(config: Config) -> Result<(), String> {
    let home = get_app_home_dir();

    // Portable mode is signalled by a marker file next to the executable.
    let marker = home.join("portable.txt");
    if config.portable {
        fs::write(&marker, "arkiv-portable\n").map_err(|e| {
            format!(
                "Cannot enable portable mode: the app folder {} is not writable ({})",
                home.display(),
                e
            )
        })?;
    } else if marker.exists() {
        let _ = fs::remove_file(&marker);
    }

    let serialized = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;

    let boot = bootstrap_config_path();
    if let Some(parent) = boot.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&boot, &serialized).map_err(|e| format!("Failed to save settings: {}", e))?;

    let data_dir = data_dir_for(&config);
    if fs::create_dir_all(&data_dir).is_ok() {
        let _ = fs::write(data_dir.join("arkiv_config.json"), &serialized);
    }

    let mut lock = CONFIG_STORE.lock().unwrap_or_else(|e| e.into_inner());
    *lock = Some(config);
    drop(lock);

    // The catalog location may have changed: reload it from the new place.
    crate::store::reload_store();
    Ok(())
}
