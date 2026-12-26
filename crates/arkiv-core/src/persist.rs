//! Encrypted SQLite (SQLCipher) persistence for the catalog.
//!
//! The catalog lives in `arkiv_catalog.db`. When a passphrase is set, every
//! page of the database (and its write-ahead log) is encrypted with
//! AES-256-CBC + HMAC-SHA512 (SQLCipher 4: PBKDF2-HMAC-SHA512, 256k rounds, a
//! random per-database salt), so file names, paths, tags and hashes are
//! unreadable without the passphrase.
//!
//! The **file index lives only in the database**: [`crate::table::FileTable`]
//! reads and writes it with SQL, and queries (browse, search, duplicates,
//! stats) run as SQL on its indexes. Nothing proportional to the number of
//! files is held in memory.
//!
//! The small tables (drives, roots, tags, batches, the undo log) are kept in
//! memory and saved in the same transaction as the file changes, at the end
//! of every mutation ([`crate::store::with_store_mut`]). They are compared by
//! a 128-bit fingerprint per row against what was last persisted (the
//! "shadow"); the undo log records its own appends and removals.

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
use crate::table::{FileTable, OpLog, OpLogChanges};
use crate::tags::Tag;
use crate::volume::{DriveInfo, Root};

/// 1: initial SQLite catalog. 2: covering indexes for SQL-side browse and stats.
/// 3: drive identity (`volume_key`, `subpath`) and `last_seen`.
pub const SCHEMA_VERSION: i64 = 3;
pub const MIN_PASSPHRASE_CHARS: usize = 8;

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";

const SCHEMA: &str = "
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE drives(
    id INTEGER PRIMARY KEY, uuid TEXT NOT NULL, label TEXT, mount_path TEXT,
    total_bytes INTEGER, available_bytes INTEGER, custom INTEGER NOT NULL DEFAULT 0,
    volume_key TEXT, subpath TEXT, last_seen INTEGER);
CREATE TABLE roots(
    id INTEGER PRIMARY KEY, volume_id INTEGER NOT NULL, rel_path TEXT NOT NULL,
    alias TEXT, mounted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE files(
    id INTEGER PRIMARY KEY, volume_id INTEGER NOT NULL, root_id INTEGER NOT NULL DEFAULT 0,
    rel_path TEXT NOT NULL, parent_path TEXT NOT NULL, name TEXT NOT NULL, ext TEXT, kind TEXT,
    size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL, has_thumb INTEGER NOT NULL,
    missing INTEGER NOT NULL, offline INTEGER NOT NULL, abs_path TEXT NOT NULL, content_hash TEXT);
CREATE INDEX files_volume_parent ON files(volume_id, parent_path, size);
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
CREATE INDEX files_stats ON files(missing, kind, size);
";

/// Upgrades, applied in order to databases created with an older schema.
/// Version 2 makes folder browsing (counts and sizes per folder) and the
/// statistics index-only scans.
const MIGRATIONS: &[(i64, &str)] = &[
    (
        2,
        "DROP INDEX IF EXISTS files_volume_parent;
         CREATE INDEX files_volume_parent ON files(volume_id, parent_path, size);
         CREATE INDEX IF NOT EXISTS files_stats ON files(missing, kind, size);",
    ),
    // 3: drive identity; columns are added by `add_missing_columns`.
    (3, ""),
];

/// Columns added after version 1, per table. Added only where missing, so an
/// upgrade can run again safely.
const ADDED_COLUMNS: &[(&str, &str, &str)] = &[
    ("drives", "volume_key", "TEXT"),
    ("drives", "subpath", "TEXT"),
    ("drives", "last_seen", "INTEGER"),
];

fn add_missing_columns(conn: &Connection) -> Result<(), ArkivError> {
    for (table, col, ty) in ADDED_COLUMNS {
        let exists: bool = conn.query_row(
            &format!("SELECT count(*) FROM pragma_table_info('{table}') WHERE name = ?1"),
            [col],
            |r| r.get::<_, i64>(0).map(|n| n > 0),
        )?;
        if !exists {
            conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {ty};"))?;
        }
    }
    Ok(())
}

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
    configure(&conn, key.is_some())?;
    Ok(conn)
}

/// Page cache of a plain catalog. The OS also caches the file, so re-reading
/// a page that fell out of this cache is a cheap memory copy.
const CACHE_KIB_PLAIN: i64 = 32 * 1024;
/// Page cache of an encrypted catalog. A page that falls out of the cache
/// must be decrypted and authenticated again on the next read, so a larger
/// cache keeps full scans (text search, stats) fast. Only pages actually
/// read count against it: a 300k-file catalog is ~68 MB.
const CACHE_KIB_ENCRYPTED: i64 = 96 * 1024;

/// Pragmas and SQL functions every catalog connection needs.
fn configure(conn: &Connection, encrypted: bool) -> Result<(), ArkivError> {
    let cache = if encrypted { CACHE_KIB_ENCRYPTED } else { CACHE_KIB_PLAIN };
    conn.execute_batch(&format!(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = FULL;
         PRAGMA temp_store = MEMORY;
         PRAGMA busy_timeout = 5000;
         PRAGMA cache_size = -{cache};"
    ))?;
    register_functions(conn)?;
    Ok(())
}

/// Rust implementations of text matching so SQL queries behave exactly like
/// the in-memory code did (SQLite's own `lower()` and `LIKE` only fold ASCII).
fn register_functions(conn: &Connection) -> Result<(), ArkivError> {
    use rusqlite::functions::FunctionFlags;
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC;
    // ulower(text) -> Unicode lowercase (sorting by name / extension).
    conn.create_scalar_function("ulower", 1, flags, |ctx| {
        Ok(ctx.get::<Option<String>>(0)?.map(|s| s.to_lowercase()))
    })?;
    // contains_ci(haystack, needle_already_lowercased) -> 0/1
    conn.create_scalar_function("contains_ci", 2, flags, |ctx| {
        let hay = ctx.get_raw(0).as_str_or_null().ok().flatten().unwrap_or("");
        let needle = ctx.get_raw(1).as_str().unwrap_or("");
        Ok(contains_ci(hay, needle) as i64)
    })?;
    // What is typed in the search box, see `find`. The query (always the last
    // argument) is taken apart once per statement, not once per row.
    // text_match(name, rel_path, query) -> 0/1
    conn.create_scalar_function("text_match", 3, flags, |ctx| {
        let q = ctx.get_or_create_aux(2, |v| v.as_str().map(crate::find::Query::parse))?;
        Ok(q.matches(text_arg(ctx, 0), text_arg(ctx, 1)) as i64)
    })?;
    // match_rank(name, query) -> smaller is better
    conn.create_scalar_function("match_rank", 2, flags, |ctx| {
        let q = ctx.get_or_create_aux(1, |v| v.as_str().map(crate::find::Query::parse))?;
        Ok(q.rank(text_arg(ctx, 0)))
    })?;
    // near_match(name, rel_path, query) -> NULL, or smaller is better
    conn.create_scalar_function("near_match", 3, flags, |ctx| {
        let q = ctx.get_or_create_aux(2, |v| v.as_str().map(crate::find::Query::parse))?;
        Ok(q.near(text_arg(ctx, 0), text_arg(ctx, 1)))
    })?;
    // path_within(abs_path, parent_key) -> 0/1, same rule as walk::is_within.
    conn.create_scalar_function("path_within", 2, flags, |ctx| {
        let abs = ctx.get::<Option<String>>(0)?.unwrap_or_default();
        let parent = ctx.get::<String>(1)?;
        Ok(crate::walk::is_within(&crate::walk::path_key(Path::new(&abs)), &parent) as i64)
    })?;
    Ok(())
}

fn text_arg<'a>(ctx: &'a rusqlite::functions::Context<'_>, i: usize) -> &'a str {
    ctx.get_raw(i).as_str_or_null().ok().flatten().unwrap_or("")
}

/// `hay.to_lowercase().contains(needle)` (`needle` already lowercase), without
/// allocating in the common all-ASCII case. Called once per row by searches.
pub(crate) fn contains_ci(hay: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    if hay.is_ascii() && needle.is_ascii() {
        let (h, n) = (hay.as_bytes(), needle.as_bytes());
        return h.len() >= n.len() && h.windows(n.len()).any(|w| w.eq_ignore_ascii_case(n));
    }
    hay.to_lowercase().contains(needle)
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
        return Ok(());
    }
    for (to, sql) in MIGRATIONS {
        if v < *to {
            conn.execute_batch(&format!("BEGIN; {} PRAGMA user_version = {}; COMMIT;", sql, to))?;
        }
    }
    if v < SCHEMA_VERSION {
        add_missing_columns(conn)?;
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

pub(crate) fn kind_str(k: Option<Kind>) -> Option<&'static str> {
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

pub(crate) fn kind_from(s: &str) -> Option<Kind> {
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
    w_opt(b, &d.volume_key);
    w_opt(b, &d.subpath);
    w_i64(b, d.last_seen.unwrap_or(-1));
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

/// What is currently persisted, as fingerprints.
#[derive(Default)]
pub struct Shadow {
    tags: HashMap<i64, u128>,
    drives: HashMap<i64, u128>,
    roots: HashMap<i64, u128>,
    batches: HashMap<String, u128>,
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
    tags: KeyDiff<i64>,
    drives: KeyDiff<i64>,
    roots: KeyDiff<i64>,
    batches: KeyDiff<String>,
    oplog: OpLogChanges,
    meta: Option<[i64; 4]>,
}

fn meta_of(s: &Store) -> [i64; 4] {
    [s.next_file_id, s.next_tag_id, s.next_drive_id, s.next_root_id]
}

fn compute_diff(store: &Store, shadow: &Shadow) -> Diff {
    let tags = diff_by_key(&store.tags, &shadow.tags, |_, t| t.id, |_, t, b| tag_fp(t, b));
    let drives = diff_by_key(&store.drives, &shadow.drives, |_, d| d.id, |_, d, b| drive_fp(d, b));
    let roots = diff_by_key(&store.roots, &shadow.roots, |_, r| r.id, |_, r, b| root_fp(r, b));
    let batches = diff_by_key(
        &store.batches,
        &shadow.batches,
        |_, b| b.batch.clone(),
        |i, bi, b| batch_fp(bi, i, b),
    );
    let m = meta_of(store);
    Diff {
        tags,
        drives,
        roots,
        batches,
        oplog: store.op_log.pending(),
        meta: if shadow.meta == Some(m) { None } else { Some(m) },
    }
}

impl Shadow {
    fn absorb(&mut self, d: &Diff, store: Option<&Store>) {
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
        if let Some(m) = d.meta {
            self.meta = Some(m);
        } else if let Some(s) = store {
            self.meta = Some(meta_of(s));
        }
    }
}

/// Changed rows of the small tables, captured for one write.
pub struct Delta {
    diff: Diff,
    tags: Vec<Tag>,
    drives: Vec<DriveInfo>,
    roots: Vec<Root>,
    batches: Vec<(usize, BatchInfo)>,
    oplog: Vec<(i64, OpLogEntry)>,
}

impl Delta {
    pub fn is_empty(&self) -> bool {
        let d = &self.diff;
        d.tags.changed.is_empty()
            && d.tags.deleted.is_empty()
            && d.drives.changed.is_empty()
            && d.drives.deleted.is_empty()
            && d.roots.changed.is_empty()
            && d.roots.deleted.is_empty()
            && d.batches.changed.is_empty()
            && d.batches.deleted.is_empty()
            && d.oplog.is_empty()
            && d.meta.is_none()
    }

    pub(crate) fn oplog_changes(&self) -> &OpLogChanges {
        &self.diff.oplog
    }

    /// Number of changed or removed rows (for logging and tests).
    pub fn row_count(&self) -> usize {
        let d = &self.diff;
        d.tags.changed.len()
            + d.tags.deleted.len()
            + d.drives.changed.len()
            + d.drives.deleted.len()
            + d.roots.changed.len()
            + d.roots.deleted.len()
            + d.batches.changed.len()
            + d.batches.deleted.len()
            + d.oplog.added.len()
            + d.oplog.removed.len()
    }
}

/// The small, memory-resident part of the catalog as read from disk.
pub(crate) struct Small {
    pub drives: Vec<DriveInfo>,
    pub roots: Vec<Root>,
    pub tags: Vec<Tag>,
    pub batches: Vec<BatchInfo>,
    pub op_log: OpLog,
    pub counters: [i64; 4],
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

    /// A throw-away catalog that lives only in memory (locked catalog, or a
    /// catalog file that could not be opened).
    pub fn open_memory() -> Result<Db, ArkivError> {
        let conn = Connection::open_in_memory()?;
        register_functions(&conn)?;
        ensure_schema(&conn)?;
        Ok(Db { conn, path: PathBuf::new(), key: None, shadow: Shadow::default() })
    }

    pub(crate) fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Open the catalog for use: reads the small tables into memory; files
    /// stay in the database.
    pub fn load(self) -> Result<Store, ArkivError> {
        let small = self.read_small()?;
        let files = FileTable::new(self)?;
        let mut store = Store::from_parts(files, small);
        store.absorb_loaded();
        Ok(store)
    }

    pub(crate) fn read_small(&self) -> Result<Small, ArkivError> {
        let conn = &self.conn;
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
        let drives = {
            let mut st = conn.prepare(
                "SELECT id, uuid, label, mount_path, total_bytes, available_bytes, custom, volume_key, subpath, last_seen
                 FROM drives ORDER BY id",
            )?;
            let v = st
                .query_map([], |r| {
                    Ok(DriveInfo {
                        id: r.get(0)?,
                        uuid: r.get(1)?,
                        label: r.get(2)?,
                        mount_path: r.get(3)?,
                        total_bytes: r.get::<_, Option<i64>>(4)?.map(|v| v as u64),
                        available_bytes: r.get::<_, Option<i64>>(5)?.map(|v| v as u64),
                        custom: r.get::<_, i64>(6)? != 0,
                        volume_key: r.get(7)?,
                        subpath: r.get(8)?,
                        last_seen: r.get(9)?,
                        connected: false,
                    })
                })?
                .collect::<Result<_, _>>()?;
            v
        };
        let roots = {
            let mut st = conn.prepare("SELECT id, volume_id, rel_path, alias, mounted FROM roots ORDER BY id")?;
            let v = st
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
            v
        };
        let tags = {
            let mut st = conn.prepare("SELECT id, name, category, color FROM tags ORDER BY id")?;
            let v = st
                .query_map([], |r| {
                    Ok(Tag { id: r.get(0)?, name: r.get(1)?, category: r.get(2)?, color: r.get(3)?, count: None })
                })?
                .collect::<Result<_, _>>()?;
            v
        };
        let batches = {
            let mut st = conn.prepare("SELECT batch, ts, action, count, undone, items FROM batches ORDER BY ord")?;
            let v = st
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
            v
        };
        let op_log = {
            let mut st = conn.prepare(
                "SELECT batch, file_id, action, from_abs_path, to_abs_path, ts, snapshot, seq FROM op_log ORDER BY seq",
            )?;
            let entries: Vec<(i64, OpLogEntry)> = st
                .query_map([], |r| {
                    let snap: Option<String> = r.get(6)?;
                    Ok((
                        r.get::<_, i64>(7)?,
                        OpLogEntry {
                            batch: r.get(0)?,
                            file_id: r.get(1)?,
                            action: r.get(2)?,
                            from_abs_path: r.get(3)?,
                            to_abs_path: r.get(4)?,
                            ts: r.get(5)?,
                            snapshot: snap.and_then(|s| serde_json::from_str::<FileRow>(&s).ok()),
                        },
                    ))
                })?
                .collect::<Result<_, _>>()?;
            OpLog::from_persisted(entries)
        };
        Ok(Small { drives, roots, tags, batches, op_log, counters })
    }

    /// Forget what is known to be persisted (the next delta is a full write).
    pub(crate) fn reset_shadow(&mut self) {
        self.shadow = Shadow::default();
    }

    /// What changed in the small tables and the undo log since the last write.
    pub fn delta(&self, store: &Store) -> Delta {
        let diff = compute_diff(store, &self.shadow);
        Delta {
            tags: diff.tags.changed.iter().map(|&i| store.tags[i].clone()).collect(),
            drives: diff.drives.changed.iter().map(|&i| store.drives[i].clone()).collect(),
            roots: diff.roots.changed.iter().map(|&i| store.roots[i].clone()).collect(),
            batches: diff.batches.changed.iter().map(|&i| (i, store.batches[i].clone())).collect(),
            oplog: diff.oplog.added.iter().map(|&(i, seq)| (seq, store.op_log[i].clone())).collect(),
            diff,
        }
    }

    /// Execute the statements for a delta. Runs inside the caller's
    /// transaction; call [`Db::absorb`] once that transaction has committed.
    pub(crate) fn write(&self, delta: &Delta) -> Result<(), ArkivError> {
        if delta.is_empty() {
            return Ok(());
        }
        let tx = &self.conn;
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
                "INSERT OR REPLACE INTO drives(id, uuid, label, mount_path, total_bytes, available_bytes, custom,
                    volume_key, subpath, last_seen)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            )?;
            for x in &delta.drives {
                up.execute(params![
                    x.id,
                    x.uuid,
                    x.label,
                    x.mount_path,
                    x.total_bytes.map(|v| v as i64),
                    x.available_bytes.map(|v| v as i64),
                    x.custom as i64,
                    x.volume_key,
                    x.subpath,
                    x.last_seen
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
            let mut up =
                tx.prepare_cached("INSERT OR REPLACE INTO tags(id, name, category, color) VALUES (?1, ?2, ?3, ?4)")?;
            for x in &delta.tags {
                up.execute(params![x.id, x.name, x.category, x.color])?;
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
            let mut del = tx.prepare_cached("DELETE FROM op_log WHERE seq = ?1")?;
            for seq in &d.oplog.removed {
                del.execute([seq])?;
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
                up.execute(params![*seq, e.batch, e.file_id, e.action, e.from_abs_path, e.to_abs_path, e.ts, snap])?;
            }
        }
        Ok(())
    }

    /// Record a committed delta as persisted.
    pub(crate) fn absorb(&mut self, delta: &Delta) {
        self.shadow.absorb(&delta.diff, None);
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

#[cfg(test)]
mod tests {
    use super::contains_ci;

    #[test]
    fn contains_ci_matches_unicode_lowercase_contains() {
        for (hay, needle) in [
            ("Holiday.JPG", "day.jpg"),
            ("ÄPFEL.txt", "äpfel"),
            ("ÉCOLE", "école"),
            ("abc", ""),
            ("ab", "abc"),
            ("Straße", "straße"),
            ("\u{212A}elvin", "kelvin"), // Kelvin sign lowercases to ASCII 'k'
            ("İstanbul", "i̇stanbul"),
        ] {
            assert_eq!(contains_ci(hay, needle), hay.to_lowercase().contains(needle), "{hay:?} / {needle:?}");
        }
    }

    #[test]
    fn text_match_equals_name_or_path_contains() {
        let cases = [
            ("a.txt", "docs/a.txt", "docs"),
            ("a.txt", "docs/a.txt", "a.t"),
            ("a.txt", "docs/a.txt", "s/a"), // across the boundary: path only
            ("a.txt", "docs/a.txt", "zzz"),
            ("b.txt", "elsewhere/x.txt", "b.t"), // name is not the path's tail
            ("ÄPFEL.txt", "Obst/ÄPFEL.txt", "äpfel"),
        ];
        for (name, rel, needle) in cases {
            let want = contains_ci(name, needle) || contains_ci(rel, needle);
            assert_eq!(crate::find::Query::parse(needle).matches(name, rel), want, "{name:?} {rel:?} {needle:?}");
        }
    }
}
