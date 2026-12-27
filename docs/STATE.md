# Arkiv — Project State & Roadmap

**Current Version:** `v1.1.0`  
**Last Updated:** December 2026  
**Status:** Production Ready / Active Development

---

## 1. Current State of Modules

| Module | Status | Real Implementation Details |
| :--- | :--- | :--- |
| **Browse** (`/pages/Browse.tsx`) | Complete | File listing with search, kind filter, tag filter, missing-file filter, multi-selection, and bulk tagging modal. |
| **Duplicates** (`/pages/Duplicates.tsx`) | Complete | Real grouping of duplicate files based on content hash or size match from catalog records. Supports multi-selection and safe trashing. |
| **Compare** (`/pages/Compare.tsx`) | Complete | Dual folder comparison (Folder A vs Folder B). Supports Native OS directory picker (`showDirectoryPicker`), Catalog roots picker modal, relative path normalization, and set-based status classification (`identical`, `modified`, `only_in_a`, `only_in_b`). Zero mock paths. |
| **Settings** (`/pages/Settings.tsx`) | Complete | Real roots manager, drive mount center with native OS picker, archive packager, organize planner, safe trash batch tracker with undo, and full database JSON export/import. |
| **Tag Manager** (`TagManagerModal.tsx`) | Complete | Categorized tags (e.g., `Artists`, `Work`, `Personal`, `Archive`), custom color picker, bulk tag selection & reassignment, safety guard preventing category deletion while child tags exist. |
| **Theme Engine** (`ThemeContext.tsx`) | Complete | Dark mode (default) and Light mode toggle accessible from both Sidebar and Settings, persisted in `localStorage`. |
| **API Bridge** (`src/api.ts`) | Complete | Transparent IPC handler that routes to Tauri in desktop mode or real Web File System Access API + persistent storage in browser environments. All mock arrays removed. |

---

## 2. Recent Key Milestones (v0.2.0)

1. **Folder Selection & Compare Rebuild:**
   - Added direct **"Browse PC"** buttons leveraging the browser's Native File System Access API.
   - Built a comprehensive **"From Catalog" Modal** displaying indexed roots and discovered folders.
   - Replaced all mock diffs with set-based comparison against indexed catalog files.
2. **Elimination of Mock / Simulated Data:**
   - Removed all hardcoded demo folders (`data/organized/by_kind`, `data/organized/by_date`, etc.).
   - Removed dummy hash generators; diff engine uses real file sizes, timestamps, and hashes.
   - Replaced in-memory mock batches with persistent `localStorage` (`arkiv_batches`).
3. **Tag Categorization & Bulk Editing:**
   - Added category management with color coding.
   - Enforced rule: Cannot delete a category until all tags within it are deleted or reassigned.
   - Built bulk selection and movement of tags to handle thousands of tags efficiently.
4. **Theme Toggle System:**
   - Fixed and tested dynamic theme switching (`dark` and `light`) with seamless Tailwind color adaptation.

---

## 2c. Quality pass (2026-12-23)

- **Duplicates UX overhaul**: added toggleable side preview & copy-comparison inspector (`DuplicatesInspector.tsx`), Folders & drives smart cleanup panel (`DuplicatesFoldersPanel.tsx` with subfolder rollups, *Keep here* / *Remove here* / *Focus*, and multi-drive rules), pre-trash review dialog (`DuplicatesReviewModal.tsx` with folder breakdown, offline copy warning, and automatic preservation of unique tags from removed copies onto kept copies), interactive space-by-kind breakdown bar, `Keep cleanest name` and `Keep most tagged` strategies with live selection preview, selection undo (`Ctrl+Z`), triage status filters (`All sets` / `Undecided` / `Selected` / `Ignored`), min-size & location filters, path-diff highlighting, step-by-step scan progress with throughput/ETA, quarantine move & safe-delete actions, and keyboard triage (`J`/`K`, `E`/`N`/`C`/`X`, `H`, `P`, `F`).
- **Skeleton loading & stale-while-revalidate lists**: shared shimmer primitives (`Skeleton.tsx`), `TableSkeleton`/`GridSkeleton`/`ListSkeleton`/`PageSkeleton`, and `TopProgress` bar across `Browse`, `Search`, `Tags`, `Drives`, `History`, `Stats`, `Vault`, and `IntegrityHistoryPanel`. Lists keep previous rows visible while refreshing and prefetch earlier when scrolling.
- **Inline error & retry states**: `ErrorState` (full and compact variants) with Retry and Copy details for initial load failures and pagination load-more failures (no duplicate toasts).
- **Status bar & health monitor**: replaced `LiveJobBar`/`JobBar` with `StatusBar` showing live catalog health (`src/health.ts`, polling every 20s + window focus + catalog changes), throttled scan progress with rate and ETA (`formatEta`), active transfer/tidy status, and a messages history popover (last 50 notifications with Copy all / Clear). `HealthBanner` surfaces catalog open or commit (`saveError`) failures above page content.
- **Error boundaries & lazy chunk retry**: `ErrorBoundary` wraps the entire app and each active page independently; `lazyWithRetry` code-splits secondary pages (`CleanUp`, `Compare`, `Settings`, `Vault`, `Transfer`, `Organize`, `History`) with idle prefetching. Extracted `VaultAutoLock` to `src/vaultAutoLock.tsx`.
- **Toasts**: added `info` tone, deduplication with `×N` badge, per-toast hover timeout restoration, uncaught window `error` listener, and a separate `ToastHistoryContext` (`useToastHistory`).
- **Thumbnail loader**: per-frame notification batching and 30s retry window for transient failures.
- **Rust fault tolerance**: added `panic_message` and `catch_panic` in `arkiv-core::error`, wrapped scan/browse/search/duplicates/stats/thumb Tauri commands, tracked transaction commit failures via `CatalogStatus.save_error`, and installed a rotating `arkiv-errors.log` panic hook emitting `backend-error` events.

---

## 2b. Tag Organizing (latest)

- **Tags page** (`/pages/Tags.tsx`): tag rail grouped by category with live counts, cross-catalog tag views (combine with Ctrl-click, any/all), Untagged list, tag cards overview, inline `Category/Tag` creation.
- **Drag & drop** (`src/dnd.ts`): drop files on a tag to tag them; drop on a Browse folder tile to move them (with confirmation).
- **Sort into folders** (`OrganizeModal.tsx`): rules by Tag, Kind, Month, Extension, Size with live preview. Tag rule supports priority order, category nesting and an optional folder for untagged files. Backend: `OrganizeMode::ByTag`, `OrganizeOptions`, `plan_organization_with_options`.
- **Bulk untag** (`SelectionTagsPopover.tsx`) and an `untagged` search filter.

## 2c. Organizing UX pass

- **Details panel** (`InspectorPanel.tsx`) replaces the file popup on Browse and Tags: click selects, double-click opens, `i` toggles. Shows mixed tags across a selection ("Family 2/4") with one-click "add to the rest". Type-to-tag box (`TagInput.tsx`) applies or creates tags with Enter (`Category/Name` supported).
- **Toasts with Undo** (`src/toast.tsx`) for move, trash, sort and batch rename, using the existing batch undo; pages reload on `arkiv-catalog-changed`.
- **Browse toolbar**: one location bar, one Scan menu (whole drive / one folder), selection bar with Add tags · Move · Sort into folders · More · Trash. Row icons show on hover/selection; Folder column hidden in Browse.
- **File table** columns respond to the table's own width (container queries), so side panels never squeeze names.
- Shortcuts `/` (focus filter) and `t` (theme) now work as listed; Escape closes menus without clearing the selection and closes the file popup on Search.
- Browser preview lists direct children plus folder tiles, like the desktop backend.

## 2d. Refinement pass (November 2026)

- **One content hash: BLAKE3.** The desktop app already used BLAKE3 for verification, duplicates, compare and cross-volume moves; the CLI scanner and its cache still used SHA-256. The scanner now uses BLAKE3 too (`sha2` dependency removed). Old SHA-256 scan caches are detected by a cache `version` field and rebuilt automatically. Measured on the dev machine with SHA-NI: BLAKE3 ≈ 3.1 GB/s vs SHA-256 ≈ 1.1 GB/s single-threaded.
- **Versions aligned** at 0.2.0 (app, Tauri config, both crates, `Cargo.lock`); the CLI reports its crate version. A test keeps them in sync.
- **Tests added:** Vitest + Testing Library on the frontend (`npm test`), more Rust tests (scan migration, compare, CLI), and a CI workflow (`.github/workflows/ci.yml`).
- **Bug fixed:** browser-mode tags could share an id when created in the same millisecond.
- **Storage:** see `docs/storage-proposal.md` (measured numbers + SQLite proposal; nothing changed yet).
- Known trade-off: Compare treats files with equal size *and* equal modified time as identical without hashing (fast, but cannot see content changes that preserve both). *Resolved in §2f: opt-in "Verify contents".*

## 2e. SQLite catalog with encryption at rest (November 2026)

- **Storage moved from one JSON file to SQLite** (`arkiv_catalog.db`, `crates/arkiv-core/src/persist.rs`). Tables: `files`, `tags`, `file_tags`, `drives`, `roots`, `batches`, `op_log`, `meta`. The in-memory `Store` is unchanged and remains the working set for queries (so `query.rs`, `organize.rs`, etc. needed no changes); `persist.rs` loads it and writes **only changed rows** in one transaction per flush, found by comparing 128-bit row fingerprints with what was last persisted.
- **Encryption:** SQLCipher via `rusqlite` (`bundled-sqlcipher-vendored-openssl`). Passphrase-based (no key on disk). `store.rs` adds `catalog_status`, `unlock`, `lock_catalog`, `set_passphrase`. Locked catalog: reads see empty data, writes are discarded, Tauri commands that touch the catalog refuse to run.
- **Migration:** an existing `arkiv_store.json` is imported on first start and kept as `arkiv_store.migrated.json` (shredded when encryption is enabled). Unreadable catalogs are renamed, never overwritten.
- **UI:** `LockScreen` + `CatalogGate` (app only mounts when readable), `CatalogSecurityPanel` in Settings › Security.
- **Measured at 300,000 files (release, 1 vCPU):** file 102 MB → 58 MB; cold start ~480 ms plain / ~630 ms encrypted (JSON: ~400 ms); save after a 1-file change ~90 ms plain / ~120 ms encrypted (JSON rewrote everything: ~320 ms), dominated by fingerprinting all rows rather than disk I/O; encrypting an existing 300k catalog takes ~1.2 s. Run `ARKIV_PERF_ENCRYPT=1 cargo test --release -p arkiv-core --test perf -- --ignored --nocapture`.
- **Still in memory / still linear:** the full catalog is loaded into RAM and queries scan it; change detection is O(rows) per save. *(Change detection fixed in §2f.)* Next steps if catalogs reach millions of files: dirty-row tracking at the mutation sites (removes the O(n) save cost) and SQL-side queries for browse/search/duplicates (removes the RAM and scan cost). See `docs/storage-proposal.md`.
- **Build:** needs a C compiler and Perl (OpenSSL is compiled from source). Not covered by encryption: `arkiv_config.json`, the files themselves. (Thumbnails: see 2u.)

## 2f. Catalog phase 2, step 1: change tracking at the mutation sites (November 2026)

- **`Store.files` is a `FileTable`, `Store.op_log` is an `OpLog`** (`crates/arkiv-core/src/table.rs`). Both read like slices (`Deref<[T]>`) but can only be changed through methods that record which rows changed (`get_mut`, `at_mut`, `push`, `retain`, `update_where`, `update_ids`, `remove_ids`, ...). There is no `DerefMut`, so the compiler rejects any edit that would bypass the bookkeeping.
- **Saves cost O(changed rows).** `persist.rs` writes exactly the recorded rows; the per-save fingerprint pass over every file and undo-log row is gone (fingerprints remain only for the small tables: drives, roots, tags, batches). Changes are captured with a generation number and only cleared after a successful commit (`Delta::settle`), so a failed write, or an edit made while a write is in flight, is never lost.
- **Undo log keyed by a stable sequence number.** Pruning old history deletes those rows instead of rewriting the log from the first changed position.
- **O(1) lookups by id.** `FileTable` keeps an id → position index. This fixed real quadratic paths: `alloc_file_id` scanned every file and the whole undo log on each call, and a scan calls it once per new file; tag/untag, organize, move, trash, verify and archive looked rows up with a linear `find` per selected id.
- **Unchanged rescans write nothing**: the scan merge only touches rows whose metadata differs.
- **Compare › "Verify contents" (desktop, opt-in):** also compares files whose size *and* modified time match (head/tail check, then BLAKE3), so edits that preserve both are found. Fast mode stays the default. Backend: `compare_directories_with(a, b, verify_contents)`; the `compare_folders` command takes an optional `verifyContents`.
- **Browser preview:** drives, roots and newly indexed files no longer get timestamp-based ids (which collided within one scan); `nextId` / `mergeDiscoveredFiles` in `api.ts`, and the merge is O(n) instead of O(n²).
- **Duplicates paging:** reviewed and intentionally left as one page; the view's wasted-space total, text filter and sort orders need the full list (documented on `find_duplicates`).
- **Measured at 300,000 files (release; same synthetic load before → after):**

| Operation | Before | After |
| :--- | ---: | ---: |
| Save after 1 file changed | 99 ms | **0.8 ms** |
| Save when nothing changed | 100 ms | **0.0 ms** |
| Save after tagging 1,000 files | 138 ms | 54 ms |
| Tag 10,000 files | 17 ms | 5 ms |
| Add 20,000 new files (scan merge) | **25,088 ms** | **11 ms** |
| Save 20,000 new files | 480 ms | 280 ms |
| Cold start | 396 ms | 344 ms |

  Encrypted: save after 1 change 1.6 ms, cold start ~580 ms. Browse/search/stats are unchanged (still linear in-memory scans, 17–140 ms). Run: `cargo test --release -p arkiv-core --test perf -- --ignored --nocapture` (the load now includes the bulk-tag and scan-merge steps).

## 2g. Catalog phase 2, step 2: SQL-side catalog, no in-memory file index (November 2026)

- **The file index lives only in SQLite.** `FileTable` (`crates/arkiv-core/src/table.rs`) owns the connection and every method is SQL. Rows come back as owned `FileRow`s; `get_mut` returns a guard that writes the row back on drop, only if it changed. Drives, roots, tags, batches and the undo log (small) stay in memory.
- **Every mutation is a transaction.** `with_store_mut` begins a transaction, runs the closure, writes the small-table changes and commits. A mutation is durable when it returns (no 400 ms window, no background saver; `flush()` is now a no-op kept for compatibility) and atomic as a whole. Any write error rolls everything back and re-reads the small tables, so memory and disk never disagree; a transaction left open by a panic is rolled back on the next access.
- **Queries are SQL**, with exact parity to the in-memory code (a test compares 2,500 rows across every sort key and filter against the old implementation): browse (files via the `(volume_id, parent_path, size)` index, folder tiles via an index-only `GROUP BY parent_path`), search (filters as SQL; text via a Rust `contains_ci` SQL function so Unicode case folding matches `to_lowercase`; sort via `ulower`; a final `id` tie-break makes `OFFSET` paging deterministic), duplicates (`GROUP BY size HAVING count > 1`), stats (index-only `GROUP BY kind`, size index for the largest files), tag counts (`GROUP BY tag_id`), tag/untag/delete-tag (direct `file_tags` statements).
- **Scans** read only the rows under the scanned folder and merge in chunks of 2,000 (one transaction each), so the catalog stays available to the UI during a first scan of a whole drive. Unchanged files are still not written.
- **Schema v2** (automatic, in place): covering index `files_volume_parent(volume_id, parent_path, size)` and `files_stats(missing, kind, size)`.
- **Measured, 320,000 files (release, same load test; step 1 → step 2):**

| | Step 1 | Step 2 |
| :--- | ---: | ---: |
| **Resident memory after opening** (fresh process) | **136 MB** | **38 MB** |
| **Open catalog** (fresh process, plain) | **293 ms** | **4 ms** |
| Open catalog (encrypted, incl. key derivation) | 738 ms | 148 ms |
| Change 1 file, durable on disk | 1.7 ms (+ up to 400 ms delay) | 0.4 ms |
| Tag 1,000 files, durable | 58 ms | 1.7 ms |
| Tag 10,000 files, durable | 207 ms | 20 ms |
| Add 20,000 new files, durable | 341 ms | 132 ms |
| Browse volume root / deep folder | 20 / 43 ms | 22 / 25 ms |
| Search all, sorted by size | 162 ms | 84 ms |
| Stats | 19 ms | 23 ms |
| Text search (substring, page 1) | 26 ms | 87 ms |
| Database file | 60 MB | 68 MB |

  Encrypted: text search ~170 ms (the 68 MB catalog exceeds the 32 MB page cache, so a full scan re-decrypts pages; `cache_size` in `persist.rs` trades memory for speed). Text search is the one read that got slower: it now reads names from disk instead of RAM. If it matters later, an FTS5 trigram index would make it indexed, at the cost of a larger file and SQLite's (slightly different) case folding.
- **Still in memory:** the undo log (bounded by the 500-batch history; snapshot rows of trashed files) and the SQLite page cache (≤ 32 MB).

## 2h. Rule chains for "Sort into folders" (November 2026)

- **New organize mode "Your rules"** (`OrganizeMode::ByRules`). An ordered chain of rules; each file goes to the folder of the **first enabled rule it matches**. Files matching no rule stay put or go to an optional catch-all folder.
- **Conditions** (all optional, combined with AND): name pattern (regular expression, case-insensitive), extensions, kinds, size range, modified-date range, tags (any of).
- **Folder templates**: `/`-separated with `{year}`, `{month}`, `{day}`, `{ext}`, `{kind}`, `{size}`, `{tag}`, `{category}` (e.g. `Photos/{year}/{month}`, `{category}/{tag}`). Every segment is sanitised, so a template can never leave the destination (`..` → `_`).
- **Safety**: patterns use the `regex` crate (linear-time matching, size-limited), so no pattern can hang the app; every rule is checked before planning and errors name the rule (`Rule 2 ("Bills"): invalid name pattern: …`). Plans go through the existing preview → apply → undo pipeline (collisions skipped, one undoable batch).
- **Editor** (`RulesEditor.tsx` in the Sort dialog): rule cards with on/off, reorder, delete, placeholder chips, one-line summaries; live preview as you type. **Saved chains** are stored in the app settings (`Config.ruleChains`, `arkiv_config.json`), so they survive restarts and travel with portable installs.
- **Engines**: Rust `crates/arkiv-core/src/rules.rs` (desktop) and `src/rules.ts` (browser preview), with mirrored test cases so both agree. Known difference: browser preview patterns use JavaScript regex syntax; look-around/back-references are rejected on desktop.

## 2i. Speed and reliability pass (November 2026)

- **Fixed: scan exclusions failed through symlinks.** Exempt paths were stored resolved (`/var/…` → `/private/var/…`) but walked paths were compared as written, so an excluded folder was still scanned whenever the scan root was reached through a symlink or junction (every temp folder on macOS; users' symlinked folders; potentially Arkiv's own data folder). Exemptions are now kept in both spellings and walked paths are checked in both, without extra disk lookups. Regression test added; this was the CI failure on macOS.
- **CI:** every OS reports its own result (`fail-fast: false`); actions moved to their Node 24 versions.
- **First scans write ~30% faster** (300k new files: 2.74 s → 1.91 s; 20k: 129 → 62 ms): new rows take a plain `INSERT` without clearing tags that cannot exist yet.
- **Text search** checks the relative path once (the name is its last segment) instead of name and path separately: plain 87 → 72 ms, repeat searches ~60 ms.
- **Encrypted catalogs** keep up to 96 MB of decrypted pages (plain stays 32 MB, the OS caches that file). Repeat searches while typing: ~185 → 45 ms; search-all sorted by size 196 → 74 ms. Resident memory after a full scan of a 300k-file encrypted catalog: ~68 MB (plain ~38 MB).
- **Not done, on purpose:** multi-threaded hashing. BLAKE3 already hashes ~3 GB/s on one core, faster than most disks, so threads would mainly help NVMe drives while hurting the USB hard disks Arkiv targets (seeking). Worth revisiting with measurements on real hardware.

## 2j. Ease-of-use pass (December 2026)

Found by walking every page with a realistic catalog (and an empty one) in the browser preview.

- **First run**: Browse used to say "Folder is empty… Run a scan" with a *Start Scan* button that, with nothing added yet, only pointed to a "Settings › Roots" tab that does not exist. It now explains what Arkiv does and offers **Add a folder**, which picks the folder, adds it, scans it and shows it (desktop: native picker; preview: browser folder picker). Folders that exist but have nothing cataloged offer *Scan now*.
- **One language**: Settings, the tag manager and Compare mixed Thai and English (120 lines). Everything is English now, with plain wording instead of jargon ("Data folder & portable mode", "Folders skipped when scanning", "Drives & folders", "Sort & trash", "History & undo"). The Settings tab bar no longer hides its last tab.
- **Stats** left PDFs and "Other" files out of the breakdown in the preview (137 of 155 files shown) and always reported "8 types" on desktop. It now shows only kinds that have files, largest first, with readable names; tiny shares read "<0.1%"; dates no longer wrap.
- **Honest wording**: Search no longer promises content search ("Search file and folder names…") and shows how many files matched in the preview too. Preview duplicates (grouped by size, since the browser can't read contents) say "same size (contents not compared)" instead of "identical". The integrity panel explains what a check does instead of "cryptographic checksum audit logs".
- **Smaller things**: no "root" step in the breadcrumb (Home › Photos › Inbox); the always-pulsing "Offline DB" badge became a plain "Saved locally" with an explanation; scan hints name the real Settings tab.

## 2k. Portable use and workflow-based UI (December 2026)

**Portable correctness**
- **Drive identity.** Drives used to be known only by their mount path, so an external drive catalogued as `E:` came back as a new, empty drive at `F:` (and a rescan duplicated everything); Arkiv running from a stick stored paths that broke on the next computer. Each catalogued drive now carries `.arkiv-volume` (a random id) at its root; `reconcile_volumes()` finds it under any mount point and moves the drive's catalog there (drive mount, every file's path, folder paths), dropping the empty placeholder the OS scan created. A different drive at the old letter is not mistaken for it. Schema v3 stores `volume_key`, `subpath` and `last_seen` (upgrade adds only missing columns). Tests: `crates/arkiv-core/tests/portable.rs`.
- **App folder.** Portable data goes beside `Arkiv.app` (not inside the signed bundle) and beside the `.AppImage` file (`$APPIMAGE`, not the read-only mount). macOS App Translocation and read-only app folders produce a plain warning (`StorageInfo.location_warning`, shown on Drives and Settings).
- **Prepare to unplug.** `eject` only called a no-op `flush()`. Now `close_for_unplug()` checkpoints the WAL into the main file, closes the connection and keeps the catalog closed until reopened (Safe-to-unplug screen). Quitting the app does the same.

**UI built around workflows**
- Sidebar groups: **Files** (Library, Search, Tags) · **Tidy up** (Clean up, Compare) · **Manage** (Drives, History) · Settings. Keys 1–8 follow that order. The footer shows *Portable · where* with **Unplug**, or *On this computer*.
- **Drives** (new): each drive with Connected / Not connected · last seen, catalog size, free space, its folders (Scan, Open, remove), *Catalog this drive* for detected drives, the portable card, and file checks (moved from Stats).
- **History** (new): every move/sort/rename/trash in plain words, with Undo (moved from Settings).
- **Clean up**: Duplicates and *What takes space* (former Stats) in one place.
- **Library**: a notice when the open drive isn't connected; the drive picker marks it.
- **Settings** keeps only settings (storage & portable, scan exclusions, encryption, archives, preferences): 3,418 → ~1,660 lines; drive, tag, sort/trash and history sections moved to their pages (tags are managed on the Tags page).

## 2l. Secure folders (December 2026)

- `crates/arkiv-core/src/vault.rs`: encrypted folders. Header `arkiv-vault.json` (plus a backup copy in `data/`) holds the Argon2id settings and the master key, wrapped with the header fields as AAD, so a header can't be edited into weaker settings. Entries are `data/<random>.akv`: prefix, 1 MiB chunks sealed with nonce = (index, last flag), then an encrypted metadata trailer. Rename and move append a new trailer.
- Suites: XChaCha20-Poly1305, or an AES-256-GCM + XChaCha20-Poly1305 cascade. Per-file keys come from BLAKE3 `derive_key(master ‖ salt)`. KDF settings in a header are bounds-checked.
- Keys live in an in-process session map (zeroized). They are dropped by `lock_all` on prepare-unplug and on exit, and by the UI idle auto-lock (default 10 min, `arkiv_vault_autolock_min`).
- Remembered vaults live in `<data>/vaults.json`. Vaults under the app folder are stored as `@app/…`, so they survive drive-letter changes.
- The walker skips any folder with a vault header, plus `*.akv` files.
- UI: `src/pages/Vault.tsx` (sidebar key 7; History moves to 8, Settings to 9). The browser preview has an unencrypted in-memory stand-in.
- Tests: 11 Rust vault tests (round trips at chunk boundaries, wrong key, key file, tamper and truncation, header downgrade, header backup, folders, path traversal), one walk test, and `Vault.test.tsx`. Timing: `cargo test --release --lib vault::timing -- --ignored --nocapture`.

## 2m. Safe delete (December 2026)

- `crates/arkiv-core/src/shred.rs`: shredding has three stages. First, overwrite in place (Quick: 1 random pass; Thorough: 0x00, 0xFF, random), with `sync_all` after each pass. Then truncate. Then rename to a random sibling and remove. Folders are done contents first, then each directory is renamed and removed. Symlinks are never followed.
- `refusal_reason` blocks:
  - drive roots
  - system and top-level personal folders
  - anything containing the app home
  - anything inside or containing the data dir
- The catalog is kept in step. `shred_catalog_files(ids)` drops rows whose files are gone. `shred_and_forget(paths)` drops rows under the shredded paths that no longer exist.
- Trash: `trash_summary` / `empty_trash` cover every volume's `.arkiv_trash` plus `<data>/trash`. The trash folders themselves are kept. Undoing an emptied batch reports nothing to restore.
- Vault "remove originals" now uses `shred_file` (Quick).
- Tauri commands: `preview_shred`, `shred_paths`, `shred_files`, `trash_summary`, `empty_trash`. Progress is sent as `shred-progress` events (throttled to about 10 per second).
- UI:
  - `components/ShredDialog.tsx`: method choice, acknowledgement, limits, progress.
  - Browse: Shift+Del and *More › Delete safely*.
  - `pages/SafeDelete.tsx` as a Clean up tab.
- Tests: 4 unit tests in shred.rs, 3 integration tests in `tests/shred.rs` (catalog files, folder + catalog, empty trash then undo), and `ShredDialog.test.tsx`.

## 2n. Move Arkiv / empty and wipe a drive (December 2026)

- `crates/arkiv-core/src/relocate.rs`:
  - `copy_file_verified`: copy to `.name.arkiv-part`, fsync, re-hash with BLAKE3, rename; keeps mtime.
  - `copy_files_verified`: drive or folder to an empty destination, with a free-space check. Skips OS bookkeeping, `.arkiv_trash` and `.arkiv-volume`.
  - `copy_arkiv_to` / `copy_arkiv_from`:
    - copies the program (exe, `.app` bundle with symlinks, or AppImage) plus the data dir, with the catalog checkpointed and held by `store::with_quiesced_catalog`;
    - writes `portable.txt` and rewrites the copied config (portable, `data`, no custom dir);
    - writes the `arkiv-copy.json` manifest.
  - `launch_copy`: spawns the copy (`open -n` for `.app`). It can pass `--remove-old-copy <home>`; main.rs then calls `remove_old_copy`, which retries for 30 s, removes only the manifest items, and shreds `data`.
  - `wipe_refusal`: blocks the OS root, non-drives (not in `detect_system_drives`), drives holding HOME/USERPROFILE/SystemRoot, and the drive Arkiv runs from.
  - `wipe_drive`: shreds every top-level item except System Volume Information. Optionally runs `fill_free_space` (random data in files of at most 1 GiB, then deleted). Then `shred::forget_missing_under(mount)`.
- Tauri commands: `arkiv_location`, `copy_arkiv`, `switch_to_arkiv_copy` (then exits), `wipe_check`, `wipe_drive` (step 2 now uses Transfer, §2o). Progress: `relocate-progress` events `{stage, done, total, name}`.
- UI: `components/DriveWipeWizard.tsx`. It is a 4-step guide; state lives in localStorage `arkiv_wipe_wizard`, which survives the switch to the copy. Entry points on the Drives page: a flame button on drive cards, a link on the portable card, and a "Continue" banner.
- Tests: 4 relocate unit tests and `DriveWipeWizard.test.tsx`.

## 2o. Transfer: copy lots of files between drives (December 2026)

- `crates/arkiv-core/src/transfer.rs`:
  - `plan_transfer` classifies each file into one of four groups:
    - *new*;
    - *done*: in `.arkiv-transfer.log` with the same size and mtime, and the copy is present with that size;
    - *check*: the same name and size are already there;
    - *conflict*.
  - It also reports the space needed against what is free.
  - `run_transfer`:
    - Runs a few worker threads (default 3; `workers: 1` for HDDs) over everything that isn't done.
    - Copies through `relocate::copy_verified` (`.part`, fsync, re-hash, rename; stops on `cancel()`), then appends a JSON line `{rel, at?, size, mtime, hash}` to the log.
    - *check* files are hashed on both sides; when they differ they are treated as a conflict.
    - Conflicts are skipped or kept alongside as `name (2).ext`. The log maps the source path to `at`, so a re-run doesn't make `(3)` copies.
    - A source that changed during the copy is reported as failed and not logged.
    - Progress is `transfer-progress` events about 4 times a second (`TransferProgress`: bytes and files, speed over the last 15 s, ETA).
    - `KeepAwake`:
      - Windows: `SetThreadExecutionState`.
      - macOS: `caffeinate -i -w pid`.
      - Linux: `systemd-inhibit … cat` on a pipe, so it ends with the guard or the process.
  - `check_transfer` re-hashes every logged copy and reports mismatched, missing and unreadable ones.
  - One transfer or check runs at a time (`RunGuard`).
  - Sources: drives, folders or files. Each goes into `dest/<name>` (a drive root becomes "Drive E"), or with `contentsOnly` (one folder) straight into `dest`. The destination may not be inside a source, nor a source inside the destination. Two sources with the same name are refused.
- `relocate.rs`:
  - `copy_verified` (stoppable, returns the hash) and `hash_file_until` are shared.
  - `skip_on_drive_copy` also skips the transfer log and `*.arkiv-part`.
  - The Tauri commands `plan_drive_copy` and `copy_drive_files` were replaced by `plan_transfer`, `run_transfer`, `check_transfer`, `cancel_transfer` and `transfer_running`.
- UI:
  - `pages/Transfer.tsx` (sidebar Manage › Transfer; keys are now 7 Transfer, 8 Secure folders, 9 History, 0 Settings).
  - `transferStore.ts` keeps the running job outside the page (the sidebar shows %) and remembers the last options in localStorage `arkiv_transfer_last`.
  - Drives has a ⇄ button per connected drive. Wizard step 2 uses the store and engine (resume, Stop, "Continue without them").
  - The browser preview simulates a 1 TB copy.
- Tests: 5 Rust unit tests (copy, resume, check, damage detection, conflicts, keep-both idempotence, refusals, cancel) and `Transfer.test.tsx` (5).

## 2p. Transfer: a use-case pass (December 2026)

- `npm audit` is clean:
  - vite 8.4.2.
  - Tailwind 4.1.11 → 4.1.18 (its `@tailwindcss/oxide` no longer pulls in `tar`).
  - The unused `@tailwindcss/typography` was removed.
- `crates/arkiv-core/tests/transfer_scenario.rs`, the story end to end on real files:
  - a USB SSD with about 2,000 files, Unicode names, a 24 MB video and OS bookkeeping;
  - Stop part-way, a crash (a half-written log line and a stale `.part`), then resume;
  - a file edited on the drive and kept as "(2)", then the check and a corrupted copy;
  - several sources, a file removed after planning, an unplugged drive.
- Fixes:
  - `open_log` ends a half-written last line before appending. Before, the first entry after a crash was glued onto it and lost, so that file was hashed again on the next run.
  - New `transfer_places()` (Tauri `transfer_places`): drives plugged in now, from `detect_system_drives`, without adding them to the catalog. Drives holding the OS or the user's folders are marked `system`. It also returns the home folder.
- UI:
  - Status (running, last result, check result, error) is shown above the form.
  - The destination is a text field (paste a path; full paths only) with "Use my home folder".
  - "Plugged in now" lists the drives.
  - The same-name choice appears only when the plan finds such files. The hard-disk option is under "More options".
  - When the plan has nothing left, "Check all copies" is the main action.
  - A clean check links to Drives to wipe.
  - Tests: `Transfer.test.tsx` (7) and `DriveWipeWizard.transfer.test.tsx` (wizard step 2 on the Transfer engine: success, then retry or leave behind).

## 2q. Organize a drive (December 2026)

A simple way to sort a whole drive into group folders, for people who never want to see a rule.

- Engine: `crates/arkiv-core/src/tidy.rs`.
  - `plan_tidy(TidyRequest)` moves nothing.
    - It looks at every catalog file in the chosen root (or a folder inside it) and returns a summary: groups with count, bytes and samples, what stays and why (`StayReason`), " (2)" renames, and examples.
    - The full move list stays in memory under a plan id. `run_tidy(plan_id)` executes it once.
  - Ways to sort (`TidyHow`):
    - `Type`: Pictures, Videos, Music, Documents, Archives, Code, Programs, Other.
    - `Date`: `YYYY/MM Month`, or years only.
    - `Tag`: first tag in priority order.
    - `Groups`: the user's `TidyGroup`s; any of kinds, extensions, tags or name words; first group wins. Saved as `Config.tidy_groups`.
    - Tag and Groups take an optional "Everything else" folder.
  - Destination: `<place>/Sorted` (renamable). Files already inside it stay, so a second run does nothing.
  - Keep folders (default): `Sorted/<group>/<relative folder>/<name>`. A top folder that repeats the group (`Videos`, `Photos` → Pictures) is dropped. Clashes get `name (n).ext`, checked against the disk and the plan, and again just before each move.
  - Stays as is:
    - Hidden, system and unfinished files (`.crdownload`, `~$` lock files, `.arkiv-part`, the transfer log).
    - Arkiv's exempt folders.
    - Missing or offline files.
    - Program and project folders: marker files (`package.json`, `Cargo.toml`, `.sln`, …), an `.exe` with two or more `.dll`s, `.git`/`.svn`/`.hg`, and packages (`.app`, `.photoslibrary`, …). Each folder is decided once and cached.
  - Run:
    - Chunks of 256. For each chunk, check the catalog row and the disk, then commit the intents (op-log entries, `mkdir` entries for new folders, batch count), move, then commit the result (relocate rows, drop what did not move).
    - A file gone since the preview is skipped and marked missing.
    - Afterwards, folders the moves emptied are removed (deepest first; never the place or the destination). A batch that moved nothing is dropped.
    - Progress (`tidy-progress`) at most every 100 ms; Stop takes effect after the current file.
  - Crash recovery: `tidy-in-progress.json` next to the catalog names the running batch. `recover_interrupted()` compares each intent with the disk:
    - moved → relocate the row and keep the entry;
    - not moved → drop the entry;
    - both present (a cut-off cross-drive copy) → remove the partial copy and drop the entry.
    - It runs before planning, running, listing history and undoing, and after unlock. It never runs during a tidy.
- `undo_operation_batch` changes, for every batch type:
  - Progress is committed every 500 entries, so an interrupted undo can simply be run again.
  - A file already back at its old path (and gone from the new one) counts as restored.
  - `mkdir` entries remove the folder if it is empty again. They are never counted or listed as files.
  - Restored entries are removed from the op log as they are committed.
- Guards: no tidy during a scan, and no scan or undo during a tidy.
- Tauri: `tidy_places`, `plan_tidy`, `run_tidy` (events `tidy-progress`), `cancel_tidy`, `tidy_running`, `tidy_recover`. `undo_batch` now returns a `Result`.
- UI: `src/pages/Organize.tsx` (sidebar "Organize", key `o`, under Tidy up; the other number keys are unchanged).
  - Three numbered steps with big tiles. The plan refreshes on every change (250 ms debounce).
  - Group cards; "N files stay where they are" with reasons; More options (folder name, keep folders, tidy away empty folders).
  - Running (progress bar, Stop, percentage in the sidebar), then a result with Open folder, Undo and Tidy something else.
  - `src/tidyStore.ts` keeps a run going across pages. The last drive and way of sorting are remembered.
  - Browser preview: the same rules on the demo catalog.
  - History shows "Organized a drive".
- Tests:
  - `tidy.rs` unit tests: names, hidden files, paths, a crash after 300 of 600 moves (recovery keeps 300, drops 212, removes a partial copy, Undo restores everything byte for byte), and Stop part-way.
  - `tests/tidy_scenario.rs` (7): a messy drive by type, then a rescan and Undo (bytes, folders and tags exact); flat mode numbering; date, tag and my groups; a stale preview; one folder only; places; no doubled group folders.
  - `perf.rs` `tidy_a_big_drive` (ignored): 50,000 real files: plan 0.22 s, move 2.4 s, undo 2.7 s.
  - `Organize.test.tsx` (6).

## 2r. Looks right on any PC (December 2026)

- **No emoji on screen.** Group pictures are still saved as an emoji but drawn by `components/GroupPicture.tsx` from the bundled icons, so they don't depend on an emoji font. `display.test.tsx` fails if an emoji gets into the UI again.
- **Older web viewers.** Tailwind's fallback for `bg-x/60` is a fixed dark color; `scripts/postcss-theme-fallback.mjs` makes it follow the theme (viewers without `color-mix()`: Chromium < 111, WebKit < 16.2). Every build targets both `chrome105` and `safari13`. Without cascade layers (Chromium < 99, WebKit < 15.4) `main.tsx` shows plain update advice instead of an unstyled page.
- **Colors.** The dark palette is in `@theme`, so `neutral-750`/`850` classes exist (they silently did nothing before). A test checks every neutral shade used is defined for both themes.
- **System parts.** `color-scheme` follows the theme and drop-downs draw their own background and arrow (WebKitGTK showed light text on a light button). High contrast mode marks what is chosen, switches and progress.
- **Small or zoomed screens.** Minimum window 640×420, opened centered and never larger than the screen (`preventOverflow`). Below 760 px wide the sidebar shows icons only; the menu scrolls when the window is short.
- **App icon.** All sizes come from `public/arkiv.svg` with `npm run icons`; the `.icns` now goes up to 1024 px.
- **Linux + NVIDIA.** `main.rs` sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` when NVIDIA's own driver is loaded, unless it is already set.

## 2s. Easier clean up (December 2026)

- **One button.** The Duplicates tab leads with "You can free X" and **Clean up for me**: pick (`pickExtras`) → review dialog → trash. The new `best` keep rule prefers tagged, cleanly named copies outside landing folders (Downloads, Desktop, Inbox, Temp…), then the oldest. It picks **per drive**, so a backup on another drive is never called an extra, and leaves sets alone that already have a pick. Smart select, Folders, Preview, status/location/size filters and the colour bar moved behind **More options** (remembered).
- **Leave out system and app files** (`systemFilter.ts`, on by default, shared by Duplicates and What takes space). The engine decides (`crates/arkiv-core/src/system_files.rs`): by file type (dll, sys, …; not exe/msi), by place (Windows, Program Files, AppData, `/usr`, `~/Library`, hidden folders, `node_modules`…), and by folder contents, like Organize does (an `.exe` next to 2+ DLLs, or a project file such as `package.json`; never Downloads, Desktop, a home folder or a drive's top folder). `DupGroup.system_ids` marks the copies, `Stats.largest_own` is the top 50 without them. `leaveOutSystemFiles` trims the sets in the UI, so totals, picks and rules can't touch what is hidden; a set with fewer than two own copies disappears. With the filter off they are marked, never picked automatically, and the review dialog warns.
- **Honest about space.** Trashed files still take space on their drive, so after a clean up the page says so and links to the trash (tab renamed *Trash & safe delete*, trash first).
- **What takes space**: one sentence, one bar, type chips and a list with *Move to the trash…* per file (asks first).

### 2t. Smooth screens
- **Pages stay open** (`components/KeepAlive.tsx`): once visited, a page is hidden (`visibility` + `content-visibility`, `inert`), not closed, so scroll, filters and choices survive and switching draws nothing new. Not Secure folders and Settings (`NOT_KEPT` in `App.tsx`): nothing decrypted stays around. Clean up's tabs use the same component.
- **Never stale:** `catalogVersion.ts` counts every backend command that isn't on its "only looks" list. `useCatalogChanged(reload)` runs at once on the page in view; a page in the background reloads once when the user returns, and only if the count moved. New read-only commands should be added to that list. `usePageShown` is for things outside the catalog (drives plugged in).
- **Keys:** a page's window-level key handler must check `usePageActive()`. While a dialog is open, the app's own keys do nothing.
- **Movement** lives in `index.css` ("Movement"): opacity and transform only, 110–180 ms, off with "reduce motion". Dialogs use `Overlay`, which also fades out (a lifeless copy; the real dialog is gone at once). No `backdrop-blur` and no `transition-all`: both stutter on slow graphics.
- **Loading placeholders** appear only after 180 ms (`.late`). Lazy pages are preloaded and then draw without a placeholder (`lazyWithRetry(...).preload`).
- **Theme** changes in one step with a cross-fade where the viewer can (`switchColors`); set before the first draw.
- **Window** starts hidden and shows when the page has loaded (`show_main_window`, or after 4 s regardless).
- **Display:** `text-xs` is 13px, nothing under 11px except the unread badge; typewriter font only for codes, keys and text fields that hold paths; page columns are `max-w-5xl mx-auto p-5` so titles line up.

### 2u. Previews where you decide

- **Engine** (`arkiv-core/src/preview.rs`): `thumb_url` (320 px, kept in `thumbs/`) and `preview` (large look: the file itself up to 6 MB, else 1600 px; text files: first 24 KB). `image` 0.25: EXIF orientation is applied, format is guessed from content, clear parts are put on white; TIFF and ICO added. Other kinds go through the system: `IShellItemImageFactory` on Windows (own STA thread, 8 s limit, thumbnail only), `qlmanage` on macOS, `ffmpegthumbnailer`/`ffmpeg`/`pdftoppm`/`heif-thumbnailer` on Linux. Never an error: no picture means an icon. Cloud-only files (Windows recall attributes) are not read.
- `FileRow.has_thumb` now means "worth asking" (`may_have_thumb`, by name).
- **Kept pictures:** file name is a hash of path, size and time (`<32 hex>_v2_320px.jpg`), written in one step. Found by the catalog's size and time when the drive is away. Removed when the file is trashed, overwritten and removed when it is shredded, and none are kept while the catalog is encrypted (existing ones are removed on the next request). Old `_256px.jpg` files are cleaned up.
- **UI:** `FileThumb` (picture or icon in a box that never changes size; subscribes per file, so one picture arriving redraws one box), `FilePeek` (details: picture or start of the text), `QuickLook` (one per app, opened with `openLook(files, file, note)` from `src/quickLook.ts`; takes all keys while open, also over a dialog). `useSpaceToLook` adds Space to a page. Used in duplicates, the clean-up review, biggest files, trash/move/safe-delete windows, file lists, grid, details and Organize.
- Pass `file` in `Confirm`/`ShredDialog` items to show its picture.

### 2v. Search and Games

- **Rules** live twice and must agree: `arkiv-core/src/find.rs` and `src/find.ts` (same cases in both tests). Words in any order, quotes, `-word`, `*`/`?` patterns, no accents. `rank`: 0 whole name, 1 start, 2 start of a word, 3 inside, 4 name and folder, 5 folder only. `near`: 1 typing mistake in 4-7 letters, 2 from 8, none in numbers.
- **SQL** (`persist.rs`): `text_match`, `match_rank`, `near_match`; the parsed query is kept per statement. Close matches are only tried when nothing matches (page cursors start with `~`). At 320,000 files: 75-95 ms, 430 ms when one letter matches everything, about 0.3 s for a word like nothing at all, 1.1 s when every file is a close match.
- **UI:** `Marked` marks matches. Ctrl+K (`CommandPalette`) uses `quick_find` 130 ms after typing stops; files come after commands so the chosen line doesn't change under Enter.
- **Games** (`arkiv-core/src/games.rs`, `pages/Games.tsx`, `gamesStore.ts`): the list is JSON in the catalog's `meta` table (`games`, pictures in `game_picture_<id>`), so there is no schema change and it is encrypted with the catalog. A game follows its drive (volume id + path) and moves made by Arkiv (file id). Started with `ShellExecuteExW` on Windows (so programs that ask for administrator rights work), in the game's own folder. State is `ready`, `away` (drive not plugged in) or `missing`.
- The order on the page is made when the page opens, so nothing jumps after a click.

### 2w. Gallery

- **Engine:** `gallery.rs`. Extra table `gallery` (file id, size, mtime → taken, width, height, moving), made with `CREATE TABLE IF NOT EXISTS`. The schema version stays, so 1.1.0 still opens the catalog. A row counts only while size and mtime match, so a changed file is read again.
- **`gallery_index`** returns every id in order plus a count per month; the page lays itself out from that alone and asks for rows (`gallery_files`) as they come on screen. 100,000 pictures among 300,000 files: about 0.6 s.
- **`read_gallery`** looks into unread files for 0.9 s per call, newest first, only while the page is open. Cloud-only files are never opened (that would download them).
- **Times are wall clock times**, kept as seconds "as if UTC". Show them with `timeZone: "UTC"` (`takenAt` in `galleryLayout.ts`), never shifted.
- **`arkivmedia://localhost/<file id>`** hands the original file to the web view: by id only, only while the catalog is unlocked, only the types in `media_type` (keep `src/media.ts` in step), in pieces of 2 MB when a `Range` is asked for, `no-store`. The CSP allows it for `img-src`, `media-src` and `connect-src`.
- **Viewer** (`GalleryViewer.tsx`): file itself → video fetched whole (web views that can't stream it) → `preview_file` → small picture. It takes all keys while open, except while a question lies on top (`covered`).
- The bar for chosen files takes the place of the info line, same height: choosing must not move the pictures.
### 2x. Settings that can be read

- Five tabs with plain names: General, Storage & USB, Scanning, Security, Archives (`role=tablist`, arrow keys, the last one is remembered in `arkiv_settings_tab`).
- Every setting is built from `components/SettingsUI.tsx`: `Section`, `Row` (name, one sentence, control on the right), `Switch` (says On or Off next to it; its off track is `neutral-500`, which stays visible on white), `Button`, `PathBox` (the whole path, wrapped, with Open), `Fact`. Text is 13 to 15 px; nothing important is in 11 px or uppercase.
- Gone, because they misled: the JSON "Backup DB" in the app (it only held the browser preview's data; the app now says the catalog is `arkiv_catalog.db` in the data folder and opens it), "Scan on mount" (saved, never used), the free space of the web view's own storage, the ready-made paths like `D:/ArkivData` that were applied at once, and typing a second "app folder" (choosing a data folder does the same; an old one can still be removed).
- Messages are toasts, so nothing pushes the page down.

## 3. Upcoming Roadmap

- [x] **Background Indexing & Live Progress:** Directory crawling and indexing with live progress reporting (scanned counts, total bytes, phases, and active file paths).
- [x] **Export Comparison Reports:** Dual-folder diff results exportable directly to CSV, JSON, and styled printable HTML reports.
- [x] **Extended Multi-Tier Auto-Organize:** Added `BySize` tiered organization alongside `ByKind`, `ByDate`, and `ByExt`, backed by full file path tracking and batch undo restoration.
- [x] **Advanced Rule-based Auto-Organize Chains:** user-configurable regex and metadata rule chains with folder templates and saved chains (§2h).
- [x] **Catalog phase 2, step 1:** dirty-row tracking at the mutation sites, O(1) id lookups (§2f).
- [x] **Catalog phase 2, step 2:** SQL-side queries and no in-memory file index (§2g).
- [x] **Offline TOTP (2FA + Encrypted Authenticator), Security Hardening, Performance & UX (§2r):**
  - Pure-Rust (`crates/arkiv-core/src/totp.rs`) + pure-TypeScript (`src/totp.ts`, `src/qr.ts`) RFC 6238 TOTP & ISO/IEC 18004 offline QR encoder (zero extra dependencies, zero network calls).
  - Offline TOTP 2FA with 8 single-use hashed recovery codes, replay protection (`last_used_step`), and exponential-backoff brute-force rate limiting on both encrypted Catalog (`arkiv_catalog.totp`) and Secure Folders (bound into `VaultHeader::aad()`).
  - Built-in encrypted Offline TOTP Authenticator inside unlocked Secure Folders (`data/.vault-totp.akv`, `VaultAuthenticator.tsx`) with live countdown, 20s auto-clearing clipboard (`src/security.ts`), `otpauth://` import, and offline QR export.
  - Catalog idle auto-lock + lock-on-window-hidden (`CatalogGate.tsx`), CSPRNG Diceware passphrase generator, global Quick-Lock (`Ctrl+Shift+L`), and Command Palette (`Ctrl+K`, `CommandPalette.tsx`).
  - Performance: precomputed per-chunk mount lookup in `scan.rs`, multi-core parallel `list_vault` & `check_vault` via `std::thread::scope` + `sort_by_cached_key`, bounded LRU thumbnail cache (`thumbLoader.ts`), O(1) tag lookup maps in `FileTable`/`FileGrid`, `useDeferredValue` quick filter in `Browse`, and route code-splitting (`React.lazy` in `App.tsx`).
