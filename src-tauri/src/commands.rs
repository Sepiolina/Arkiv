//! Thin Tauri command layer over `arkiv-core`.
//!
//! Anything that touches the disk heavily runs with `#[tauri::command(async)]`
//! so it executes on a worker thread instead of freezing the window.
//! Errors are returned as `Err(String)` so the frontend can show them.

use std::path::Path;

use arkiv_core as core;
use arkiv_core::{
    BatchInfo, BatchRenameResult, CompareResult, Config, DriveInfo, DupPage, FilePage, FileRow,
    Filters, PlanItem, Progress, RenameItem, Report, Root, StorageInfo, Tag, VerifyReport,
};
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;

type CmdResult<T> = Result<T, String>;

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
    core::register_drive(&mount_path, label, total_bytes, available_bytes)
}

#[tauri::command(async)]
pub fn unmount_drive(id: i64) {
    core::unregister_drive(id);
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
    core::add_new_root(&path)
}

#[tauri::command(async)]
pub fn list_roots() -> Vec<Root> {
    core::get_configured_roots()
}

#[tauri::command(async)]
pub fn remove_root(id: i64) {
    core::delete_root(id)
}

// ==================== Scan ====================

fn spawn_scan(app: AppHandle, root_id: i64, subpath: Option<String>) -> CmdResult<String> {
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
    spawn_scan(app, root_id, None)
}

#[tauri::command(async)]
pub fn selective_scan(app: AppHandle, root_id: i64, subpath: Option<String>) -> CmdResult<String> {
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
    core::open_file_externally(file_id)
}

#[tauri::command(async)]
pub fn reveal_file(file_id: i64) -> CmdResult<()> {
    core::reveal_file_in_explorer(file_id)
}

// ==================== Tags ====================

#[tauri::command(async)]
pub fn list_tags() -> Vec<Tag> {
    core::list_all_tags()
}

#[tauri::command(async)]
pub fn create_tag(name: String, category: Option<String>, color: Option<String>) -> CmdResult<Tag> {
    core::create_new_tag(name, category, color)
}

#[tauri::command(async)]
pub fn update_tag(
    id: i64,
    name: String,
    category: Option<String>,
    color: Option<String>,
) -> CmdResult<Tag> {
    core::update_existing_tag(id, name, category, color)
}

#[tauri::command(async)]
pub fn delete_tag(id: i64) {
    core::delete_existing_tag(id);
}

#[tauri::command(async)]
pub fn tag_files(file_ids: Vec<i64>, tag_id: i64) -> CmdResult<()> {
    core::tag_file_ids(&file_ids, tag_id)
}

#[tauri::command(async)]
pub fn untag_files(file_ids: Vec<i64>, tag_id: i64) {
    core::untag_file_ids(&file_ids, tag_id);
}

// ==================== File operations ====================

#[tauri::command(async)]
pub fn plan_organize(file_ids: Vec<i64>, mode: String, dest: String) -> CmdResult<Vec<PlanItem>> {
    core::plan_organization(&file_ids, &mode, &dest)
}

#[tauri::command(async)]
pub fn apply_organize(plan: Vec<PlanItem>) -> Report {
    core::apply_organization(&plan)
}

#[tauri::command(async)]
pub fn trash_files(file_ids: Vec<i64>) -> Report {
    core::trash_selected_files(&file_ids)
}

#[tauri::command(async)]
pub fn move_files(file_ids: Vec<i64>, destination: String) -> Report {
    core::move_files_to(&file_ids, &destination)
}

#[tauri::command(async)]
pub fn rename_file(file_id: i64, new_name: String) -> CmdResult<FileRow> {
    core::rename_file(file_id, &new_name)
}

#[tauri::command(async)]
pub fn batch_rename_files(items: Vec<RenameItem>) -> BatchRenameResult {
    core::batch_rename_files(&items)
}

#[tauri::command(async)]
pub fn undo_batch(batch: String) -> Report {
    core::undo_operation_batch(&batch)
}

#[tauri::command(async)]
pub fn list_batches(limit: u32) -> Vec<BatchInfo> {
    core::list_operation_batches(limit)
}

// ==================== Archive ====================

#[tauri::command(async)]
pub fn create_archive(file_ids: Vec<i64>, out: String, password: Option<String>) -> CmdResult<String> {
    core::create_new_archive(&file_ids, &out, password.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn extract_archive(path: String, dest: String, password: Option<String>) -> CmdResult<String> {
    core::extract_existing_archive(&path, &dest, password.as_deref()).map_err(|e| e.to_string())
}

// ==================== Integrity & compare ====================

#[tauri::command(async)]
pub fn verify_root(root_id: i64) -> CmdResult<VerifyReport> {
    core::verify_root_files(root_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn compare_folders(path_a: String, path_b: String) -> CmdResult<CompareResult> {
    core::compare_directories(path_a.trim(), path_b.trim())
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

/// Make sure the catalog is flushed before a drive is removed.
#[tauri::command(async)]
pub fn eject() {
    core::store::with_store_mut(|_| {});
}
