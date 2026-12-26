pub mod archive;
pub mod compare;
pub mod config;
pub mod error;
pub mod find;
pub mod gallery;
pub mod games;
pub mod organize;
pub mod query;
pub mod relocate;
pub mod transfer;
pub mod rules;
pub mod scan;
pub mod shred;
pub mod persist;
pub mod preview;
pub mod store;
pub mod system_files;
pub mod table;
pub mod tags;
pub mod thumbs;
pub mod tidy;
pub mod totp;
pub mod vault;
pub mod verify;
pub mod volume;
pub mod walk;

pub use archive::{
    create_archive_from_dir, create_archive_from_files, create_new_archive, extract_archive,
    extract_existing_archive,
};
pub use compare::{compare_directories, compare_directories_with, CompareItem, CompareResult, CompareSummary, DiffStatus};
pub use config::{
    default_app_data_dir, determine_data_dir, get_app_config, get_app_home_dir,
    get_exempted_scan_paths, get_storage_info, is_path_exempted, set_app_config, Config,
    StorageInfo,
};
pub use error::ArkivError;
pub use organize::{
    apply_organization, batch_rename_files, folder_name_for, list_operation_batches, move_files_to,
    plan_organization, plan_organization_with_options, rename_file, trash_selected_files, undo_operation_batch, BatchInfo,
    BatchMoveRecord, BatchRenameResult, OpLogEntry, OrganizeMode, OrganizeOptions, PlanItem, PlanStatus,
    RenameItem, Report,
};
pub use query::{
    add_scanned_files_to_catalog, browse_files, calculate_stats, determine_kind, find_duplicates,
    find_duplicates_with_progress, get_catalog_files, open_file_externally, open_path_with_system,
    preview_file, quick_find, resolve_thumb_url, reveal_file_in_explorer, search_files, search_folders, DupGroup, DupPage, DupProgress,
    FilePage, FileRow, Filters, FolderHit, Kind, KindStat, QuickFind, Stats,
};
pub use scan::{
    cancel_scan_job, finish_scan_job, scan_root_into_catalog, start_scan_job,
    FileRecord, Progress, ScanIndex, SCAN_INDEX_VERSION, ScanOptions, ScanStats, ScanSummary, Scanner,
};
pub use tags::{
    create_new_tag, delete_existing_tag, list_all_tags, tag_file_ids, untag_file_ids,
    update_existing_tag, Tag,
};
pub use rules::{compile_rules, OrganizeRule, RuleChain};
pub use table::{FileTable, OpLog, OpLogChanges, RowMut};
pub use thumbs::{
    generate_thumbnail, is_supported_image, ThumbnailConfig, ThumbnailError, ThumbnailResult,
};
pub use verify::{compute_file_blake3, verify_root_files, VerifyReport};
pub use volume::{
    add_new_root, delete_root, detect_system_drives, get_configured_roots, list_detected_drives,
    register_drive, scan_and_refresh_drives, unregister_drive, DriveInfo, Root,
};
