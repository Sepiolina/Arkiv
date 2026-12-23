// Prevents an additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use commands::*;

fn main() {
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
            get_duplicates,
            cancel_duplicates,
            get_stats,
            get_thumb,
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
