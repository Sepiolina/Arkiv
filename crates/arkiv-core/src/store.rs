//! Single persistent application state.
//!
//! Drives, roots, the file index, tags and the undo log live in an encrypted
//! SQLite database (`<data dir>/arkiv_catalog.db`, see [`crate::persist`]).
//! The whole catalog is also held in memory as a [`Store`], which is what
//! queries run against. Every mutation goes through [`with_store_mut`]; a
//! background saver then writes **only the changed rows** in one transaction
//! (so a crash can lose at most the last few hundred milliseconds, never
//! corrupt the file), and [`flush`] persists immediately.
//!
//! # Locking
//!
//! If the database is encrypted, nothing can be read until [`unlock`] is
//! called with the passphrase. While locked, [`with_store`] sees an empty
//! catalog and changes made through [`with_store_mut`] are discarded, so
//! nothing can be leaked or damaged by a stray call.
//!
//! Lock order (outermost first): `WRITE_LOCK` → `OPEN_LOCK` → `DB` → `STORE`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, Once};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::ArkivError;
use crate::organize::BatchInfo;
use crate::persist::{self, Db, Probe};
use crate::table::{FileTable, OpLog};
use crate::tags::Tag;
use crate::volume::{DriveInfo, Root};
use crate::walk::{is_within, path_key};

pub const STORE_VERSION: u32 = 2;
const STORE_FILE: &str = "arkiv_catalog.db";
const LEGACY_JSON: &str = "arkiv_store.json";
const LEGACY_MIGRATED: &str = "arkiv_store.migrated.json";

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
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

    pub fn file_index(&self, id: i64) -> Option<usize> {
        self.files.index_of(id)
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

static STORE: Mutex<Option<Store>> = Mutex::new(None);
static DB: Mutex<Option<Db>> = Mutex::new(None);
/// Set when the in-memory catalog has changes not yet written to disk.
static DIRTY: AtomicBool = AtomicBool::new(false);
/// True while the catalog is encrypted and has not been unlocked.
static LOCKED: AtomicBool = AtomicBool::new(false);
/// Serialises writers (background saver vs. explicit flush).
static WRITE_LOCK: Mutex<()> = Mutex::new(());
/// Serialises opening / unlocking / converting the database.
static OPEN_LOCK: Mutex<()> = Mutex::new(());
static OPEN_ERROR: Mutex<Option<String>> = Mutex::new(None);
static SAVER: Once = Once::new();
const SAVE_DELAY: Duration = Duration::from_millis(400);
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
    flush();
    close_everything();
    *lock(&STORE_PATH_OVERRIDE) = path;
}

fn close_everything() {
    let _w = lock(&WRITE_LOCK);
    let _o = lock(&OPEN_LOCK);
    *lock(&DB) = None;
    *lock(&STORE) = None;
    *lock(&OPEN_ERROR) = None;
    LOCKED.store(false, Ordering::SeqCst);
    DIRTY.store(false, Ordering::SeqCst);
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

/// Import a legacy `arkiv_store.json` catalog. The JSON file is kept as
/// `arkiv_store.migrated.json` until the user enables encryption (which
/// shreds it) or deletes it.
fn import_legacy_json(db: &mut Db, json: &Path) -> Option<Store> {
    let bytes = fs::read(json).ok()?;
    match serde_json::from_slice::<Store>(&bytes) {
        Ok(mut s) => {
            s.version = STORE_VERSION;
            if db.write_all(&mut s).is_err() {
                return None;
            }
            let migrated = json.with_file_name(LEGACY_MIGRATED);
            let _ = fs::remove_file(&migrated);
            let _ = fs::rename(json, &migrated);
            Some(s)
        }
        Err(e) => {
            let ts = timestamp();
            let backup = json.with_file_name(format!("arkiv_store.corrupt-{}.json", ts));
            let _ = fs::rename(json, &backup);
            eprintln!("[arkiv] legacy catalog {} could not be parsed ({}); kept as {}", json.display(), e, backup.display());
            None
        }
    }
}

enum Opened {
    Ready(Db, Store),
    NeedsPassphrase,
}

/// Open the catalog without a passphrase: creates it if missing, imports a
/// legacy JSON catalog, or reports that a passphrase is needed.
fn open_without_passphrase(path: &Path) -> Result<Opened, ArkivError> {
    match persist::probe(path) {
        Probe::Encrypted => Ok(Opened::NeedsPassphrase),
        Probe::Plain => match Db::open(path, None).and_then(|mut d| d.load().map(|s| (d, s))) {
            Ok((d, s)) => Ok(Opened::Ready(d, s)),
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
    let mut db = Db::open(path, None)?;
    let legacy = path.with_file_name(LEGACY_JSON);
    if legacy.exists() && legacy != path {
        import_legacy_json(&mut db, &legacy);
    }
    // Always read back from the database so memory and the persisted
    // fingerprints agree exactly.
    let mut store = db.load()?;
    store.version = STORE_VERSION;
    Ok(Opened::Ready(db, store))
}

fn install(db: Db, store: Store) {
    *lock(&DB) = Some(db);
    *lock(&STORE) = Some(store);
    *lock(&OPEN_ERROR) = None;
    LOCKED.store(false, Ordering::SeqCst);
    DIRTY.store(false, Ordering::SeqCst);
}

/// Load the catalog if it is not loaded yet. Afterwards either `STORE` is set
/// or `LOCKED` is true.
fn ensure_open() {
    let _o = lock(&OPEN_LOCK);
    if lock(&STORE).is_some() || LOCKED.load(Ordering::SeqCst) {
        return;
    }
    let path = store_path();

    // Reload from a connection that is still open (same file, e.g. after a
    // settings change) instead of making an unlocked user type the passphrase again.
    {
        let mut dg = lock(&DB);
        if let Some(db) = dg.as_mut() {
            if db.path == path {
                if let Ok(s) = db.load() {
                    *lock(&STORE) = Some(s);
                    return;
                }
            }
            *dg = None;
        }
    }

    match open_without_passphrase(&path) {
        Ok(Opened::Ready(db, store)) => install(db, store),
        Ok(Opened::NeedsPassphrase) => {
            LOCKED.store(true, Ordering::SeqCst);
        }
        Err(e) => {
            // Keep the app usable (in memory only) and say why.
            eprintln!("[arkiv] could not open catalog {}: {}", path.display(), e);
            *lock(&OPEN_ERROR) = Some(e.to_string());
            *lock(&STORE) = Some(Store { version: STORE_VERSION, ..Default::default() });
        }
    }
}

/// Persist pending changes, then drop the in-memory copy; it is re-read from
/// the database on next access. If the catalog location changed the old
/// database is closed too.
pub fn reload_store() {
    flush();
    let _w = lock(&WRITE_LOCK);
    let _o = lock(&OPEN_LOCK);
    let path = store_path();
    let mut dg = lock(&DB);
    if dg.as_ref().map(|d| d.path != path).unwrap_or(false) {
        *dg = None;
        LOCKED.store(false, Ordering::SeqCst);
    }
    drop(dg);
    *lock(&STORE) = None;
}

/// Write pending changes to disk now. Finding the changed rows happens under
/// the store lock (in memory); the database write happens outside it, so the
/// UI never waits on I/O.
pub fn flush() {
    let _w = lock(&WRITE_LOCK);
    if !DIRTY.swap(false, Ordering::SeqCst) {
        return;
    }
    let mut dg = lock(&DB);
    let Some(db) = dg.as_mut() else {
        eprintln!("[arkiv] catalog is not backed by a database; changes are in memory only");
        return;
    };
    let delta = {
        let sg = lock(&STORE);
        match sg.as_ref() {
            Some(s) => db.delta(s),
            None => return,
        }
    };
    match db.apply(&delta) {
        // Forget only what was written; edits made meanwhile stay pending.
        // (`WRITE_LOCK` is held, so the store cannot have been swapped out.)
        Ok(()) => {
            if let Some(s) = lock(&STORE).as_mut() {
                delta.settle(s);
            }
        }
        Err(e) => {
            eprintln!("[arkiv] failed to save catalog: {}", e);
            DIRTY.store(true, Ordering::SeqCst);
        }
    }
}

fn ensure_saver() {
    SAVER.call_once(|| {
        let _ = std::thread::Builder::new()
            .name("arkiv-catalog-saver".into())
            .spawn(|| loop {
                std::thread::sleep(SAVE_DELAY);
                if DIRTY.load(Ordering::SeqCst) {
                    flush();
                }
            });
    });
}

pub fn with_store<R>(f: impl FnOnce(&Store) -> R) -> R {
    let mut f = Some(f);
    loop {
        {
            let g = lock(&STORE);
            if let Some(s) = g.as_ref() {
                return (f.take().expect("closure used once"))(s);
            }
        }
        ensure_open();
        if LOCKED.load(Ordering::SeqCst) {
            return (f.take().expect("closure used once"))(&Store::default());
        }
    }
}

/// Mutate the store. Changes are written to disk shortly afterwards by a
/// background saver (several quick edits are coalesced into one transaction);
/// call [`flush`] to persist immediately. While the catalog is locked the
/// closure runs on a throw-away empty store and nothing is kept.
pub fn with_store_mut<R>(f: impl FnOnce(&mut Store) -> R) -> R {
    let mut f = Some(f);
    loop {
        {
            let mut g = lock(&STORE);
            if let Some(s) = g.as_mut() {
                let res = (f.take().expect("closure used once"))(s);
                drop(g);
                DIRTY.store(true, Ordering::SeqCst);
                ensure_saver();
                return res;
            }
        }
        ensure_open();
        if LOCKED.load(Ordering::SeqCst) {
            return (f.take().expect("closure used once"))(&mut Store::default());
        }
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
}

pub fn catalog_status() -> CatalogStatus {
    ensure_open();
    let path = store_path();
    let locked = LOCKED.load(Ordering::SeqCst);
    let encrypted = locked || lock(&DB).as_ref().map(|d| d.encrypted()).unwrap_or(false);
    let dir = path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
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
    }
}

/// Unlock an encrypted catalog. On a wrong passphrase nothing changes.
pub fn unlock(passphrase: &str) -> Result<(), ArkivError> {
    let passphrase = Zeroizing::new(passphrase.to_string());
    let _o = lock(&OPEN_LOCK);
    if lock(&STORE).is_some() {
        return Ok(()); // already open
    }
    let path = store_path();
    if persist::probe(&path) != Probe::Encrypted {
        // Nothing to decrypt: open it the normal way.
        drop(_o);
        LOCKED.store(false, Ordering::SeqCst);
        ensure_open();
        return Ok(());
    }
    let mut db = Db::open(&path, Some(passphrase.as_str()))?;
    let store = db.load()?;
    install(db, store);
    Ok(())
}

/// Lock an encrypted catalog again: pending changes are written, then the
/// in-memory copy and the passphrase are dropped.
pub fn lock_catalog() -> Result<(), ArkivError> {
    flush();
    let _w = lock(&WRITE_LOCK);
    let _o = lock(&OPEN_LOCK);
    let mut dg = lock(&DB);
    match dg.as_ref() {
        Some(d) if d.encrypted() => {}
        Some(_) => {
            return Err(ArkivError::InvalidOperation(
                "The catalog is not encrypted. Set a passphrase first.".into(),
            ))
        }
        None => {}
    }
    *dg = None;
    drop(dg);
    *lock(&STORE) = None;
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
    ensure_open();
    if LOCKED.load(Ordering::SeqCst) {
        return Err(ArkivError::CatalogLocked);
    }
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
    flush();
    let _w = lock(&WRITE_LOCK);
    let _o = lock(&OPEN_LOCK);
    let mut dg = lock(&DB);
    let db = dg
        .as_mut()
        .ok_or_else(|| ArkivError::Other("The catalog is not backed by a database.".into()))?;

    if db.encrypted() {
        let cur = current
            .as_ref()
            .ok_or_else(|| ArkivError::InvalidOperation("Enter the current passphrase.".into()))?;
        persist::verify_key(&db.path, cur.as_str())?;
    } else if new.is_none() {
        return Ok(()); // already plain
    }

    db.convert(new.as_ref().map(|n| n.as_str()))?;

    if new.is_some() {
        if let Some(dir) = db.path.parent() {
            for p in persist::plaintext_leftovers(dir) {
                persist::shred(&p);
            }
        }
    }
    Ok(())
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
        let mut s = Store::default();
        s.next_file_id = 1;
        let mut row = crate::query::FileRow::default();
        row.id = 50;
        s.files.push(row);
        assert_eq!(s.alloc_file_id(), 51);
        assert_eq!(s.alloc_file_id(), 52);
    }
}
