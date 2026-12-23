//! Single persistent application state.
//!
//! The catalog is an (optionally encrypted) SQLite database,
//! `<data dir>/arkiv_catalog.db` (see [`crate::persist`]).
//!
//! * The **file index lives only in the database** ([`FileTable`]); queries
//!   run as SQL, so memory use does not grow with the number of files.
//! * The small tables (drives, roots, tags, batches, undo log) are held in
//!   memory in [`Store`] and written in the same transaction as file changes.
//!
//! Every [`with_store_mut`] runs inside one transaction that is committed when
//! the closure returns: a mutation is atomic and durable as a whole, and a
//! crash never loses a mutation that returned. If anything fails, the
//! transaction is rolled back and the in-memory tables are re-read, so memory
//! and disk never disagree.
//!
//! # Locking
//!
//! If the database is encrypted, nothing can be read until [`unlock`] is
//! called with the passphrase. While locked, [`with_store`] sees an empty
//! catalog and changes made through [`with_store_mut`] are discarded, so
//! nothing can be leaked or damaged by a stray call.
//!
//! All state sits behind one lock, `CATALOG`. Closures passed to
//! [`with_store`] / [`with_store_mut`] must not call them again (they would
//! wait on themselves).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::ArkivError;
use crate::organize::BatchInfo;
use crate::persist::{self, Db, Delta, Probe, Small};
use crate::query::FileRow;
use crate::table::{FileTable, OpLog};
use crate::tags::Tag;
use crate::volume::{DriveInfo, Root};
use crate::walk::{is_within, path_key};

pub const STORE_VERSION: u32 = 3;
const STORE_FILE: &str = "arkiv_catalog.db";
const LEGACY_JSON: &str = "arkiv_store.json";
const LEGACY_MIGRATED: &str = "arkiv_store.migrated.json";

/// The open catalog: small tables in memory, files in the database.
#[derive(Debug)]
pub struct Store {
    pub version: u32,
    pub drives: Vec<DriveInfo>,
    pub roots: Vec<Root>,
    pub files: FileTable,
    pub tags: Vec<Tag>,
    pub op_log: OpLog,
    pub batches: Vec<BatchInfo>,
    pub next_file_id: i64,
    pub next_tag_id: i64,
    pub next_drive_id: i64,
    pub next_root_id: i64,
}

/// The pre-SQLite catalog format (`arkiv_store.json`), used only for the
/// one-time import.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LegacyStore {
    pub version: u32,
    pub drives: Vec<DriveInfo>,
    pub roots: Vec<Root>,
    pub files: Vec<FileRow>,
    pub tags: Vec<Tag>,
    pub op_log: OpLog,
    pub batches: Vec<BatchInfo>,
    pub next_file_id: i64,
    pub next_tag_id: i64,
    pub next_drive_id: i64,
    pub next_root_id: i64,
}

fn bump(counter: &mut i64, existing_max: i64) -> i64 {
    if *counter <= existing_max {
        *counter = existing_max + 1;
    }
    if *counter < 1 {
        *counter = 1;
    }
    let id = *counter;
    *counter += 1;
    id
}

impl Store {
    pub(crate) fn from_parts(files: FileTable, small: Small) -> Store {
        let [next_file_id, next_tag_id, next_drive_id, next_root_id] = small.counters;
        Store {
            version: STORE_VERSION,
            drives: small.drives,
            roots: small.roots,
            files,
            tags: small.tags,
            op_log: small.op_log,
            batches: small.batches,
            next_file_id,
            next_tag_id,
            next_drive_id,
            next_root_id,
        }
    }

    /// Everything in the small tables was just read from disk.
    pub(crate) fn absorb_loaded(&mut self) {
        self.files.db_mut().reset_shadow();
        let delta = self.files.db().delta(self);
        self.files.db_mut().absorb(&delta);
        self.op_log.settle(delta.oplog_changes());
    }

    /// An empty catalog that lives only in memory.
    pub fn in_memory() -> Store {
        Db::open_memory()
            .and_then(|db| db.load())
            .expect("an in-memory SQLite database can always be created")
    }

    /// Start a transaction (a leftover one, from a panic, is rolled back first).
    pub fn begin(&mut self) {
        if !self.files.conn().is_autocommit() {
            self.rollback();
        }
        if let Err(e) = self.files.conn().execute_batch("BEGIN") {
            eprintln!("[arkiv] could not start a catalog transaction: {}", e);
        }
    }

    /// Write the small-table changes and commit. On any error everything since
    /// [`Store::begin`] is rolled back and memory is re-read from disk.
    /// Returns the number of small-table rows written.
    pub fn commit(&mut self) -> Result<usize, ArkivError> {
        let res = self.try_commit();
        if res.is_err() {
            self.rollback();
        }
        res
    }

    fn try_commit(&mut self) -> Result<usize, ArkivError> {
        if let Some(e) = self.files.take_error() {
            return Err(e);
        }
        let delta = self.files.db().delta(self);
        self.files.db().write(&delta)?;
        if !self.files.conn().is_autocommit() {
            self.files.conn().execute_batch("COMMIT")?;
        }
        self.files.db_mut().absorb(&delta);
        self.op_log.settle(delta.oplog_changes());
        Ok(delta.row_count())
    }

    /// Undo everything since [`Store::begin`] and re-read the small tables.
    pub fn rollback(&mut self) {
        let _ = self.files.take_error();
        if !self.files.conn().is_autocommit() {
            let _ = self.files.conn().execute_batch("ROLLBACK");
        }
        match self.files.db().read_small() {
            Ok(small) => {
                let [a, b, c, d] = small.counters;
                self.drives = small.drives;
                self.roots = small.roots;
                self.tags = small.tags;
                self.batches = small.batches;
                self.op_log = small.op_log;
                self.next_file_id = a;
                self.next_tag_id = b;
                self.next_drive_id = c;
                self.next_root_id = d;
                self.absorb_loaded();
            }
            Err(e) => eprintln!("[arkiv] could not re-read the catalog after a rollback: {}", e),
        }
    }

    /// `begin` + `commit` (tests, imports).
    pub fn save(&mut self) -> Result<usize, ArkivError> {
        self.begin();
        self.commit()
    }

    /// Small-table changes not yet written (tests).
    pub fn pending(&self) -> Delta {
        self.files.db().delta(self)
    }

    /// O(1): the tables track the highest id they have ever held.
    pub fn alloc_file_id(&mut self) -> i64 {
        let max = self.files.max_id().max(self.op_log.max_snapshot_id());
        bump(&mut self.next_file_id, max)
    }

    pub fn alloc_tag_id(&mut self) -> i64 {
        let max = self.tags.iter().map(|t| t.id).max().unwrap_or(0);
        bump(&mut self.next_tag_id, max)
    }

    pub fn alloc_drive_id(&mut self) -> i64 {
        let max = self.drives.iter().map(|d| d.id).max().unwrap_or(0);
        bump(&mut self.next_drive_id, max)
    }

    pub fn alloc_root_id(&mut self) -> i64 {
        let max = self.roots.iter().map(|r| r.id).max().unwrap_or(0);
        bump(&mut self.next_root_id, max)
    }

    pub fn drive(&self, id: i64) -> Option<&DriveInfo> {
        self.drives.iter().find(|d| d.id == id)
    }

    /// Finds the registered volume containing `abs` (longest mount prefix wins).
    pub fn volume_for_path(&self, abs: &Path) -> Option<&DriveInfo> {
        let key = path_key(abs);
        self.drives
            .iter()
            .filter_map(|d| {
                let mp = d.mount_path.as_ref()?;
                let mk = path_key(Path::new(mp));
                if is_within(&key, &mk) {
                    Some((mk.len(), d))
                } else {
                    None
                }
            })
            .max_by_key(|(len, _)| *len)
            .map(|(_, d)| d)
    }

    /// Path of `abs` relative to the mount of volume `vol` using `/` separators.
    pub fn volume_relative(&self, vol: &DriveInfo, abs: &Path) -> String {
        let mount = vol.mount_path.clone().unwrap_or_default();
        relative_to(Path::new(&mount), abs)
    }
}

/// `abs` relative to `base`, with `/` separators (falls back to the full path).
pub fn relative_to(base: &Path, abs: &Path) -> String {
    if let Ok(rel) = abs.strip_prefix(base) {
        return rel.to_string_lossy().replace('\\', "/");
    }
    // Case-insensitive fallback (Windows drive letters, macOS volumes)
    let a = abs.to_string_lossy().replace('\\', "/");
    let b = base.to_string_lossy().replace('\\', "/");
    let b = b.trim_end_matches('/');
    if a.to_lowercase().starts_with(&b.to_lowercase()) {
        return a[b.len()..].trim_start_matches('/').to_string();
    }
    a.trim_start_matches('/').to_string()
}

pub fn parent_of_rel(rel: &str) -> String {
    match rel.rfind('/') {
        Some(idx) => rel[..idx].to_string(),
        None => "/".to_string(),
    }
}

static CATALOG: Mutex<Option<Store>> = Mutex::new(None);
/// True while the catalog is encrypted and has not been unlocked.
static LOCKED: AtomicBool = AtomicBool::new(false);
/// True after [`close_for_unplug`] until [`reopen_catalog`]: nothing is open.
static CLOSED: AtomicBool = AtomicBool::new(false);
static OPEN_ERROR: Mutex<Option<String>> = Mutex::new(None);
static SAVE_ERROR: Mutex<Option<String>> = Mutex::new(None);
static STORE_PATH_OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Location of the catalog database.
pub fn store_path() -> PathBuf {
    if let Some(p) = lock(&STORE_PATH_OVERRIDE).clone() {
        return p;
    }
    crate::config::determine_data_dir().join(STORE_FILE)
}

/// Point the catalog at a different file (used by tests and the CLI).
pub fn set_store_path_override(path: Option<PathBuf>) {
    let mut g = lock(&CATALOG);
    *g = None;
    *lock(&OPEN_ERROR) = None;
    *lock(&SAVE_ERROR) = None;
    LOCKED.store(false, Ordering::SeqCst);
    CLOSED.store(false, Ordering::SeqCst);
    *lock(&STORE_PATH_OVERRIDE) = path;
}

fn timestamp() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Move an unreadable catalog aside instead of discarding it.
fn back_up_unreadable(path: &Path, why: &str) {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("db").to_string();
    let backup = path.with_extension(format!("corrupt-{}.{}", timestamp(), ext));
    let _ = fs::rename(path, &backup);
    persist::remove_sidecars(path);
    eprintln!("[arkiv] catalog at {} was unreadable ({}); kept as {}", path.display(), why, backup.display());
}

/// Import a legacy `arkiv_store.json` catalog in one transaction. The JSON
/// file is kept as `arkiv_store.migrated.json` until the user enables
/// encryption (which shreds it) or deletes it.
fn import_legacy_json(store: &mut Store, json: &Path) {
    let Ok(bytes) = fs::read(json) else { return };
    match serde_json::from_slice::<LegacyStore>(&bytes) {
        Ok(l) => {
            store.begin();
            for f in l.files {
                store.files.push(f);
            }
            store.drives = l.drives;
            store.roots = l.roots;
            store.tags = l.tags;
            store.op_log = l.op_log;
            store.batches = l.batches;
            store.next_file_id = l.next_file_id;
            store.next_tag_id = l.next_tag_id;
            store.next_drive_id = l.next_drive_id;
            store.next_root_id = l.next_root_id;
            match store.commit() {
                Ok(_) => {
                    let migrated = json.with_file_name(LEGACY_MIGRATED);
                    let _ = fs::remove_file(&migrated);
                    let _ = fs::rename(json, &migrated);
                }
                Err(e) => eprintln!("[arkiv] importing {} failed: {}", json.display(), e),
            }
        }
        Err(e) => {
            let backup = json.with_file_name(format!("arkiv_store.corrupt-{}.json", timestamp()));
            let _ = fs::rename(json, &backup);
            eprintln!("[arkiv] legacy catalog {} could not be parsed ({}); kept as {}", json.display(), e, backup.display());
        }
    }
}

enum Opened {
    Ready(Store),
    NeedsPassphrase,
}

/// Open the catalog without a passphrase: creates it if missing, imports a
/// legacy JSON catalog, or reports that a passphrase is needed.
fn open_without_passphrase(path: &Path) -> Result<Opened, ArkivError> {
    match persist::probe(path) {
        Probe::Encrypted => Ok(Opened::NeedsPassphrase),
        Probe::Plain => match Db::open(path, None).and_then(|d| d.load()) {
            Ok(s) => Ok(Opened::Ready(s)),
            Err(e) => {
                back_up_unreadable(path, &e.to_string());
                fresh(path)
            }
        },
        Probe::Corrupt => {
            back_up_unreadable(path, "not a database");
            fresh(path)
        }
        Probe::Missing => {
            let _ = fs::remove_file(path); // zero-length leftovers
            fresh(path)
        }
    }
}

fn fresh(path: &Path) -> Result<Opened, ArkivError> {
    let mut store = Db::open(path, None)?.load()?;
    let legacy = path.with_file_name(LEGACY_JSON);
    if legacy.exists() && legacy != path {
        import_legacy_json(&mut store, &legacy);
    }
    Ok(Opened::Ready(store))
}

/// Open the catalog if it is not open yet. Afterwards either the slot is
/// filled or `LOCKED` is true.
fn ensure_open(slot: &mut Option<Store>) {
    if slot.is_some() || LOCKED.load(Ordering::SeqCst) || CLOSED.load(Ordering::SeqCst) {
        return;
    }
    let path = store_path();
    match open_without_passphrase(&path) {
        Ok(Opened::Ready(store)) => {
            *slot = Some(store);
            *lock(&OPEN_ERROR) = None;
        }
        Ok(Opened::NeedsPassphrase) => LOCKED.store(true, Ordering::SeqCst),
        Err(e) => {
            // Keep the app usable (in memory only) and say why.
            eprintln!("[arkiv] could not open catalog {}: {}", path.display(), e);
            *lock(&OPEN_ERROR) = Some(e.to_string());
            *slot = Some(Store::in_memory());
        }
    }
}

/// Close the catalog if its location changed (e.g. a new data folder was
/// chosen); it is reopened from the new location on next access. Changes are
/// always committed already, so nothing needs writing first.
pub fn reload_store() {
    let mut g = lock(&CATALOG);
    let path = store_path();
    let moved = g.as_ref().map(|s| s.files.db().path != path).unwrap_or(false);
    if moved || g.is_none() {
        *g = None;
        LOCKED.store(false, Ordering::SeqCst);
    }
}

/// Kept for API compatibility: every mutation is committed when
/// [`with_store_mut`] returns, so there is nothing left to write.
pub fn flush() {}

/// Read the catalog. While it is locked, `f` sees an empty catalog.
pub fn with_store<R>(f: impl FnOnce(&Store) -> R) -> R {
    let mut g = lock(&CATALOG);
    ensure_open(&mut g);
    match g.as_mut() {
        Some(s) => {
            if !s.files.conn().is_autocommit() {
                s.rollback(); // left over from a panicked mutation
            }
            f(s)
        }
        None => f(&Store::in_memory()),
    }
}

/// Change the catalog. `f` runs in one transaction that is committed when it
/// returns (or rolled back, with memory re-read, if a write failed). While the
/// catalog is locked the closure runs on a throw-away empty catalog and
/// nothing is kept.
pub fn with_store_mut<R>(f: impl FnOnce(&mut Store) -> R) -> R {
    let mut g = lock(&CATALOG);
    ensure_open(&mut g);
    match g.as_mut() {
        Some(s) => {
            s.begin();
            let res = f(s);
            match s.commit() {
                Ok(_) => *lock(&SAVE_ERROR) = None,
                Err(e) => {
                    eprintln!("[arkiv] failed to save catalog changes (rolled back): {}", e);
                    *lock(&SAVE_ERROR) = Some(e.to_string());
                }
            }
            res
        }
        None => f(&mut Store::in_memory()),
    }
}

// ---------------------------------------------------------------------------
// Encryption at rest: status, unlock, lock, change passphrase
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogStatus {
    pub path: String,
    pub exists: bool,
    pub encrypted: bool,
    /// Encrypted and not yet unlocked: nothing can be read or changed.
    pub locked: bool,
    /// Unencrypted copies of catalog data still on disk (legacy JSON catalog,
    /// backups). They are shredded when encryption is enabled.
    pub plaintext_leftovers: Vec<String>,
    /// Set when the catalog could not be opened and the app runs in memory only.
    pub error: Option<String>,
    /// Set when the latest transaction commit failed.
    #[serde(default)]
    pub save_error: Option<String>,
    /// Closed for unplugging ([`close_for_unplug`]); reopen to continue.
    #[serde(default)]
    pub closed: bool,
    /// Offline TOTP 2-step verification is active on this encrypted catalog.
    #[serde(default)]
    pub totp_enabled: bool,
    /// Number of unused single-use recovery codes remaining.
    #[serde(default)]
    pub recovery_codes_remaining: usize,
    /// Remaining brute-force cooldown seconds before another unlock attempt is allowed.
    #[serde(default)]
    pub lockout_remaining_secs: u64,
}

/// Get the catalog ready for its drive to be unplugged: everything is written
/// into the main database file (the `-wal` / `-shm` side files disappear) and
/// the file is closed, so no open handle keeps the drive busy. It stays
/// closed (the app shows an empty, read-nothing catalog) until
/// [`reopen_catalog`]. An encrypted catalog asks for its passphrase again.
pub fn close_for_unplug() -> Result<(), ArkivError> {
    let mut g = lock(&CATALOG);
    if let Some(s) = g.as_mut() {
        if !s.files.conn().is_autocommit() {
            s.rollback();
        }
        s.files.conn().execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    }
    *g = None;
    CLOSED.store(true, Ordering::SeqCst);
    Ok(())
}

/// Run `f` while the catalog is fully written to its main file and no other
/// thread can change it (for copying the catalog file).
pub fn with_quiesced_catalog<R>(f: impl FnOnce() -> R) -> R {
    let mut g = lock(&CATALOG);
    ensure_open(&mut g);
    if let Some(s) = g.as_mut() {
        if !s.files.conn().is_autocommit() {
            s.rollback();
        }
        let _ = s.files.conn().execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    f()
}

/// Open the catalog again after [`close_for_unplug`].
pub fn reopen_catalog() {
    let _g = lock(&CATALOG);
    CLOSED.store(false, Ordering::SeqCst);
    LOCKED.store(false, Ordering::SeqCst);
}

pub fn catalog_status() -> CatalogStatus {
    let mut g = lock(&CATALOG);
    ensure_open(&mut g);
    let path = store_path();
    let locked = LOCKED.load(Ordering::SeqCst);
    let encrypted = locked || g.as_ref().map(|s| s.files.db().encrypted()).unwrap_or(false);
    drop(g);
    let dir = path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let totp_enabled = encrypted && crate::totp::has_catalog_totp(&path);
    let recovery_codes_remaining = if totp_enabled {
        crate::totp::catalog_totp_recovery_remaining(&path)
    } else {
        0
    };
    CatalogStatus {
        exists: path.exists(),
        path: path.to_string_lossy().to_string(),
        encrypted,
        locked,
        plaintext_leftovers: persist::plaintext_leftovers(&dir)
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect(),
        error: lock(&OPEN_ERROR).clone(),
        save_error: lock(&SAVE_ERROR).clone(),
        closed: CLOSED.load(Ordering::SeqCst),
        totp_enabled,
        recovery_codes_remaining,
        lockout_remaining_secs: crate::totp::lockout_remaining_secs("catalog"),
    }
}

/// Unlock an encrypted catalog. On a wrong passphrase nothing changes.
pub fn unlock(passphrase: &str) -> Result<(), ArkivError> {
    unlock_with_totp(passphrase, None)
}

/// Unlock an encrypted catalog with passphrase and (when enabled) offline TOTP
/// or recovery code, protected by brute-force rate limiting.
pub fn unlock_with_totp(passphrase: &str, totp_code: Option<&str>) -> Result<(), ArkivError> {
    const SCOPE: &str = "catalog";
    crate::totp::check_rate_limit(SCOPE)?;

    let passphrase = Zeroizing::new(passphrase.to_string());
    let mut g = lock(&CATALOG);
    if g.is_some() {
        return Ok(()); // already open
    }
    let path = store_path();
    if persist::probe(&path) != Probe::Encrypted {
        // Nothing to decrypt: open it the normal way.
        LOCKED.store(false, Ordering::SeqCst);
        ensure_open(&mut g);
        return Ok(());
    }

    let store = match Db::open(&path, Some(passphrase.as_str())).and_then(|d| d.load()) {
        Ok(s) => s,
        Err(e) => {
            let wait = crate::totp::record_unlock_failure(SCOPE);
            if wait > 0 {
                return Err(ArkivError::Other(format!(
                    "{e}. Too many failed attempts — try again in {wait}s."
                )));
            }
            return Err(e);
        }
    };

    if crate::totp::has_catalog_totp(&path) {
        let code = totp_code.map(str::trim).unwrap_or("");
        if code.is_empty() {
            return Err(ArkivError::InvalidOperation(
                "Enter the 6-digit code from your authenticator app (or a recovery code).".into(),
            ));
        }
        let mut state = match crate::totp::load_catalog_totp(&path, passphrase.as_str()) {
            Ok(st) => st,
            Err(e) => {
                crate::totp::record_unlock_failure(SCOPE);
                return Err(e);
            }
        };
        if let Err(e) = state.verify_and_update(code, crate::totp::now_secs()) {
            let wait = crate::totp::record_unlock_failure(SCOPE);
            if wait > 0 {
                return Err(ArkivError::Other(format!(
                    "{e} Too many failed attempts — try again in {wait}s."
                )));
            }
            return Err(e);
        }
        // Persist replay-protection counter / consumed recovery code.
        let _ = crate::totp::save_catalog_totp(&path, passphrase.as_str(), &state);
    }

    crate::totp::record_unlock_success(SCOPE);
    *g = Some(store);
    *lock(&OPEN_ERROR) = None;
    LOCKED.store(false, Ordering::SeqCst);
    Ok(())
}

/// Lock an encrypted catalog again: the connection, and with it the key,
/// is dropped.
pub fn lock_catalog() -> Result<(), ArkivError> {
    let mut g = lock(&CATALOG);
    match g.as_ref() {
        Some(s) if s.files.db().encrypted() => {}
        Some(_) => {
            return Err(ArkivError::InvalidOperation(
                "The catalog is not encrypted. Set a passphrase first.".into(),
            ))
        }
        None => {}
    }
    *g = None;
    LOCKED.store(true, Ordering::SeqCst);
    Ok(())
}

/// Enable, change or remove the catalog passphrase.
///
/// * `new = Some(p)`: encrypt (or re-key) the catalog with `p`.
/// * `new = None`: remove encryption.
/// * `current` is required (and checked) when the catalog is already encrypted.
///
/// The catalog is rewritten into a new file, verified, and swapped in; the old
/// file is overwritten with zeros before it is deleted. When encryption is
/// switched on, leftover plaintext copies (legacy JSON catalog, backups) are
/// shredded as well.
pub fn set_passphrase(current: Option<&str>, new: Option<&str>) -> Result<(), ArkivError> {
    let current = current.map(|c| Zeroizing::new(c.to_string()));
    let new = new.map(|n| Zeroizing::new(n.to_string()));
    if let Some(n) = &new {
        if n.chars().count() < persist::MIN_PASSPHRASE_CHARS {
            return Err(ArkivError::InvalidOperation(format!(
                "Use a passphrase of at least {} characters.",
                persist::MIN_PASSPHRASE_CHARS
            )));
        }
    }
    let mut g = lock(&CATALOG);
    ensure_open(&mut g);
    if LOCKED.load(Ordering::SeqCst) {
        return Err(ArkivError::CatalogLocked);
    }
    let store = g
        .as_mut()
        .ok_or_else(|| ArkivError::Other("The catalog is not backed by a database.".into()))?;
    if store.files.db().path.as_os_str().is_empty() {
        return Err(ArkivError::Other("The catalog is not backed by a database.".into()));
    }
    let db = store.files.db_mut();

    let existing_totp = if db.encrypted() {
        let cur = current
            .as_ref()
            .ok_or_else(|| ArkivError::InvalidOperation("Enter the current passphrase.".into()))?;
        persist::verify_key(&db.path, cur.as_str())?;
        if crate::totp::has_catalog_totp(&db.path) {
            Some(crate::totp::load_catalog_totp(&db.path, cur.as_str())?)
        } else {
            None
        }
    } else if new.is_none() {
        return Ok(()); // already plain
    } else {
        None
    };

    db.convert(new.as_ref().map(|n| n.as_str()))?;

    if let Some(ref new_pass) = new {
        if let Some(totp_state) = existing_totp {
            crate::totp::save_catalog_totp(&db.path, new_pass.as_str(), &totp_state)?;
        }
        if let Some(dir) = db.path.parent() {
            for p in persist::plaintext_leftovers(dir) {
                persist::shred(&p);
            }
        }
    } else {
        crate::totp::remove_catalog_totp(&db.path);
    }
    Ok(())
}

/// Start setting up offline TOTP 2FA for the encrypted catalog.
pub fn begin_catalog_totp() -> Result<crate::totp::TotpSetup, ArkivError> {
    let status = catalog_status();
    if !status.encrypted {
        return Err(ArkivError::InvalidOperation(
            "Enable catalog encryption before turning on 2-step verification.".into(),
        ));
    }
    if status.locked {
        return Err(ArkivError::CatalogLocked);
    }
    Ok(crate::totp::begin_setup("Arkiv", "Catalog"))
}

/// Verify a live 6-digit code and activate offline TOTP 2FA on the catalog.
/// Returns 8 single-use recovery codes (shown once).
pub fn enable_catalog_totp(
    passphrase: &str,
    secret_b32: &str,
    code: &str,
) -> Result<crate::totp::TotpRecoveryResult, ArkivError> {
    let passphrase = Zeroizing::new(passphrase.to_string());
    let mut g = lock(&CATALOG);
    ensure_open(&mut g);
    if LOCKED.load(Ordering::SeqCst) {
        return Err(ArkivError::CatalogLocked);
    }
    let store = g
        .as_ref()
        .ok_or_else(|| ArkivError::Other("The catalog is not backed by a database.".into()))?;
    let db_path = store.files.db().path.clone();
    if !store.files.db().encrypted() || db_path.as_os_str().is_empty() {
        return Err(ArkivError::InvalidOperation(
            "Enable catalog encryption before turning on 2-step verification.".into(),
        ));
    }
    persist::verify_key(&db_path, passphrase.as_str())?;

    let raw_secret = crate::totp::base32_decode(secret_b32)?;
    let step = crate::totp::verify_totp_at(
        &raw_secret,
        code,
        crate::totp::now_secs(),
        crate::totp::DEFAULT_DIGITS,
        crate::totp::DEFAULT_PERIOD,
        crate::totp::DEFAULT_SKEW,
        None,
    )
    .ok_or_else(|| {
        ArkivError::InvalidOperation(
            "That code did not match. Check the 6-digit code in your authenticator app and make sure your device clock is accurate.".into(),
        )
    })?;

    let (mut state, recovery_codes) = crate::totp::TotpSecretState::new_with_recovery(
        secret_b32.trim().to_ascii_uppercase(),
        crate::totp::DEFAULT_DIGITS,
        crate::totp::DEFAULT_PERIOD,
    );
    state.last_used_step = Some(step);
    crate::totp::save_catalog_totp(&db_path, passphrase.as_str(), &state)?;
    Ok(crate::totp::TotpRecoveryResult { recovery_codes })
}

/// Disable offline TOTP 2FA on the catalog (requires current passphrase and a valid code).
pub fn disable_catalog_totp(passphrase: &str, code: &str) -> Result<(), ArkivError> {
    let passphrase = Zeroizing::new(passphrase.to_string());
    let mut g = lock(&CATALOG);
    ensure_open(&mut g);
    if LOCKED.load(Ordering::SeqCst) {
        return Err(ArkivError::CatalogLocked);
    }
    let store = g
        .as_ref()
        .ok_or_else(|| ArkivError::Other("The catalog is not backed by a database.".into()))?;
    let db_path = store.files.db().path.clone();
    if !crate::totp::has_catalog_totp(&db_path) {
        return Ok(());
    }
    persist::verify_key(&db_path, passphrase.as_str())?;
    let mut state = crate::totp::load_catalog_totp(&db_path, passphrase.as_str())?;
    state.verify_and_update(code, crate::totp::now_secs())?;
    crate::totp::remove_catalog_totp(&db_path);
    Ok(())
}

/// Generate a fresh set of 8 single-use recovery codes (invalidating all old ones).
pub fn regenerate_catalog_recovery_codes(
    passphrase: &str,
    code: &str,
) -> Result<crate::totp::TotpRecoveryResult, ArkivError> {
    let passphrase = Zeroizing::new(passphrase.to_string());
    let mut g = lock(&CATALOG);
    ensure_open(&mut g);
    if LOCKED.load(Ordering::SeqCst) {
        return Err(ArkivError::CatalogLocked);
    }
    let store = g
        .as_ref()
        .ok_or_else(|| ArkivError::Other("The catalog is not backed by a database.".into()))?;
    let db_path = store.files.db().path.clone();
    if !crate::totp::has_catalog_totp(&db_path) {
        return Err(ArkivError::InvalidOperation(
            "2-step verification is not enabled on this catalog.".into(),
        ));
    }
    persist::verify_key(&db_path, passphrase.as_str())?;
    let mut state = crate::totp::load_catalog_totp(&db_path, passphrase.as_str())?;
    state.verify_and_update(code, crate::totp::now_secs())?;
    let recovery_codes = state.regenerate_recovery();
    crate::totp::save_catalog_totp(&db_path, passphrase.as_str(), &state)?;
    Ok(crate::totp::TotpRecoveryResult { recovery_codes })
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::sync::{Mutex, MutexGuard};

    /// Tests touching the global store must hold this lock.
    pub static GLOBAL_STORE_TEST_LOCK: Mutex<()> = Mutex::new(());

    pub fn isolated_store(dir: &std::path::Path) -> MutexGuard<'static, ()> {
        let g = GLOBAL_STORE_TEST_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        super::set_store_path_override(Some(dir.join("catalog.db")));
        g
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_never_go_backwards() {
        let mut s = Store::in_memory();
        s.next_file_id = 1;
        s.files.push(FileRow { id: 50, ..Default::default() });
        assert_eq!(s.alloc_file_id(), 51);
        assert_eq!(s.alloc_file_id(), 52);
    }

    #[test]
    fn a_failed_write_rolls_back_files_and_small_tables_together() {
        let mut s = Store::in_memory();
        s.files.push(FileRow { id: 1, name: "kept".into(), ..Default::default() });
        s.save().unwrap();

        s.begin();
        s.files.push(FileRow { id: 2, name: "new".into(), ..Default::default() });
        s.tags.push(Tag { id: 9, name: "t".into(), category: None, color: None, count: None });
        // Simulate a write error somewhere in the mutation.
        s.files.execute("INSERT INTO no_such_table VALUES (1)", &[]);
        assert!(s.commit().is_err());

        assert!(s.files.get(1).is_some());
        assert!(s.files.get(2).is_none(), "file write rolled back");
        assert!(s.tags.is_empty(), "in-memory tables re-read after rollback");
        assert!(s.pending().is_empty());
    }

    #[test]
    fn sqlite_supports_ordered_group_concat() {
        // FILE_COLS relies on `group_concat(... ORDER BY ...)` (SQLite 3.44+).
        let mut s = Store::in_memory();
        s.files.push(FileRow { id: 1, tag_ids: vec![9, 2, 5], ..Default::default() });
        assert_eq!(s.files.get(1).unwrap().tag_ids, vec![9, 2, 5]);
    }
}
