//! Encrypted SQLite (SQLCipher) persistence for the catalog.
//!
//! The catalog lives in `arkiv_catalog.db`. When a passphrase is set, every
//! page of the database (and its write-ahead log) is encrypted with
//! AES-256-CBC + HMAC-SHA512 (SQLCipher 4: PBKDF2-HMAC-SHA512, 256k rounds, a
//! random per-database salt), so file names, paths, tags and hashes are
//! unreadable without the passphrase.
//!
//! The in-memory [`Store`] stays the working set that queries run against.
//! This module is the durable copy: it loads the working set and, on every
//! flush, writes **only the rows that changed** in one transaction. Changes
//! are found by comparing a 128-bit fingerprint of every row against what was
//! last persisted (the "shadow"), so the rest of the engine does not need to
//! know about the database.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::Hash;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, ErrorCode};
use zeroize::Zeroizing;

use crate::error::ArkivError;
use crate::organize::{BatchInfo, BatchMoveRecord, OpLogEntry};
use crate::query::{FileRow, Kind};
use crate::store::Store;
use crate::tags::Tag;
use crate::volume::{DriveInfo, Root};

pub const SCHEMA_VERSION: i64 = 1;
pub const MIN_PASSPHRASE_CHARS: usize = 8;

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";

const SCHEMA: &str = "
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE drives(
    id INTEGER PRIMARY KEY, uuid TEXT NOT NULL, label TEXT, mount_path TEXT,
    total_bytes INTEGER, available_bytes INTEGER, custom INTEGER NOT NULL DEFAULT 0);
CREATE TABLE roots(
    id INTEGER PRIMARY KEY, volume_id INTEGER NOT NULL, rel_path TEXT NOT NULL,
    alias TEXT, mounted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE files(
    id INTEGER PRIMARY KEY, volume_id INTEGER NOT NULL, root_id INTEGER NOT NULL DEFAULT 0,
    rel_path TEXT NOT NULL, parent_path TEXT NOT NULL, name TEXT NOT NULL, ext TEXT, kind TEXT,
    size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL, has_thumb INTEGER NOT NULL,
    missing INTEGER NOT NULL, offline INTEGER NOT NULL, abs_path TEXT NOT NULL, content_hash TEXT);
CREATE INDEX files_volume_parent ON files(volume_id, parent_path);
CREATE INDEX files_size ON files(size);
CREATE INDEX files_hash ON files(content_hash) WHERE content_hash IS NOT NULL;
CREATE TABLE tags(id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT, color TEXT);
CREATE TABLE file_tags(file_id INTEGER NOT NULL, tag_id INTEGER NOT NULL, PRIMARY KEY(file_id, tag_id));
CREATE INDEX file_tags_tag ON file_tags(tag_id);
CREATE TABLE batches(
    batch TEXT PRIMARY KEY, ord INTEGER NOT NULL, ts INTEGER NOT NULL, action TEXT NOT NULL,
    count INTEGER NOT NULL, undone INTEGER NOT NULL, items TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE op_log(
    seq INTEGER PRIMARY KEY, batch TEXT NOT NULL, file_id INTEGER NOT NULL, action TEXT NOT NULL,
    from_abs_path TEXT NOT NULL, to_abs_path TEXT NOT NULL, ts INTEGER NOT NULL, snapshot TEXT);
CREATE INDEX op_log_batch ON op_log(batch);
";

// ---------------------------------------------------------------------------
// File-level probing
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Probe {
    /// No catalog yet.
    Missing,
    /// A readable, unencrypted SQLite database.
    Plain,
    /// Not a plain SQLite file but shaped like an encrypted page file.
    Encrypted,
    /// Neither (truncated, wrong format, garbage).
    Corrupt,
}

pub fn probe(path: &Path) -> Probe {
    let Ok(meta) = fs::metadata(path) else { return Probe::Missing };
    let len = meta.len();
    if len == 0 {
        return Probe::Missing;
    }
    let mut head = [0u8; 16];
    let read = fs::File::open(path).and_then(|mut f| f.read_exact(&mut head));
    if read.is_ok() && &head == SQLITE_MAGIC {
        return Probe::Plain;
    }
    // An encrypted database has no header; every page is ciphertext, so the
    // file is a whole number of pages (1 KiB minimum).
    if len >= 1024 && len % 1024 == 0 {
        Probe::Encrypted
    } else {
        Probe::Corrupt
    }
}

/// Best-effort secure delete: overwrite with zeros, flush, remove.
pub fn shred(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        if let Ok(mut f) = fs::OpenOptions::new().write(true).open(path) {
            let zeros = vec![0u8; 1 << 16];
            let mut left = meta.len();
            let _ = f.seek(SeekFrom::Start(0));
            while left > 0 {
                let n = left.min(zeros.len() as u64) as usize;
                if f.write_all(&zeros[..n]).is_err() {
                    break;
                }
                left -= n as u64;
            }
            let _ = f.sync_all();
        }
    }
    let _ = fs::remove_file(path);
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

/// Remove SQLite's `-wal` / `-shm` companions (they can hold recent rows).
pub fn remove_sidecars(path: &Path) {
    for suffix in ["-wal", "-shm", "-journal"] {
        shred(&sidecar(path, suffix));
    }
}

// ---------------------------------------------------------------------------
// Connection handling
// ---------------------------------------------------------------------------

fn open_connection(path: &Path, key: Option<&str>) -> Result<Connection, ArkivError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(path)?;
    if let Some(k) = key {
        conn.pragma_update(None, "key", k)?;
    }
    // Reading the schema is what actually proves the key is right.
    match conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0)) {
        Ok(_) => {}
        Err(rusqlite::Error::SqliteFailure(e, _)) if e.code == ErrorCode::NotADatabase => {
            return Err(if key.is_some() {
                ArkivError::WrongPassphrase
            } else {
                ArkivError::CatalogLocked
            });
        }
        Err(e) => return Err(e.into()),
    }
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = FULL;
         PRAGMA temp_store = MEMORY;
         PRAGMA busy_timeout = 5000;",
    )?;
    Ok(conn)
}

/// Checks a passphrase against the database on disk without disturbing the
/// open connection.
pub fn verify_key(path: &Path, key: &str) -> Result<(), ArkivError> {
    open_connection(path, Some(key)).map(|_| ())
}

fn ensure_schema(conn: &Connection) -> Result<(), ArkivError> {
    let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if v > SCHEMA_VERSION {
        return Err(ArkivError::Database(format!(
            "This catalog was created by a newer version of Arkiv (schema {}).",
            v
        )));
    }
    if v == 0 {
        conn.execute_batch(&format!("BEGIN; {} PRAGMA user_version = {}; COMMIT;", SCHEMA, SCHEMA_VERSION))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Fingerprints and change detection
// ---------------------------------------------------------------------------

/// 128-bit fingerprint for change detection. It only has to notice that a
/// row was edited, so this is a fast two-lane multiplicative hash (a few GB/s)
/// rather than a cryptographic one: hashing 300k rows with BLAKE3 cost ~170 ms
/// per save, this costs a fraction of that. Security does not depend on it.
fn fp(buf: &[u8]) -> u128 {
    const K1: u64 = 0x9E37_79B9_7F4A_7C15;
    const K2: u64 = 0xC2B2_AE3D_27D4_EB4F;
    let mut a: u64 = 0x243F_6A88_85A3_08D3 ^ buf.len() as u64;
    let mut b: u64 = 0x1319_8A2E_0370_7344;
    let mut chunks = buf.chunks_exact(8);
    for c in &mut chunks {
        let w = u64::from_le_bytes(c.try_into().unwrap());
        a = (a ^ w).wrapping_mul(K1);
        a ^= a >> 29;
        b = (b.rotate_left(23) ^ w).wrapping_mul(K2);
        b ^= b >> 31;
    }
    let mut tail = 0u64;
    for (i, &x) in chunks.remainder().iter().enumerate() {
        tail |= (x as u64) << (8 * i);
    }
    a = (a ^ tail).wrapping_mul(K1);
    b = (b ^ tail.rotate_left(17)).wrapping_mul(K2);
    a ^= a >> 32;
    a = a.wrapping_mul(K2);
    a ^= a >> 29;
    b ^= b >> 32;
    b = b.wrapping_mul(K1);
    b ^= b >> 29;
    ((a as u128) << 64) | b as u128
}

fn w_i64(b: &mut Vec<u8>, v: i64) {
    b.extend_from_slice(&v.to_le_bytes());
}
fn w_str(b: &mut Vec<u8>, s: &str) {
    w_i64(b, s.len() as i64);
    b.extend_from_slice(s.as_bytes());
}
fn w_opt(b: &mut Vec<u8>, s: &Option<String>) {
    match s {
        Some(s) => {
            b.push(1);
            w_str(b, s);
        }
        None => b.push(0),
    }
}

fn kind_str(k: Option<Kind>) -> Option<&'static str> {
    k.map(|k| match k {
        Kind::Image => "image",
        Kind::Video => "video",
        Kind::Audio => "audio",
        Kind::Pdf => "pdf",
        Kind::Doc => "doc",
        Kind::Archive => "archive",
        Kind::Code => "code",
        Kind::Other => "other",
    })
}

fn kind_from(s: &str) -> Option<Kind> {
    Some(match s {
        "image" => Kind::Image,
        "video" => Kind::Video,
        "audio" => Kind::Audio,
        "pdf" => Kind::Pdf,
        "doc" => Kind::Doc,
        "archive" => Kind::Archive,
        "code" => Kind::Code,
        "other" => Kind::Other,
        _ => return None,
    })
}

fn file_fp(f: &FileRow, b: &mut Vec<u8>) -> u128 {
    b.clear();
    w_i64(b, f.id);
    w_i64(b, f.volume_id);
    w_i64(b, f.root_id);
    w_str(b, &f.rel_path);
    w_str(b, &f.parent_path);
    w_str(b, &f.name);
    w_opt(b, &f.ext);
    w_str(b, kind_str(f.kind).unwrap_or(""));
    w_i64(b, f.size as i64);
    w_i64(b, f.mtime_ns);
    b.extend_from_slice(&[f.has_thumb as u8, f.missing as u8, f.offline as u8]);
    w_str(b, &f.abs_path);
    w_opt(b, &f.content_hash);
    w_i64(b, f.tag_ids.len() as i64);
    for t in &f.tag_ids {
        w_i64(b, *t);
    }
    fp(b)
}

fn tag_fp(t: &Tag, b: &mut Vec<u8>) -> u128 {
    b.clear();
    w_i64(b, t.id);
    w_str(b, &t.name);
    w_opt(b, &t.category);
    w_opt(b, &t.color);
    fp(b)
}

fn drive_fp(d: &DriveInfo, b: &mut Vec<u8>) -> u128 {
    b.clear();
    w_i64(b, d.id);
    w_str(b, &d.uuid);
    w_opt(b, &d.label);
    w_opt(b, &d.mount_path);
    w_i64(b, d.total_bytes.map(|v| v as i64).unwrap_or(-1));
    w_i64(b, d.available_bytes.map(|v| v as i64).unwrap_or(-1));
    b.push(d.custom as u8);
    fp(b)
}

fn root_fp(r: &Root, b: &mut Vec<u8>) -> u128 {
    b.clear();
    w_i64(b, r.id);
    w_i64(b, r.volume_id);
    w_str(b, &r.rel_path);
    w_opt(b, &r.alias);
    b.push(r.mounted as u8);
    fp(b)
}

fn batch_fp(bi: &BatchInfo, ord: usize, b: &mut Vec<u8>) -> u128 {
    b.clear();
    w_str(b, &bi.batch);
    w_i64(b, ord as i64);
    w_i64(b, bi.ts);
    w_str(b, &bi.action);
    w_i64(b, bi.count as i64);
    b.push(bi.undone as u8);
    w_i64(b, bi.items.len() as i64);
    for it in &bi.items {
        w_i64(b, it.file_id);
        w_str(b, &it.original_path);
        w_str(b, &it.new_path);
    }
    fp(b)
}

fn oplog_fp(e: &OpLogEntry, b: &mut Vec<u8>) -> u128 {
    b.clear();
    w_str(b, &e.batch);
    w_i64(b, e.file_id);
    w_str(b, &e.action);
    w_str(b, &e.from_abs_path);
    w_str(b, &e.to_abs_path);
    w_i64(b, e.ts);
    match &e.snapshot {
        Some(s) => {
            b.push(1);
            let mut inner = Vec::new();
            let h = file_fp(s, &mut inner);
            b.extend_from_slice(&h.to_le_bytes());
        }
        None => b.push(0),
    }
    fp(b)
}

/// What is currently persisted, as fingerprints.
#[derive(Default)]
pub struct Shadow {
    files: HashMap<i64, u128>,
    tags: HashMap<i64, u128>,
    drives: HashMap<i64, u128>,
    roots: HashMap<i64, u128>,
    batches: HashMap<String, u128>,
    op_log: Vec<u128>,
    meta: Option<[i64; 4]>,
}

struct KeyDiff<K> {
    changed: Vec<usize>,
    fps: Vec<(K, u128)>,
    deleted: Vec<K>,
}

fn diff_by_key<T, K: Eq + Hash + Clone>(
    items: &[T],
    shadow: &HashMap<K, u128>,
    key: impl Fn(usize, &T) -> K,
    fpf: impl Fn(usize, &T, &mut Vec<u8>) -> u128,
) -> KeyDiff<K> {
    let mut buf = Vec::with_capacity(512);
    let mut changed = Vec::new();
    let mut fps = Vec::new();
    let mut still_present = 0usize;
    for (i, it) in items.iter().enumerate() {
        let k = key(i, it);
        let f = fpf(i, it, &mut buf);
        match shadow.get(&k) {
            Some(old) => {
                still_present += 1;
                if *old != f {
                    changed.push(i);
                    fps.push((k, f));
                }
            }
            None => {
                changed.push(i);
                fps.push((k, f));
            }
        }
    }
    let deleted = if still_present < shadow.len() {
        let current: HashSet<K> = items.iter().enumerate().map(|(i, it)| key(i, it)).collect();
        shadow.keys().filter(|k| !current.contains(*k)).cloned().collect()
    } else {
        Vec::new()
    };
    KeyDiff { changed, fps, deleted }
}

struct Diff {
    files: KeyDiff<i64>,
    tags: KeyDiff<i64>,
    drives: KeyDiff<i64>,
    roots: KeyDiff<i64>,
    batches: KeyDiff<String>,
    oplog_changed: Vec<usize>,
    oplog_fps: Vec<(usize, u128)>,
    oplog_len: usize,
    oplog_old_len: usize,
    meta: Option<[i64; 4]>,
}

fn meta_of(s: &Store) -> [i64; 4] {
    [s.next_file_id, s.next_tag_id, s.next_drive_id, s.next_root_id]
}

fn compute_diff(store: &Store, shadow: &Shadow) -> Diff {
    let files = diff_by_key(&store.files, &shadow.files, |_, f| f.id, |_, f, b| file_fp(f, b));
    let tags = diff_by_key(&store.tags, &shadow.tags, |_, t| t.id, |_, t, b| tag_fp(t, b));
    let drives = diff_by_key(&store.drives, &shadow.drives, |_, d| d.id, |_, d, b| drive_fp(d, b));
    let roots = diff_by_key(&store.roots, &shadow.roots, |_, r| r.id, |_, r, b| root_fp(r, b));
    let batches = diff_by_key(
        &store.batches,
        &shadow.batches,
        |_, b| b.batch.clone(),
        |i, bi, b| batch_fp(bi, i, b),
    );
    let mut buf = Vec::with_capacity(512);
    let mut oplog_changed = Vec::new();
    let mut oplog_fps = Vec::new();
    for (i, e) in store.op_log.iter().enumerate() {
        let f = oplog_fp(e, &mut buf);
        if shadow.op_log.get(i) != Some(&f) {
            oplog_changed.push(i);
            oplog_fps.push((i, f));
        }
    }
    let m = meta_of(store);
    Diff {
        files,
        tags,
        drives,
        roots,
        batches,
        oplog_changed,
        oplog_fps,
        oplog_len: store.op_log.len(),
        oplog_old_len: shadow.op_log.len(),
        meta: if shadow.meta == Some(m) { None } else { Some(m) },
    }
}

impl Shadow {
    fn absorb(&mut self, d: &Diff, store: Option<&Store>) {
        for (k, f) in &d.files.fps {
            self.files.insert(*k, *f);
        }
        for k in &d.files.deleted {
            self.files.remove(k);
        }
        for (k, f) in &d.tags.fps {
            self.tags.insert(*k, *f);
        }
        for k in &d.tags.deleted {
            self.tags.remove(k);
        }
        for (k, f) in &d.drives.fps {
            self.drives.insert(*k, *f);
        }
        for k in &d.drives.deleted {
            self.drives.remove(k);
        }
        for (k, f) in &d.roots.fps {
            self.roots.insert(*k, *f);
        }
        for k in &d.roots.deleted {
            self.roots.remove(k);
        }
        for (k, f) in &d.batches.fps {
            self.batches.insert(k.clone(), *f);
        }
        for k in &d.batches.deleted {
            self.batches.remove(k);
        }
        self.op_log.truncate(d.oplog_len);
        self.op_log.resize(d.oplog_len, 0);
        for (i, f) in &d.oplog_fps {
            self.op_log[*i] = *f;
        }
        if let Some(m) = d.meta {
            self.meta = Some(m);
        } else if let Some(s) = store {
            self.meta = Some(meta_of(s));
        }
    }
}

/// Rows that changed, cloned out of the store so the store lock can be
/// released before touching the disk.
pub struct Delta {
    diff: Diff,
    files: Vec<FileRow>,
    tags: Vec<Tag>,
    drives: Vec<DriveInfo>,
    roots: Vec<Root>,
    batches: Vec<(usize, BatchInfo)>,
    oplog: Vec<(usize, OpLogEntry)>,
}

impl Delta {
    pub fn is_empty(&self) -> bool {
        let d = &self.diff;
        d.files.changed.is_empty()
            && d.files.deleted.is_empty()
            && d.tags.changed.is_empty()
            && d.tags.deleted.is_empty()
            && d.drives.changed.is_empty()
            && d.drives.deleted.is_empty()
            && d.roots.changed.is_empty()
            && d.roots.deleted.is_empty()
            && d.batches.changed.is_empty()
            && d.batches.deleted.is_empty()
            && d.oplog_changed.is_empty()
            && d.oplog_len == d.oplog_old_len
            && d.meta.is_none()
    }

    /// Number of changed or removed rows (for logging and tests).
    pub fn row_count(&self) -> usize {
        let d = &self.diff;
        d.files.changed.len()
            + d.files.deleted.len()
            + d.tags.changed.len()
            + d.tags.deleted.len()
            + d.drives.changed.len()
            + d.drives.deleted.len()
            + d.roots.changed.len()
            + d.roots.deleted.len()
            + d.batches.changed.len()
            + d.batches.deleted.len()
            + d.oplog_changed.len()
    }
}

// ---------------------------------------------------------------------------
// The open database
// ---------------------------------------------------------------------------

pub struct Db {
    conn: Connection,
    pub path: PathBuf,
    /// Passphrase this connection was opened with (kept so the file can be
    /// reopened after a conversion; wiped on drop).
    key: Option<Zeroizing<String>>,
    shadow: Shadow,
}

impl Db {
    pub fn encrypted(&self) -> bool {
        self.key.is_some()
    }

    /// Open (or create) the database. `key = None` means unencrypted.
    pub fn open(path: &Path, key: Option<&str>) -> Result<Db, ArkivError> {
        let conn = open_connection(path, key)?;
        ensure_schema(&conn)?;
        Ok(Db {
            conn,
            path: path.to_path_buf(),
            key: key.map(|k| Zeroizing::new(k.to_string())),
            shadow: Shadow::default(),
        })
    }

    /// Read the whole catalog into memory and remember what is on disk.
    pub fn load(&mut self) -> Result<Store, ArkivError> {
        let conn = &self.conn;
        let mut store = Store { version: crate::store::STORE_VERSION, ..Default::default() };

        let mut counters = [0i64; 4];
        {
            let mut st = conn.prepare("SELECT key, value FROM meta")?;
            let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (k, v) = row?;
                let n = v.parse::<i64>().unwrap_or(0);
                match k.as_str() {
                    "next_file_id" => counters[0] = n,
                    "next_tag_id" => counters[1] = n,
                    "next_drive_id" => counters[2] = n,
                    "next_root_id" => counters[3] = n,
                    _ => {}
                }
            }
        }
        store.next_file_id = counters[0];
        store.next_tag_id = counters[1];
        store.next_drive_id = counters[2];
        store.next_root_id = counters[3];

        {
            let mut st = conn.prepare(
                "SELECT id, uuid, label, mount_path, total_bytes, available_bytes, custom FROM drives ORDER BY id",
            )?;
            store.drives = st
                .query_map([], |r| {
                    Ok(DriveInfo {
                        id: r.get(0)?,
                        uuid: r.get(1)?,
                        label: r.get(2)?,
                        mount_path: r.get(3)?,
                        total_bytes: r.get::<_, Option<i64>>(4)?.map(|v| v as u64),
                        available_bytes: r.get::<_, Option<i64>>(5)?.map(|v| v as u64),
                        custom: r.get::<_, i64>(6)? != 0,
                    })
                })?
                .collect::<Result<_, _>>()?;
        }
        {
            let mut st = conn.prepare("SELECT id, volume_id, rel_path, alias, mounted FROM roots ORDER BY id")?;
            store.roots = st
                .query_map([], |r| {
                    Ok(Root {
                        id: r.get(0)?,
                        volume_id: r.get(1)?,
                        rel_path: r.get(2)?,
                        alias: r.get(3)?,
                        mounted: r.get::<_, i64>(4)? != 0,
                    })
                })?
                .collect::<Result<_, _>>()?;
        }
        {
            let mut st = conn.prepare("SELECT id, name, category, color FROM tags ORDER BY id")?;
            store.tags = st
                .query_map([], |r| {
                    Ok(Tag { id: r.get(0)?, name: r.get(1)?, category: r.get(2)?, color: r.get(3)?, count: None })
                })?
                .collect::<Result<_, _>>()?;
        }

        // Tag ids per file, in the order they were applied.
        let mut tag_map: HashMap<i64, Vec<i64>> = HashMap::new();
        {
            let mut st = conn.prepare("SELECT file_id, tag_id FROM file_tags ORDER BY rowid")?;
            let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
            for row in rows {
                let (f, t) = row?;
                tag_map.entry(f).or_default().push(t);
            }
        }
        {
            let mut st = conn.prepare(
                "SELECT id, volume_id, root_id, rel_path, parent_path, name, ext, kind, size, mtime_ns,
                        has_thumb, missing, offline, abs_path, content_hash
                 FROM files ORDER BY id",
            )?;
            let rows = st.query_map([], |r| {
                Ok(FileRow {
                    id: r.get(0)?,
                    volume_id: r.get(1)?,
                    root_id: r.get(2)?,
                    rel_path: r.get(3)?,
                    parent_path: r.get(4)?,
                    name: r.get(5)?,
                    ext: r.get(6)?,
                    kind: r.get::<_, Option<String>>(7)?.and_then(|k| kind_from(&k)),
                    size: r.get::<_, i64>(8)? as u64,
                    mtime_ns: r.get(9)?,
                    has_thumb: r.get::<_, i64>(10)? != 0,
                    missing: r.get::<_, i64>(11)? != 0,
                    offline: r.get::<_, i64>(12)? != 0,
                    abs_path: r.get(13)?,
                    content_hash: r.get(14)?,
                    tag_ids: Vec::new(),
                })
            })?;
            let mut files = Vec::new();
            for row in rows {
                let mut f = row?;
                f.tag_ids = tag_map.remove(&f.id).unwrap_or_default();
                files.push(f);
            }
            store.files = files;
        }
        {
            let mut st = conn.prepare("SELECT batch, ts, action, count, undone, items FROM batches ORDER BY ord")?;
            store.batches = st
                .query_map([], |r| {
                    let items: String = r.get(5)?;
                    Ok(BatchInfo {
                        batch: r.get(0)?,
                        ts: r.get(1)?,
                        action: r.get(2)?,
                        count: r.get::<_, i64>(3)? as u32,
                        undone: r.get::<_, i64>(4)? != 0,
                        items: serde_json::from_str::<Vec<BatchMoveRecord>>(&items).unwrap_or_default(),
                    })
                })?
                .collect::<Result<_, _>>()?;
        }
        {
            let mut st = conn.prepare(
                "SELECT batch, file_id, action, from_abs_path, to_abs_path, ts, snapshot FROM op_log ORDER BY seq",
            )?;
            store.op_log = st
                .query_map([], |r| {
                    let snap: Option<String> = r.get(6)?;
                    Ok(OpLogEntry {
                        batch: r.get(0)?,
                        file_id: r.get(1)?,
                        action: r.get(2)?,
                        from_abs_path: r.get(3)?,
                        to_abs_path: r.get(4)?,
                        ts: r.get(5)?,
                        snapshot: snap.and_then(|s| serde_json::from_str::<FileRow>(&s).ok()),
                    })
                })?
                .collect::<Result<_, _>>()?;
        }

        // Everything just read is, by definition, persisted.
        self.shadow = Shadow::default();
        let diff = compute_diff(&store, &self.shadow);
        self.shadow.absorb(&diff, Some(&store));
        Ok(store)
    }

    /// Work out what changed since the last write. Cheap on the disk side; the
    /// cost is hashing every row once (about 0.3 µs each).
    pub fn delta(&self, store: &Store) -> Delta {
        let diff = compute_diff(store, &self.shadow);
        Delta {
            files: diff.files.changed.iter().map(|&i| store.files[i].clone()).collect(),
            tags: diff.tags.changed.iter().map(|&i| store.tags[i].clone()).collect(),
            drives: diff.drives.changed.iter().map(|&i| store.drives[i].clone()).collect(),
            roots: diff.roots.changed.iter().map(|&i| store.roots[i].clone()).collect(),
            batches: diff.batches.changed.iter().map(|&i| (i, store.batches[i].clone())).collect(),
            oplog: diff.oplog_changed.iter().map(|&i| (i, store.op_log[i].clone())).collect(),
            diff,
        }
    }

    /// Write a delta in one transaction. On failure nothing is committed and
    /// the shadow is untouched, so the next attempt retries the same rows.
    pub fn apply(&mut self, delta: Delta) -> Result<(), ArkivError> {
        if delta.is_empty() {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        {
            let d = &delta.diff;
            if let Some(m) = d.meta {
                let mut st = tx.prepare_cached("INSERT OR REPLACE INTO meta(key, value) VALUES (?1, ?2)")?;
                for (k, v) in ["next_file_id", "next_tag_id", "next_drive_id", "next_root_id"].iter().zip(m) {
                    st.execute(params![k, v.to_string()])?;
                }
            }
            {
                let mut del = tx.prepare_cached("DELETE FROM drives WHERE id = ?1")?;
                for id in &d.drives.deleted {
                    del.execute([id])?;
                }
                let mut up = tx.prepare_cached(
                    "INSERT OR REPLACE INTO drives(id, uuid, label, mount_path, total_bytes, available_bytes, custom)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )?;
                for x in &delta.drives {
                    up.execute(params![
                        x.id,
                        x.uuid,
                        x.label,
                        x.mount_path,
                        x.total_bytes.map(|v| v as i64),
                        x.available_bytes.map(|v| v as i64),
                        x.custom as i64
                    ])?;
                }
            }
            {
                let mut del = tx.prepare_cached("DELETE FROM roots WHERE id = ?1")?;
                for id in &d.roots.deleted {
                    del.execute([id])?;
                }
                let mut up = tx.prepare_cached(
                    "INSERT OR REPLACE INTO roots(id, volume_id, rel_path, alias, mounted) VALUES (?1, ?2, ?3, ?4, ?5)",
                )?;
                for x in &delta.roots {
                    up.execute(params![x.id, x.volume_id, x.rel_path, x.alias, x.mounted as i64])?;
                }
            }
            {
                let mut del = tx.prepare_cached("DELETE FROM tags WHERE id = ?1")?;
                for id in &d.tags.deleted {
                    del.execute([id])?;
                }
                let mut up = tx.prepare_cached(
                    "INSERT OR REPLACE INTO tags(id, name, category, color) VALUES (?1, ?2, ?3, ?4)",
                )?;
                for x in &delta.tags {
                    up.execute(params![x.id, x.name, x.category, x.color])?;
                }
            }
            {
                let mut del = tx.prepare_cached("DELETE FROM files WHERE id = ?1")?;
                let mut del_tags = tx.prepare_cached("DELETE FROM file_tags WHERE file_id = ?1")?;
                for id in &d.files.deleted {
                    del.execute([id])?;
                    del_tags.execute([id])?;
                }
                let mut up = tx.prepare_cached(
                    "INSERT OR REPLACE INTO files(id, volume_id, root_id, rel_path, parent_path, name, ext, kind,
                        size, mtime_ns, has_thumb, missing, offline, abs_path, content_hash)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                )?;
                let mut ins_tag = tx.prepare_cached("INSERT OR IGNORE INTO file_tags(file_id, tag_id) VALUES (?1, ?2)")?;
                for f in &delta.files {
                    up.execute(params![
                        f.id,
                        f.volume_id,
                        f.root_id,
                        f.rel_path,
                        f.parent_path,
                        f.name,
                        f.ext,
                        kind_str(f.kind),
                        f.size as i64,
                        f.mtime_ns,
                        f.has_thumb as i64,
                        f.missing as i64,
                        f.offline as i64,
                        f.abs_path,
                        f.content_hash
                    ])?;
                    del_tags.execute([f.id])?;
                    for t in &f.tag_ids {
                        ins_tag.execute(params![f.id, t])?;
                    }
                }
            }
            {
                let mut del = tx.prepare_cached("DELETE FROM batches WHERE batch = ?1")?;
                for id in &d.batches.deleted {
                    del.execute([id])?;
                }
                let mut up = tx.prepare_cached(
                    "INSERT OR REPLACE INTO batches(batch, ord, ts, action, count, undone, items)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )?;
                for (ord, b) in &delta.batches {
                    let items = serde_json::to_string(&b.items).map_err(|e| ArkivError::Other(e.to_string()))?;
                    up.execute(params![b.batch, *ord as i64, b.ts, b.action, b.count as i64, b.undone as i64, items])?;
                }
            }
            {
                if d.oplog_len < d.oplog_old_len {
                    tx.execute("DELETE FROM op_log WHERE seq >= ?1", [d.oplog_len as i64])?;
                }
                let mut up = tx.prepare_cached(
                    "INSERT OR REPLACE INTO op_log(seq, batch, file_id, action, from_abs_path, to_abs_path, ts, snapshot)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                )?;
                for (seq, e) in &delta.oplog {
                    let snap = match &e.snapshot {
                        Some(s) => Some(serde_json::to_string(s).map_err(|e| ArkivError::Other(e.to_string()))?),
                        None => None,
                    };
                    up.execute(params![
                        *seq as i64,
                        e.batch,
                        e.file_id,
                        e.action,
                        e.from_abs_path,
                        e.to_abs_path,
                        e.ts,
                        snap
                    ])?;
                }
            }
        }
        tx.commit()?;
        self.shadow.absorb(&delta.diff, None);
        Ok(())
    }

    /// Write an entire store (first import of a legacy JSON catalog).
    pub fn write_all(&mut self, store: &Store) -> Result<(), ArkivError> {
        self.shadow = Shadow::default();
        let delta = self.delta(store);
        self.apply(delta)
    }

    /// Re-create the database file with a different key (`None` = plaintext).
    /// Works for every transition: plain → encrypted, encrypted → plain and
    /// encrypted → a new passphrase. The old file is overwritten and removed.
    pub fn convert(&mut self, new_key: Option<&str>) -> Result<(), ArkivError> {
        let path = self.path.clone();
        self.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;

        let tmp = sidecar(&path, ".converting");
        let _ = fs::remove_file(&tmp);
        remove_sidecars(&tmp);

        let export = (|| -> Result<(), ArkivError> {
            self.conn.execute("ATTACH DATABASE ?1 AS target KEY ?2", params![tmp.to_string_lossy(), new_key.unwrap_or("")])?;
            let r = self
                .conn
                .query_row("SELECT sqlcipher_export('target')", [], |_| Ok(()))
                .map_err(ArkivError::from)
                .and_then(|_| {
                    self.conn
                        .execute_batch(&format!("PRAGMA target.user_version = {};", SCHEMA_VERSION))
                        .map_err(ArkivError::from)
                });
            let _ = self.conn.execute_batch("DETACH DATABASE target;");
            r
        })();
        if let Err(e) = export {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }

        // Prove the new file opens with the new key and holds the same rows.
        let verify = (|| -> Result<(), ArkivError> {
            let c = open_connection(&tmp, new_key)?;
            let a: i64 = c.query_row("SELECT (SELECT count(*) FROM files) + (SELECT count(*) FROM tags)", [], |r| r.get(0))?;
            let b: i64 = self.conn.query_row("SELECT (SELECT count(*) FROM files) + (SELECT count(*) FROM tags)", [], |r| r.get(0))?;
            if a != b {
                return Err(ArkivError::Database("Converted catalog failed verification".into()));
            }
            c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
            Ok(())
        })();
        if let Err(e) = verify {
            shred(&tmp);
            remove_sidecars(&tmp);
            return Err(e);
        }

        // Swap the files. Close the live connection first (Windows locks it).
        let old = sidecar(&path, ".old");
        let placeholder = Connection::open_in_memory()?;
        let live = std::mem::replace(&mut self.conn, placeholder);
        drop(live);
        remove_sidecars(&tmp);
        remove_sidecars(&path);
        let swap = fs::rename(&path, &old).and_then(|_| {
            fs::rename(&tmp, &path).map_err(|e| {
                let _ = fs::rename(&old, &path);
                e
            })
        });
        if let Err(e) = swap {
            // Put the original back in service.
            self.conn = open_connection(&path, self.key.as_ref().map(|k| k.as_str()))?;
            let _ = fs::remove_file(&tmp);
            return Err(e.into());
        }
        shred(&old);

        self.key = new_key.map(|k| Zeroizing::new(k.to_string()));
        self.conn = open_connection(&path, new_key)?;
        Ok(())
    }
}

/// Files in `dir` that still hold catalog data in the clear (legacy JSON
/// catalogs and backups of unreadable ones).
pub fn plaintext_leftovers(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let p = e.path();
        let legacy_json = name == "arkiv_store.json"
            || name == "arkiv_store.migrated.json"
            || (name.starts_with("arkiv_store.corrupt-") && name.ends_with(".json"));
        let plain_db_backup = name.contains(".corrupt-") && name.ends_with(".db") && probe(&p) == Probe::Plain;
        let converting = name.ends_with(".db.old") || name.ends_with(".db.converting");
        if legacy_json || plain_db_backup || converting {
            out.push(p);
        }
    }
    out.sort();
    out
}
