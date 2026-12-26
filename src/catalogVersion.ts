/**
 * Counts changes to the catalog, so a page that stayed open in the background
 * knows whether what it shows may be out of date.
 *
 * Commands that only look are listed here, and those for the list of games: it has
 * nothing to do with the files. Anything else counts as a change:
 * a new command that nobody added costs one extra reload, never a stale list.
 */
const ONLY_LOOKS = new Set([
  "catalog_status",
  "list_drives",
  "select_folder",
  "list_roots",
  "cancel_scan",
  "browse",
  "search",
  "search_folders",
  "quick_find",
  "gallery_index",
  "gallery_folders",
  "gallery_files",
  "read_gallery",
  "list_games",
  "add_games",
  "update_game",
  "remove_game",
  "play_game",
  "show_game",
  "game_picture",
  "set_game_picture",
  "find_games",
  "get_duplicates",
  "cancel_duplicates",
  "get_stats",
  "get_thumb",
  "preview_file",
  "open_file",
  "reveal_file",
  "list_tags",
  "plan_organize",
  "list_batches",
  "compare_folders",
  "get_config",
  "set_config",
  "get_storage_info",
  "open_app_directory",
  "open_directory",
  "pick_files",
  "pick_file",
  "create_keyfile",
  "list_vaults",
  "vault_info",
  "list_vault",
  "preview_vault_entry",
  "check_vault",
  "list_vault_totp_accounts",
  "preview_shred",
  "trash_summary",
  "arkiv_location",
  "plan_transfer",
  "check_transfer",
  "cancel_transfer",
  "transfer_running",
  "transfer_places",
  "tidy_places",
  "plan_tidy",
  "cancel_tidy",
  "tidy_running",
  "wipe_check",
]);

let version = 0;

export const catalogVersion = () => version;
export const bumpCatalogVersion = () => {
  version++;
};
/** Call when a backend command ends, also when it failed: part of it may have happened. */
export const noteCommand = (cmd: string) => {
  if (!ONLY_LOOKS.has(cmd)) version++;
};
