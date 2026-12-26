//! Thin Tauri command layer over `arkiv-core`.
//!
//! Anything that touches the disk heavily runs with `#[tauri::command(async)]`
//! so it executes on a worker thread instead of freezing the window.
//! Errors are returned as `Err(String)` so the frontend can show them.

use std::path::Path;

use arkiv_core as core;
use arkiv_core::gallery::{self, GalleryFile, GalleryFilter, GalleryFolder, GalleryIndex, ReadReport};
use arkiv_core::games::{self, Found, Game, GameChange, GamePicture, NewGame};
use arkiv_core::{
    BatchInfo, BatchRenameResult, CompareResult, Config, DriveInfo, DupPage, FilePage, FileRow,
    Filters, OrganizeOptions, PlanItem, Progress, RenameItem, Report, Root, StorageInfo, Tag, VerifyReport,
};
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;

type CmdResult<T> = Result<T, String>;

/// Commands that read or change the catalog refuse to run while an encrypted
/// catalog is locked (the core also ignores them, this just gives a clear error).
fn require_unlocked() -> CmdResult<()> {
    if core::store::catalog_status().locked {
        Err(core::ArkivError::CatalogLocked.to_string())
    } else {
        Ok(())
    }
}

// ==================== Catalog encryption ====================

#[tauri::command(async)]
pub fn catalog_status() -> core::store::CatalogStatus {
    core::store::catalog_status()
}

#[tauri::command(async)]
pub fn unlock_catalog(passphrase: String, totp_code: Option<String>) -> CmdResult<()> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    let totp_code = totp_code.map(zeroize::Zeroizing::new);
    core::store::unlock_with_totp(&passphrase, totp_code.as_deref().map(String::as_str))
        .map_err(|e| e.to_string())?;
    // A tidy cut off by a crash is repaired as soon as the catalog can be read.
    core::tidy::recover_interrupted();
    Ok(())
}

#[tauri::command(async)]
pub fn begin_catalog_totp() -> CmdResult<core::totp::TotpSetup> {
    core::store::begin_catalog_totp().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn enable_catalog_totp(
    passphrase: String,
    secret: String,
    code: String,
) -> CmdResult<core::totp::TotpRecoveryResult> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    let secret = zeroize::Zeroizing::new(secret);
    let code = zeroize::Zeroizing::new(code);
    core::store::enable_catalog_totp(&passphrase, &secret, &code).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn disable_catalog_totp(passphrase: String, code: String) -> CmdResult<()> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    let code = zeroize::Zeroizing::new(code);
    core::store::disable_catalog_totp(&passphrase, &code).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn regenerate_catalog_recovery_codes(
    passphrase: String,
    code: String,
) -> CmdResult<core::totp::TotpRecoveryResult> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    let code = zeroize::Zeroizing::new(code);
    core::store::regenerate_catalog_recovery_codes(&passphrase, &code).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn lock_catalog() -> CmdResult<()> {
    core::store::lock_catalog().map_err(|e| e.to_string())
}

/// `new_passphrase = None` removes encryption; `current` is needed when the
/// catalog is already encrypted.
#[tauri::command(async)]
pub fn set_catalog_passphrase(current: Option<String>, new_passphrase: Option<String>) -> CmdResult<()> {
    let current = current.map(zeroize::Zeroizing::new);
    let new_passphrase = new_passphrase.map(zeroize::Zeroizing::new);
    core::store::set_passphrase(
        current.as_ref().map(|c| c.as_str()),
        new_passphrase.as_ref().map(|n| n.as_str()),
    )
    .map_err(|e| e.to_string())
}

// ==================== Volumes & roots ====================

#[tauri::command(async)]
pub fn list_drives() -> Vec<DriveInfo> {
    core::list_detected_drives()
}

#[tauri::command(async)]
pub fn scan_system_drives() -> Vec<DriveInfo> {
    core::scan_and_refresh_drives()
}

#[tauri::command(async)]
pub fn mount_drive(
    mount_path: String,
    label: Option<String>,
    total_bytes: Option<u64>,
    available_bytes: Option<u64>,
) -> CmdResult<DriveInfo> {
    require_unlocked()?;
    core::register_drive(&mount_path, label, total_bytes, available_bytes)
}

#[tauri::command(async)]
pub fn unmount_drive(id: i64) {
    core::unregister_drive(id);
    core::store::flush();
}

/// Native folder picker. Runs on a worker thread (blocking dialogs must not
/// run on the main thread).
#[tauri::command(async)]
pub fn select_folder(app: AppHandle, title: Option<String>) -> Option<String> {
    app.dialog()
        .file()
        .set_title(title.as_deref().unwrap_or("Select a folder or drive for Arkiv"))
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn add_root(path: String) -> CmdResult<Root> {
    require_unlocked()?;
    core::add_new_root(&path)
}

#[tauri::command(async)]
pub fn list_roots() -> Vec<Root> {
    core::get_configured_roots()
}

#[tauri::command(async)]
pub fn remove_root(id: i64) {
    core::delete_root(id);
    core::store::flush();
}

// ==================== Scan ====================

fn spawn_scan(app: AppHandle, root_id: i64, subpath: Option<String>) -> CmdResult<String> {
    require_unlocked()?;
    if core::tidy::is_running() {
        return Err("Tidying up is moving files right now. Scan again when it is done.".into());
    }
    // Validate before starting so the UI gets an immediate, clear error.
    if core::volume::resolve_scan_target(root_id).is_none() {
        return Err(format!("Root #{} is not configured. Add the folder first.", root_id));
    }
    let (job_id, cancel) = core::start_scan_job(root_id);
    let job = job_id.clone();
    std::thread::spawn(move || {
        let result = core::error::catch_panic("scanning", || {
            let emit = |mut p: Progress| {
                p.job_id = Some(job.clone());
                let _ = app.emit("progress", p);
            };
            core::scan_root_into_catalog(root_id, subpath.as_deref(), &cancel, emit)
        })
        .and_then(|r| r);
        if let Err(e) = result {
            let _ = app.emit(
                "progress",
                Progress {
                    done: 0,
                    total: Some(0),
                    bytes_done: 0,
                    current: e,
                    phase: "error".into(),
                    job_id: Some(job.clone()),
                },
            );
        }
        core::finish_scan_job(&job, &cancel);
    });
    Ok(job_id)
}

#[tauri::command(async)]
pub fn start_scan(app: AppHandle, root_id: i64) -> CmdResult<String> {
    require_unlocked()?;
    spawn_scan(app, root_id, None)
}

#[tauri::command(async)]
pub fn selective_scan(app: AppHandle, root_id: i64, subpath: Option<String>) -> CmdResult<String> {
    require_unlocked()?;
    spawn_scan(app, root_id, subpath)
}

#[tauri::command]
pub fn cancel_scan(job_id: String) {
    core::cancel_scan_job(&job_id);
}

// ==================== Data ====================

#[tauri::command(async)]
pub fn browse(volume_id: i64, path: String, sort: String, cursor: Option<String>) -> CmdResult<FilePage> {
    core::error::catch_panic("browsing", || {
        core::browse_files(volume_id, &path, &sort, cursor.as_deref())
    })
}

#[tauri::command(async)]
pub fn search(text: String, filters: Option<Filters>, sort: String, cursor: Option<String>) -> CmdResult<FilePage> {
    core::error::catch_panic("searching", || {
        core::search_files(&text, &filters.unwrap_or_default(), &sort, cursor.as_deref())
    })
}

#[tauri::command(async)]
pub fn search_folders(text: String, volume_id: Option<i64>) -> CmdResult<Vec<core::FolderHit>> {
    core::error::catch_panic("searching", || core::search_folders(&text, volume_id, 12))
}

/// The few best hits, for Ctrl+K.
#[tauri::command(async)]
pub fn quick_find(text: String) -> CmdResult<core::QuickFind> {
    core::error::catch_panic("searching", || core::quick_find(&text))
}

static DUP_CANCEL: std::sync::OnceLock<
    std::sync::Mutex<Option<std::sync::Arc<std::sync::atomic::AtomicBool>>>,
> = std::sync::OnceLock::new();

fn dup_cancel_slot(
) -> &'static std::sync::Mutex<Option<std::sync::Arc<std::sync::atomic::AtomicBool>>> {
    DUP_CANCEL.get_or_init(|| std::sync::Mutex::new(None))
}

#[tauri::command(async)]
pub fn get_duplicates(app: AppHandle, cursor: Option<String>) -> CmdResult<DupPage> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    let _ = cursor;
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = dup_cancel_slot().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = guard.replace(Arc::clone(&flag)) {
            prev.store(true, Ordering::Relaxed);
        }
    }

    let page = core::error::catch_panic("finding duplicates", || {
        core::find_duplicates_with_progress(&flag, |p| {
            let _ = app.emit("duplicates-progress", p);
        })
    });

    {
        let mut guard = dup_cancel_slot().lock().unwrap_or_else(|e| e.into_inner());
        if guard.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, &flag)) {
            *guard = None;
        }
    }

    page
}

#[tauri::command]
pub fn cancel_duplicates() {
    use std::sync::atomic::Ordering;
    let guard = dup_cancel_slot().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(flag) = guard.as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command(async)]
pub fn get_stats() -> CmdResult<core::Stats> {
    core::error::catch_panic("counting", core::calculate_stats)
}

#[tauri::command(async)]
pub fn get_thumb(file_id: i64) -> CmdResult<Option<String>> {
    core::error::catch_panic("making a thumbnail", || core::resolve_thumb_url(file_id))
}

#[tauri::command(async)]
pub fn gallery_index(filter: GalleryFilter) -> CmdResult<GalleryIndex> {
    require_unlocked()?;
    core::error::catch_panic("opening the gallery", || gallery::gallery_index(&filter))
}

#[tauri::command(async)]
pub fn gallery_folders(filter: GalleryFilter) -> CmdResult<Vec<GalleryFolder>> {
    require_unlocked()?;
    core::error::catch_panic("opening the gallery", || gallery::gallery_folders(&filter))
}

#[tauri::command(async)]
pub fn gallery_files(ids: Vec<i64>) -> CmdResult<Vec<GalleryFile>> {
    require_unlocked()?;
    core::error::catch_panic("opening the gallery", || gallery::gallery_files(&ids))
}

/// Looks into photos that weren't read yet, for a second at most.
#[tauri::command(async)]
pub fn read_gallery() -> CmdResult<ReadReport> {
    require_unlocked()?;
    core::error::catch_panic("reading photo dates", || gallery::read_some(std::time::Duration::from_millis(900)))
}

/// Answers `arkivmedia://localhost/<file id>`: pictures and videos of the
/// catalog as they are, for the gallery's viewer.
pub fn serve_media(request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let id = request.uri().path().trim_start_matches('/').parse::<i64>().ok();
    let range = request.headers().get("range").and_then(|v| v.to_str().ok());
    let served = match (id, require_unlocked()) {
        (Some(id), Ok(())) => core::error::catch_panic("showing a file", || gallery::serve(id, range)).ok(),
        _ => None,
    }
    .unwrap_or(gallery::Served { status: 404, mime: "text/plain", ..Default::default() });
    let mut answer = tauri::http::Response::builder()
        .status(served.status)
        .header("Content-Type", served.mime)
        .header("Accept-Ranges", "bytes")
        .header("X-Content-Type-Options", "nosniff")
        // Nothing of the user's is left behind in the web view's own cache.
        .header("Cache-Control", "no-store")
        .header("Access-Control-Allow-Origin", "*");
    if let Some(r) = served.range {
        answer = answer.header("Content-Range", r);
    }
    answer.body(served.body).unwrap_or_default()
}

/// A large look at one file: a picture, or the beginning of a text.
#[tauri::command(async)]
pub fn preview_file(file_id: i64) -> CmdResult<core::preview::FilePreview> {
    require_unlocked()?;
    core::error::catch_panic("making a preview", || core::preview_file(file_id))?
}

#[tauri::command(async)]
pub fn open_file(file_id: i64) -> CmdResult<()> {
    require_unlocked()?;
    core::open_file_externally(file_id)
}

#[tauri::command(async)]
pub fn reveal_file(file_id: i64) -> CmdResult<()> {
    require_unlocked()?;
    core::reveal_file_in_explorer(file_id)
}

// ==================== Games ====================

#[tauri::command(async)]
pub fn list_games() -> CmdResult<Vec<Game>> {
    require_unlocked()?;
    games::list_games()
}

#[tauri::command(async)]
pub fn add_games(new: Vec<NewGame>) -> CmdResult<Vec<Game>> {
    require_unlocked()?;
    games::add_games(&new)
}

#[tauri::command(async)]
pub fn update_game(id: i64, change: GameChange) -> CmdResult<Game> {
    require_unlocked()?;
    games::update_game(id, &change)
}

#[tauri::command(async)]
pub fn remove_game(id: i64) -> CmdResult<()> {
    require_unlocked()?;
    games::remove_game(id)
}

#[tauri::command(async)]
pub fn play_game(id: i64) -> CmdResult<Game> {
    require_unlocked()?;
    games::play_game(id)
}

#[tauri::command(async)]
pub fn show_game(id: i64) -> CmdResult<()> {
    require_unlocked()?;
    core::query::reveal_path(&games::game_path(id)?)
}

#[tauri::command(async)]
pub fn game_picture(id: i64) -> CmdResult<Option<GamePicture>> {
    require_unlocked()?;
    core::error::catch_panic("drawing a picture", || games::game_picture(id))
}

#[tauri::command(async)]
pub fn set_game_picture(id: i64, path: Option<String>) -> CmdResult<()> {
    require_unlocked()?;
    core::error::catch_panic("reading the picture", || games::set_game_picture(id, path.as_deref().map(Path::new)))?
}

#[tauri::command(async)]
pub fn find_games() -> CmdResult<Vec<Found>> {
    require_unlocked()?;
    core::error::catch_panic("looking for games", games::find_games)?
}

// ==================== Tags ====================

#[tauri::command(async)]
pub fn list_tags() -> Vec<Tag> {
    core::list_all_tags()
}

#[tauri::command(async)]
pub fn create_tag(name: String, category: Option<String>, color: Option<String>) -> CmdResult<Tag> {
    require_unlocked()?;
    core::create_new_tag(name, category, color)
}

#[tauri::command(async)]
pub fn update_tag(
    id: i64,
    name: String,
    category: Option<String>,
    color: Option<String>,
) -> CmdResult<Tag> {
    require_unlocked()?;
    core::update_existing_tag(id, name, category, color)
}

#[tauri::command(async)]
pub fn delete_tag(id: i64) {
    core::delete_existing_tag(id);
}

#[tauri::command(async)]
pub fn tag_files(file_ids: Vec<i64>, tag_id: i64) -> CmdResult<()> {
    require_unlocked()?;
    core::tag_file_ids(&file_ids, tag_id)
}

#[tauri::command(async)]
pub fn untag_files(file_ids: Vec<i64>, tag_id: i64) {
    core::untag_file_ids(&file_ids, tag_id);
}

// ==================== File operations ====================

#[tauri::command(async)]
pub fn plan_organize(
    file_ids: Vec<i64>,
    mode: String,
    dest: String,
    options: Option<OrganizeOptions>,
) -> CmdResult<Vec<PlanItem>> {
    require_unlocked()?;
    core::plan_organization_with_options(&file_ids, &mode, &dest, &options.unwrap_or_default())
}

#[tauri::command(async)]
pub fn apply_organize(plan: Vec<PlanItem>) -> Report {
    let r = core::apply_organization(&plan);
    core::store::flush();
    r
}

#[tauri::command(async)]
pub fn trash_files(file_ids: Vec<i64>) -> Report {
    let r = core::trash_selected_files(&file_ids);
    core::store::flush();
    r
}

#[tauri::command(async)]
pub fn move_files(file_ids: Vec<i64>, destination: String) -> Report {
    let r = core::move_files_to(&file_ids, &destination);
    core::store::flush();
    r
}

#[tauri::command(async)]
pub fn rename_file(file_id: i64, new_name: String) -> CmdResult<FileRow> {
    require_unlocked()?;
    let r = core::rename_file(file_id, &new_name);
    core::store::flush();
    r
}

#[tauri::command(async)]
pub fn batch_rename_files(items: Vec<RenameItem>) -> BatchRenameResult {
    let r = core::batch_rename_files(&items);
    core::store::flush();
    r
}

#[tauri::command(async)]
pub fn undo_batch(batch: String) -> CmdResult<Report> {
    if core::tidy::is_running() {
        return Err("Tidying up is moving files right now. Undo when it is done.".into());
    }
    core::tidy::recover_interrupted();
    let r = core::undo_operation_batch(&batch);
    core::store::flush();
    Ok(r)
}

#[tauri::command(async)]
pub fn list_batches(limit: u32) -> Vec<BatchInfo> {
    core::tidy::recover_interrupted();
    core::list_operation_batches(limit)
}

// ==================== Archive ====================

#[tauri::command(async)]
pub fn create_archive(file_ids: Vec<i64>, out: String, password: Option<String>) -> CmdResult<String> {
    require_unlocked()?;
    core::create_new_archive(&file_ids, &out, password.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn extract_archive(path: String, dest: String, password: Option<String>) -> CmdResult<String> {
    core::extract_existing_archive(&path, &dest, password.as_deref()).map_err(|e| e.to_string())
}

// ==================== Integrity & compare ====================

#[tauri::command(async)]
pub fn verify_root(root_id: i64) -> CmdResult<VerifyReport> {
    require_unlocked()?;
    core::verify_root_files(root_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
/// `verify_contents`: also compare files whose size and modified time match
/// (slower: reads them). Omitted by older frontends = fast mode.
pub fn compare_folders(path_a: String, path_b: String, verify_contents: Option<bool>) -> CmdResult<CompareResult> {
    core::compare_directories_with(path_a.trim(), path_b.trim(), verify_contents.unwrap_or(false))
}

// ==================== Settings ====================

#[tauri::command(async)]
pub fn get_config() -> Config {
    core::get_app_config()
}

#[tauri::command(async)]
pub fn set_config(c: Config) -> CmdResult<()> {
    core::set_app_config(c)
}

#[tauri::command(async)]
pub fn get_storage_info() -> StorageInfo {
    core::get_storage_info()
}

#[tauri::command(async)]
pub fn open_app_directory() -> CmdResult<String> {
    let dir = core::determine_data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    core::open_path_with_system(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn open_directory(path: String) -> CmdResult<String> {
    let p = Path::new(path.trim());
    if !p.is_dir() {
        return Err(format!("Folder not found: {}", path));
    }
    core::open_path_with_system(p)?;
    Ok(path)
}

/// Get ready to unplug the drive the catalog lives on: write everything into
/// the catalog file and close it, so nothing keeps the drive busy.
#[tauri::command(async)]
pub fn prepare_unplug() -> CmdResult<()> {
    core::vault::lock_all();
    core::store::close_for_unplug().map_err(|e| e.to_string())
}

/// Open the catalog again after `prepare_unplug`.
#[tauri::command(async)]
pub fn reopen_catalog() {
    core::store::reopen_catalog();
}

/// Older frontends: same as `prepare_unplug`.
#[tauri::command(async)]
pub fn eject() -> CmdResult<()> {
    prepare_unplug()
}

// ==================== Secure folders ====================

use core::vault::{self, AddReport, CipherSuite, KdfParams, VaultCheck, VaultEntry, VaultInfo};
use std::path::PathBuf;
use zeroize::Zeroizing;

fn opt_path(p: &Option<String>) -> Option<PathBuf> {
    p.as_ref().filter(|s| !s.trim().is_empty()).map(PathBuf::from)
}

#[tauri::command(async)]
pub fn pick_files(app: AppHandle, title: Option<String>) -> Vec<String> {
    app.dialog()
        .file()
        .set_title(title.as_deref().unwrap_or("Choose files"))
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}

#[tauri::command(async)]
pub fn pick_file(app: AppHandle, title: Option<String>) -> Option<String> {
    app.dialog()
        .file()
        .set_title(title.as_deref().unwrap_or("Choose a file"))
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().to_string())
}

/// Ask where to save a new key file and write 64 random bytes there.
#[tauri::command(async)]
pub fn create_keyfile(app: AppHandle) -> CmdResult<Option<String>> {
    let Some(path) = app
        .dialog()
        .file()
        .set_title("Save the new key file (keep a copy somewhere safe)")
        .set_file_name("arkiv.key")
        .blocking_save_file()
        .and_then(|p| p.into_path().ok())
    else {
        return Ok(None);
    };
    vault::generate_keyfile(&path).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command(async)]
pub fn list_vaults() -> Vec<VaultInfo> {
    vault::known_vaults()
}

#[tauri::command(async)]
pub fn vault_info(path: String) -> CmdResult<VaultInfo> {
    vault::vault_info(Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn create_vault(
    path: String,
    label: String,
    password: String,
    keyfile: Option<String>,
    suite: String,
    strength: String,
) -> CmdResult<VaultInfo> {
    let password = Zeroizing::new(password);
    let suite = CipherSuite::parse(&suite).map_err(|e| e.to_string())?;
    let params = KdfParams::parse(&strength).map_err(|e| e.to_string())?;
    vault::create_vault(Path::new(&path), &label, &password, opt_path(&keyfile).as_deref(), suite, params)
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn unlock_vault(
    path: String,
    password: String,
    keyfile: Option<String>,
    totp_code: Option<String>,
) -> CmdResult<VaultInfo> {
    let password = Zeroizing::new(password);
    let totp_code = totp_code.map(Zeroizing::new);
    vault::unlock_vault_with_totp(
        Path::new(&path),
        &password,
        opt_path(&keyfile).as_deref(),
        totp_code.as_deref().map(String::as_str),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn begin_vault_totp(path: String) -> CmdResult<core::totp::TotpSetup> {
    vault::begin_vault_totp(Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn enable_vault_totp(
    path: String,
    password: String,
    keyfile: Option<String>,
    secret: String,
    code: String,
) -> CmdResult<core::totp::TotpRecoveryResult> {
    let password = Zeroizing::new(password);
    let secret = Zeroizing::new(secret);
    let code = Zeroizing::new(code);
    vault::enable_vault_totp(
        Path::new(&path),
        &password,
        opt_path(&keyfile).as_deref(),
        &secret,
        &code,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn disable_vault_totp(
    path: String,
    password: String,
    keyfile: Option<String>,
    code: String,
) -> CmdResult<()> {
    let password = Zeroizing::new(password);
    let code = Zeroizing::new(code);
    vault::disable_vault_totp(
        Path::new(&path),
        &password,
        opt_path(&keyfile).as_deref(),
        &code,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn regenerate_vault_recovery_codes(
    path: String,
    code: String,
) -> CmdResult<core::totp::TotpRecoveryResult> {
    let code = Zeroizing::new(code);
    vault::regenerate_vault_recovery_codes(Path::new(&path), &code).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn list_vault_totp_accounts(path: String) -> CmdResult<Vec<core::totp::VaultTotpAccount>> {
    vault::list_vault_totp_accounts(Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn add_vault_totp_account(
    path: String,
    issuer: String,
    account: String,
    secret: String,
    digits: Option<u32>,
    period: Option<u64>,
) -> CmdResult<core::totp::VaultTotpAccount> {
    let secret = Zeroizing::new(secret);
    vault::add_vault_totp_account(
        Path::new(&path),
        &issuer,
        &account,
        &secret,
        digits.unwrap_or(core::totp::DEFAULT_DIGITS),
        period.unwrap_or(core::totp::DEFAULT_PERIOD),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn import_vault_totp_uri(path: String, uri: String) -> CmdResult<core::totp::VaultTotpAccount> {
    let uri = Zeroizing::new(uri);
    vault::import_vault_totp_uri(Path::new(&path), &uri).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn delete_vault_totp_account(path: String, id: String) -> CmdResult<bool> {
    vault::delete_vault_totp_account(Path::new(&path), &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn lock_vault(path: String) -> CmdResult<()> {
    vault::lock_vault(Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn lock_all_vaults() {
    vault::lock_all();
}

#[tauri::command(async)]
pub fn forget_vault(path: String) {
    vault::forget_vault(Path::new(&path));
}

#[tauri::command(async)]
pub fn rename_vault(path: String, label: String) -> CmdResult<VaultInfo> {
    vault::rename_vault(Path::new(&path), &label).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn change_vault_password(
    path: String,
    password: String,
    keyfile: Option<String>,
    new_password: String,
    new_keyfile: Option<String>,
    strength: Option<String>,
) -> CmdResult<()> {
    let password = Zeroizing::new(password);
    let new_password = Zeroizing::new(new_password);
    let params = match strength.as_deref() {
        Some(s) if !s.is_empty() => Some(KdfParams::parse(s).map_err(|e| e.to_string())?),
        _ => None,
    };
    vault::change_vault_password(
        Path::new(&path),
        &password,
        opt_path(&keyfile).as_deref(),
        &new_password,
        opt_path(&new_keyfile).as_deref(),
        params,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn list_vault(path: String) -> CmdResult<Vec<VaultEntry>> {
    vault::list_vault(Path::new(&path)).map_err(|e| e.to_string())
}

/// Emits `vault-progress` `{ done, total, name }` while it works.
#[tauri::command(async)]
pub fn add_to_vault(
    app: AppHandle,
    path: String,
    sources: Vec<String>,
    folder: String,
    remove_originals: bool,
) -> CmdResult<AddReport> {
    let sources: Vec<PathBuf> = sources.into_iter().map(PathBuf::from).collect();
    vault::add_to_vault(Path::new(&path), &sources, &folder, remove_originals, &mut |done, total, name| {
        let _ = app.emit("vault-progress", serde_json::json!({ "done": done, "total": total, "name": name }));
    })
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn export_from_vault(path: String, ids: Vec<String>, dest: String, keep_folders: bool) -> CmdResult<Vec<String>> {
    vault::export_from_vault(Path::new(&path), &ids, Path::new(&dest), keep_folders).map_err(|e| e.to_string())
}

/// Up to `max_bytes` of a file's content, base64-encoded, for previews.
#[tauri::command(async)]
pub fn preview_vault_entry(path: String, id: String, max_bytes: u64) -> CmdResult<String> {
    use base64::Engine;
    let (_, bytes) = vault::read_vault_entry(Path::new(&path), &id, max_bytes.min(32 * 1024 * 1024))
        .map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&*bytes))
}

#[tauri::command(async)]
pub fn delete_from_vault(path: String, ids: Vec<String>) -> CmdResult<usize> {
    vault::delete_from_vault(Path::new(&path), &ids).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn rename_in_vault(path: String, id: String, name: String) -> CmdResult<VaultEntry> {
    vault::rename_in_vault(Path::new(&path), &id, &name).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn move_in_vault(path: String, ids: Vec<String>, folder: String) -> CmdResult<Vec<VaultEntry>> {
    vault::move_in_vault(Path::new(&path), &ids, &folder).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn check_vault(path: String) -> CmdResult<VaultCheck> {
    vault::check_vault(Path::new(&path)).map_err(|e| e.to_string())
}

// ==================== Safe delete ====================

use core::shred::{self, ShredMethod, ShredPreview, ShredReport, TrashSummary};

fn shred_progress(app: &AppHandle) -> impl FnMut(u64, u64, &str) + '_ {
    let mut last = std::time::Instant::now() - std::time::Duration::from_secs(1);
    move |done, total, name| {
        // At most ~10 events a second.
        if done == total || last.elapsed().as_millis() >= 100 {
            last = std::time::Instant::now();
            let _ = app.emit("shred-progress", serde_json::json!({ "done": done, "total": total, "name": name }));
        }
    }
}

#[tauri::command(async)]
pub fn preview_shred(paths: Vec<String>) -> ShredPreview {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    shred::preview_shred(&paths)
}

/// Shred files or folders picked from disk. Emits `shred-progress`.
#[tauri::command(async)]
pub fn shred_paths(app: AppHandle, paths: Vec<String>, method: String) -> CmdResult<ShredReport> {
    let method = ShredMethod::parse(&method).map_err(|e| e.to_string())?;
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let mut p = shred_progress(&app);
    Ok(shred::shred_and_forget(&paths, method, &mut p))
}

/// Shred cataloged files. Emits `shred-progress`.
#[tauri::command(async)]
pub fn shred_files(app: AppHandle, file_ids: Vec<i64>, method: String) -> CmdResult<ShredReport> {
    require_unlocked()?;
    let method = ShredMethod::parse(&method).map_err(|e| e.to_string())?;
    let mut p = shred_progress(&app);
    Ok(shred::shred_catalog_files(&file_ids, method, &mut p))
}

#[tauri::command(async)]
pub fn trash_summary() -> TrashSummary {
    shred::trash_summary()
}

#[tauri::command(async)]
pub fn empty_trash(app: AppHandle, method: String) -> CmdResult<ShredReport> {
    let method = ShredMethod::parse(&method).map_err(|e| e.to_string())?;
    let mut p = shred_progress(&app);
    Ok(shred::empty_trash(method, &mut p))
}

// ==================== Move Arkiv / empty a drive ====================

use core::relocate::{self, ArkivLocation, Manifest, WipeReport};
use core::transfer::{self, CheckReport, TransferOptions, TransferPlan, TransferReport};

fn relocate_progress(app: &AppHandle) -> impl FnMut(&str, u64, u64, &str) + '_ {
    let mut last = std::time::Instant::now() - std::time::Duration::from_secs(1);
    move |stage, done, total, name| {
        if done == total || last.elapsed().as_millis() >= 100 {
            last = std::time::Instant::now();
            let _ = app.emit(
                "relocate-progress",
                serde_json::json!({ "stage": stage, "done": done, "total": total, "name": name }),
            );
        }
    }
}

#[tauri::command(async)]
pub fn arkiv_location() -> ArkivLocation {
    relocate::arkiv_location()
}

/// Copy the running Arkiv (program + catalog) into `dest` as a portable copy.
#[tauri::command(async)]
pub fn copy_arkiv(app: AppHandle, dest: String) -> CmdResult<Manifest> {
    let mut p = relocate_progress(&app);
    relocate::copy_arkiv_to(Path::new(&dest), &mut |d, t, n| p("arkiv", d, t, n)).map_err(|e| e.to_string())
}

/// Start the copy in `home` and quit this one. With `remove_this`, the new
/// copy removes this copy (program and catalog) once it has started.
#[tauri::command]
pub fn switch_to_arkiv_copy(app: AppHandle, home: String, remove_this: bool) -> CmdResult<()> {
    let here = core::get_app_home_dir();
    relocate::launch_copy(Path::new(&home), if remove_this { Some(here.as_path()) } else { None })
        .map_err(|e| e.to_string())?;
    core::vault::lock_all();
    let _ = core::store::close_for_unplug();
    app.exit(0);
    Ok(())
}

/// Why the drive at `mount` can't be wiped now (None when it can).
#[tauri::command(async)]
pub fn wipe_check(mount: String) -> Option<String> {
    relocate::wipe_refusal(Path::new(&mount))
}

#[tauri::command(async)]
pub fn wipe_drive(app: AppHandle, mount: String, method: String, free_space: bool) -> CmdResult<WipeReport> {
    let method = ShredMethod::parse(&method).map_err(|e| e.to_string())?;
    let mut p = relocate_progress(&app);
    relocate::wipe_drive(Path::new(&mount), method, free_space, &mut p).map_err(|e| e.to_string())
}

// ==================== Transfer (copy lots of files between drives) ====================

fn transfer_progress(app: &AppHandle) -> impl FnMut(&transfer::TransferProgress) + '_ {
    move |p| {
        let _ = app.emit("transfer-progress", p);
    }
}

/// What a transfer would copy, skip and check, and whether it fits.
#[tauri::command(async)]
pub fn plan_transfer(options: TransferOptions) -> CmdResult<TransferPlan> {
    transfer::plan_transfer(&options).map_err(|e| e.to_string())
}

/// Copy (or resume copying) the sources into the destination, checking each
/// copy. Progress arrives as `transfer-progress` events.
#[tauri::command(async)]
pub fn run_transfer(app: AppHandle, options: TransferOptions) -> CmdResult<TransferReport> {
    transfer::run_transfer(&options, &mut transfer_progress(&app)).map_err(|e| e.to_string())
}

/// Re-read every copy in `dest` and compare it to what was copied.
#[tauri::command(async)]
pub fn check_transfer(app: AppHandle, dest: String) -> CmdResult<CheckReport> {
    transfer::check_transfer(Path::new(&dest), 0, &mut transfer_progress(&app)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn cancel_transfer() {
    transfer::cancel();
}

/// Drives plugged in now, and the home folder.
#[tauri::command(async)]
pub fn transfer_places() -> transfer::TransferPlaces {
    transfer::transfer_places()
}

#[tauri::command]
pub fn transfer_running() -> bool {
    transfer::is_running()
}

// ==================== Tidy up (sort a drive into group folders) ====================

use core::tidy::{TidyPlace, TidyPlan, TidyRecovery, TidyReport, TidyRequest};

/// Catalog folders that can be tidied, with their file counts.
#[tauri::command(async)]
pub fn tidy_places() -> CmdResult<Vec<TidyPlace>> {
    require_unlocked()?;
    Ok(core::tidy::tidy_places())
}

/// Where every file would go. Moves nothing.
#[tauri::command(async)]
pub fn plan_tidy(request: TidyRequest) -> CmdResult<TidyPlan> {
    require_unlocked()?;
    core::tidy::recover_interrupted();
    core::tidy::plan_tidy(&request)
}

/// Moves the files of the last preview. Progress arrives as `tidy-progress`.
#[tauri::command(async)]
pub fn run_tidy(app: AppHandle, plan_id: String) -> CmdResult<TidyReport> {
    require_unlocked()?;
    if core::scan::scan_running() {
        return Err("A scan is running. Tidy up when it is done.".into());
    }
    let r = core::tidy::run_tidy(&plan_id, &mut |p| {
        let _ = app.emit("tidy-progress", p);
    });
    core::store::flush();
    r
}

#[tauri::command(async)]
pub fn cancel_tidy() {
    core::tidy::cancel();
}

#[tauri::command(async)]
pub fn tidy_running() -> bool {
    core::tidy::is_running()
}

/// Repairs the catalog after a tidy that was cut off (crash, power cut).
#[tauri::command(async)]
pub fn tidy_recover() -> Option<TidyRecovery> {
    core::tidy::recover_interrupted()
}
