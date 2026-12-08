//! Thin Tauri command layer over `arkiv-core`.
//!
//! Anything that touches the disk heavily runs with `#[tauri::command(async)]`
//! so it executes on a worker thread instead of freezing the window.
//! Errors are returned as `Err(String)` so the frontend can show them.

use std::path::Path;

use arkiv_core as core;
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
pub fn unlock_catalog(passphrase: String) -> CmdResult<()> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    core::store::unlock(&passphrase).map_err(|e| e.to_string())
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
pub fn select_folder(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("Select a folder or drive for Arkiv")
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
    // Validate before starting so the UI gets an immediate, clear error.
    if core::volume::resolve_scan_target(root_id).is_none() {
        return Err(format!("Root #{} is not configured. Add the folder first.", root_id));
    }
    let (job_id, cancel) = core::start_scan_job(root_id);
    let job = job_id.clone();
    std::thread::spawn(move || {
        let emit = |mut p: Progress| {
            p.job_id = Some(job.clone());
            let _ = app.emit("progress", p);
        };
        let result = core::scan_root_into_catalog(root_id, subpath.as_deref(), &cancel, emit);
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
pub fn browse(volume_id: i64, path: String, sort: String, cursor: Option<String>) -> FilePage {
    core::browse_files(volume_id, &path, &sort, cursor.as_deref())
}

#[tauri::command(async)]
pub fn search(text: String, filters: Option<Filters>, sort: String, cursor: Option<String>) -> FilePage {
    core::search_files(&text, &filters.unwrap_or_default(), &sort, cursor.as_deref())
}

#[tauri::command(async)]
pub fn get_duplicates(cursor: Option<String>) -> DupPage {
    core::find_duplicates(cursor.as_deref())
}

#[tauri::command(async)]
pub fn get_stats() -> core::Stats {
    core::calculate_stats()
}

#[tauri::command(async)]
pub fn get_thumb(file_id: i64) -> Option<String> {
    core::resolve_thumb_url(file_id)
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
pub fn undo_batch(batch: String) -> Report {
    let r = core::undo_operation_batch(&batch);
    core::store::flush();
    r
}

#[tauri::command(async)]
pub fn list_batches(limit: u32) -> Vec<BatchInfo> {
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
