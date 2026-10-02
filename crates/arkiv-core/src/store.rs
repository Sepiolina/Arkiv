//! Single persistent application state.
//!
//! Drives, roots, the file index, tags and the undo log all live in one
//! JSON document (`<data dir>/arkiv_store.json`). Every mutation goes through
//! [`with_store_mut`], which writes the file atomically (temp file + rename),
//! so the catalog survives restarts and crashes.

use std::fs;
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::organize::{BatchInfo, OpLogEntry};
use crate::query::FileRow;
use crate::tags::Tag;
use crate::volume::{DriveInfo, Root};
use crate::walk::{is_within, path_key};

pub const STORE_VERSION: u32 = 1;
const STORE_FILE: &str = "arkiv_store.json";

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Store {
    pub version: u32,
    pub drives: Vec<DriveInfo>,
    pub roots: Vec<Root>,
    pub files: Vec<FileRow>,
    pub tags: Vec<Tag>,
    pub op_log: Vec<OpLogEntry>,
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
    pub fn alloc_file_id(&mut self) -> i64 {
        let max = self.files.iter().map(|f| f.id).max().unwrap_or(0);
        let max_log = self
            .op_log
            .iter()
            .filter_map(|e| e.snapshot.as_ref().map(|s| s.id))
            .max()
            .unwrap_or(0);
        bump(&mut self.next_file_id, max.max(max_log))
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
        self.files.iter().position(|f| f.id == id)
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
static STORE_PATH_OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn store_path() -> PathBuf {
    if let Some(p) = STORE_PATH_OVERRIDE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    {
        return p;
    }
    crate::config::determine_data_dir().join(STORE_FILE)
}

/// Point the store at a different file (used by tests and the CLI).
pub fn set_store_path_override(path: Option<PathBuf>) {
    *STORE_PATH_OVERRIDE.lock().unwrap_or_else(|e| e.into_inner()) = path;
    reload_store();
}

fn load(path: &Path) -> Store {
    match fs::read(path) {
        Ok(bytes) => match serde_json::from_slice::<Store>(&bytes) {
            Ok(mut s) => {
                s.version = STORE_VERSION;
                s
            }
            Err(e) => {
                // Never silently discard user data: keep the unreadable file aside.
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let backup = path.with_extension(format!("corrupt-{}.json", ts));
                let _ = fs::rename(path, &backup);
                eprintln!(
                    "[arkiv] catalog at {} could not be parsed ({}); backed up to {}",
                    path.display(),
                    e,
                    backup.display()
                );
                Store { version: STORE_VERSION, ..Default::default() }
            }
        },
        Err(_) => Store { version: STORE_VERSION, ..Default::default() },
    }
}

fn save(path: &Path, store: &Store) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    {
        let f = fs::File::create(&tmp)?;
        let mut w = BufWriter::new(f);
        serde_json::to_writer(&mut w, store)
            .map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
        w.flush()?;
        w.get_ref().sync_all()?;
    }
    fs::rename(&tmp, path)
}

/// Drop the in-memory copy; it is re-read from disk on next access.
pub fn reload_store() {
    *STORE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

pub fn with_store<R>(f: impl FnOnce(&Store) -> R) -> R {
    let mut lock = STORE.lock().unwrap_or_else(|e| e.into_inner());
    if lock.is_none() {
        *lock = Some(load(&store_path()));
    }
    f(lock.as_ref().expect("store loaded"))
}

/// Mutate the store and persist it. Persistence errors are logged; the
/// in-memory state stays authoritative for the running session.
pub fn with_store_mut<R>(f: impl FnOnce(&mut Store) -> R) -> R {
    let mut lock = STORE.lock().unwrap_or_else(|e| e.into_inner());
    if lock.is_none() {
        *lock = Some(load(&store_path()));
    }
    let store = lock.as_mut().expect("store loaded");
    let res = f(store);
    if let Err(e) = save(&store_path(), store) {
        eprintln!("[arkiv] failed to save catalog: {}", e);
    }
    res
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
        super::set_store_path_override(Some(dir.join("store.json")));
        g
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn store_round_trips_and_survives_reload() {
        let t = tempdir().unwrap();
        let _g = test_support::isolated_store(t.path());
        with_store_mut(|s| {
            let id = s.alloc_tag_id();
            s.tags.push(Tag { id, name: "x".into(), category: None, color: None, count: None });
        });
        reload_store();
        let n = with_store(|s| s.tags.len());
        assert_eq!(n, 1);
    }

    #[test]
    fn corrupt_store_is_backed_up_not_lost() {
        let t = tempdir().unwrap();
        let _g = test_support::isolated_store(t.path());
        fs::write(t.path().join("store.json"), b"{ not json").unwrap();
        reload_store();
        assert_eq!(with_store(|s| s.files.len()), 0);
        let backups = fs::read_dir(t.path())
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .contains("corrupt")
            })
            .count();
        assert_eq!(backups, 1);
    }

    #[test]
    fn ids_never_go_backwards() {
        let mut s = Store::default();
        s.next_file_id = 1;
        let mut row = FileRow::default();
        row.id = 50;
        s.files.push(row);
        assert_eq!(s.alloc_file_id(), 51);
        assert_eq!(s.alloc_file_id(), 52);
    }
}
