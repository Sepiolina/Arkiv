// Prevents an additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{Emitter, Manager};

use commands::*;

static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

const MAX_ERROR_LOG_BYTES: u64 = 512 * 1024;

fn append_error_log(line: &str) {
    let Some(path) = LOG_PATH.get() else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if std::fs::metadata(path).map(|m| m.len() > MAX_ERROR_LOG_BYTES).unwrap_or(false) {
        let rotated = path.with_file_name("arkiv-errors.old.log");
        let _ = std::fs::rename(path, rotated);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
}

fn install_panic_hook() {
    let log_path = arkiv_core::config::determine_data_dir().join("arkiv-errors.log");
    let _ = LOG_PATH.set(log_path);

    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let msg = arkiv_core::error::panic_message(info.payload());
        let loc = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_else(|| "unknown".to_string());
        append_error_log(&format!("[{secs}] {msg} at {loc}"));

        if let Some(app) = APP.get().cloned() {
            let payload = format!("{msg} ({loc})");
            std::thread::spawn(move || {
                let _ = app.emit("backend-error", payload);
            });
        }

        prev(info);
    }));
}

/// WebKitGTK often draws an empty window on NVIDIA's own Linux driver. Turning
/// off its DMABUF renderer fixes that; anyone who set the variable keeps theirs.
#[cfg(target_os = "linux")]
fn avoid_blank_window_on_nvidia() {
    const KEY: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
    if std::env::var_os(KEY).is_none() && std::path::Path::new("/proc/driver/nvidia/version").exists() {
        std::env::set_var(KEY, "1");
    }
}

/// Show the main window, once. Later calls do nothing, so a window the user
/// minimized meanwhile stays that way.
fn show_main_window(app: &tauri::AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static SHOWN: AtomicBool = AtomicBool::new(false);
    if SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn main() {
    // Before anything starts a thread or a window.
    #[cfg(target_os = "linux")]
    avoid_blank_window_on_nvidia();
    install_panic_hook();

    // Started by another copy of Arkiv that asked to be removed once it quit
    // (moving Arkiv back onto a drive).
    let args: Vec<String> = std::env::args().collect();
    if let Some(i) = args.iter().position(|a| a == "--remove-old-copy") {
        if let Some(old) = args.get(i + 1).cloned() {
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                if let Err(e) = arkiv_core::relocate::remove_old_copy(std::path::Path::new(&old)) {
                    eprintln!("[arkiv] couldn't remove the old copy at {old}: {e}");
                }
            });
        }
    }

    tauri::Builder::default()
        .setup(|app| {
            let _ = APP.set(app.handle().clone());
            // The window appears once the page is there, not empty or half drawn.
            // If that never happens, show it anyway so there is something to see.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(4));
                show_main_window(&handle);
            });
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                show_main_window(webview.app_handle());
            }
        })
        .register_asynchronous_uri_scheme_protocol("arkivmedia", |_ctx, request, responder| {
            // Reading from a slow drive must not hold up the window.
            std::thread::spawn(move || responder.respond(serve_media(&request)));
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            catalog_status,
            unlock_catalog,
            lock_catalog,
            set_catalog_passphrase,
            begin_catalog_totp,
            enable_catalog_totp,
            disable_catalog_totp,
            regenerate_catalog_recovery_codes,
            list_drives,
            mount_drive,
            unmount_drive,
            scan_system_drives,
            select_folder,
            add_root,
            list_roots,
            remove_root,
            start_scan,
            selective_scan,
            cancel_scan,
            browse,
            search,
            search_folders,
            quick_find,
            gallery_index,
            gallery_folders,
            gallery_files,
            read_gallery,
            list_games,
            add_games,
            update_game,
            remove_game,
            play_game,
            show_game,
            game_picture,
            set_game_picture,
            find_games,
            get_duplicates,
            cancel_duplicates,
            get_stats,
            get_thumb,
            preview_file,
            open_file,
            reveal_file,
            list_tags,
            create_tag,
            update_tag,
            delete_tag,
            tag_files,
            untag_files,
            plan_organize,
            apply_organize,
            trash_files,
            move_files,
            rename_file,
            batch_rename_files,
            undo_batch,
            list_batches,
            create_archive,
            extract_archive,
            verify_root,
            compare_folders,
            get_config,
            set_config,
            get_storage_info,
            open_app_directory,
            open_directory,
            eject,
            prepare_unplug,
            reopen_catalog,
            pick_files,
            pick_file,
            create_keyfile,
            list_vaults,
            vault_info,
            create_vault,
            unlock_vault,
            lock_vault,
            lock_all_vaults,
            forget_vault,
            rename_vault,
            change_vault_password,
            list_vault,
            add_to_vault,
            export_from_vault,
            preview_vault_entry,
            delete_from_vault,
            rename_in_vault,
            move_in_vault,
            check_vault,
            begin_vault_totp,
            enable_vault_totp,
            disable_vault_totp,
            regenerate_vault_recovery_codes,
            list_vault_totp_accounts,
            add_vault_totp_account,
            import_vault_totp_uri,
            delete_vault_totp_account,
            preview_shred,
            shred_paths,
            shred_files,
            trash_summary,
            empty_trash,
            arkiv_location,
            copy_arkiv,
            switch_to_arkiv_copy,
            plan_transfer,
            run_transfer,
            check_transfer,
            cancel_transfer,
            transfer_running,
            transfer_places,
            tidy_places,
            plan_tidy,
            run_tidy,
            cancel_tidy,
            tidy_running,
            tidy_recover,
            wipe_check,
            wipe_drive
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            // Close the catalog cleanly: everything lands in the main file and
            // no side files are left behind (tidy on a USB stick).
            if let tauri::RunEvent::Exit = event {
                arkiv_core::vault::lock_all();
                let _ = arkiv_core::store::close_for_unplug();
            }
        });
}
