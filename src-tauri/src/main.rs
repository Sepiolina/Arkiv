// Prevents an additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use commands::*;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            catalog_status,
            unlock_catalog,
            lock_catalog,
            set_catalog_passphrase,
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
            preview_shred,
            shred_paths,
            shred_files,
            trash_summary,
            empty_trash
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
