//! The two large parts of the catalog.
//!
//! * [`FileTable`]: the file index. It **lives in the database only**: every
//!   method is a SQL statement on the catalog connection, so memory use does
//!   not grow with the number of files. Rows come back as owned [`FileRow`]s;
//!   [`FileTable::get_mut`] returns a guard that writes the row back when it
//!   goes out of scope (only if something changed).
//! * [`OpLog`]: the undo log, kept in memory (it is bounded by the batch
//!   history) and saved incrementally by sequence number.
//!
//! Writes made through [`crate::store::with_store_mut`] run inside one
//! transaction that is committed when the closure returns, so a mutation is
//! atomic and durable as a whole. A write error is remembered and turns the
//! commit into a rollback (call sites stay infallible).

use std::collections::{HashMap, HashSet};
use std::ops::{Deref, DerefMut};

use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row, ToSql};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::error::ArkivError;
use crate::organize::OpLogEntry;
use crate::persist::{kind_from, kind_str, Db};
use crate::query::FileRow;

/// Columns of a file row, in the order [`file_from_row`] reads them. Tag ids
/// come back in the order they were applied.
pub(crate) const FILE_COLS: &str = "files.id, files.volume_id, files.root_id, files.rel_path, files.parent_path, \
     files.name, files.ext, files.kind, files.size, files.mtime_ns, files.has_thumb, files.missing, files.offline, \
     files.abs_path, files.content_hash, \
     (SELECT group_concat(t.tag_id, ',' ORDER BY t.rowid) FROM file_tags t WHERE t.file_id = files.id)";

pub(crate) fn file_from_row(r: &Row) -> rusqlite::Result<FileRow> {
    let tags: Option<String> = r.get(15)?;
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
        tag_ids: tags
            .map(|t| t.split(',').filter_map(|x| x.parse().ok()).collect())
            .unwrap_or_default(),
    })
}

/// The file index, backed by the catalog database.
pub struct FileTable {
    db: Db,
    /// Highest id ever stored (never decreases, so ids are never reused).
    max_id: i64,
    /// First write error since the transaction began; forces a rollback.
    error: Option<ArkivError>,
    /// Rows written or deleted through this table (diagnostics and tests).
    writes: u64,
}

impl std::fmt::Debug for FileTable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FileTable").field("path", &self.db.path).field("max_id", &self.max_id).finish()
    }
}

/// Mutable access to one row; written back on drop if it changed.
pub struct RowMut<'a> {
    table: &'a mut FileTable,
    row: FileRow,
    orig: FileRow,
}

impl Deref for RowMut<'_> {
    type Target = FileRow;
    fn deref(&self) -> &FileRow {
        &self.row
    }
}

impl DerefMut for RowMut<'_> {
    fn deref_mut(&mut self) -> &mut FileRow {
        &mut self.row
    }
}

impl Drop for RowMut<'_> {
    fn drop(&mut self) {
        if self.row == self.orig {
            return;
        }
        if self.row.id != self.orig.id {
            let old = self.orig.id;
            self.table.delete_one(old);
        }
        let tags_changed = self.row.tag_ids != self.orig.tag_ids || self.row.id != self.orig.id;
        let row = std::mem::take(&mut self.row);
        self.table.write_row(&row, tags_changed);
    }
}

impl FileTable {
    pub(crate) fn new(db: Db) -> Result<Self, ArkivError> {
        let max_id: i64 = db.conn().query_row("SELECT ifnull(max(id), 0) FROM files", [], |r| r.get(0))?;
        Ok(FileTable { db, max_id, error: None, writes: 0 })
    }

    pub fn db(&self) -> &Db {
        &self.db
    }

    pub(crate) fn db_mut(&mut self) -> &mut Db {
        &mut self.db
    }

    pub(crate) fn conn(&self) -> &Connection {
        self.db.conn()
    }

    fn fail(&mut self, e: impl Into<ArkivError>) {
        let e = e.into();
        eprintln!("[arkiv] catalog write failed: {}", e);
        self.error.get_or_insert(e);
    }

    /// The first write error since the last commit (and clear it).
    pub(crate) fn take_error(&mut self) -> Option<ArkivError> {
        self.error.take()
    }

    // ----- reads -----

    pub fn len(&self) -> usize {
        self.conn().query_row("SELECT count(*) FROM files", [], |r| r.get::<_, i64>(0)).unwrap_or(0) as usize
    }

    pub fn is_empty(&self) -> bool {
        self.conn()
            .query_row("SELECT NOT EXISTS (SELECT 1 FROM files)", [], |r| r.get::<_, bool>(0))
            .unwrap_or(true)
    }

    pub fn get(&self, id: i64) -> Option<FileRow> {
        let sql = format!("SELECT {} FROM files WHERE files.id = ?1", FILE_COLS);
        let mut st = self.conn().prepare_cached(&sql).ok()?;
        st.query_row([id], file_from_row).optional().ok().flatten()
    }

    pub fn contains(&self, id: i64) -> bool {
        self.conn()
            .prepare_cached("SELECT 1 FROM files WHERE id = ?1")
            .and_then(|mut st| st.exists([id]))
            .unwrap_or(false)
    }

    /// Highest id ever held (including rows that were removed since).
    pub fn max_id(&self) -> i64 {
        self.max_id
    }

    /// Rows matching a SQL condition on `files` (columns as `files.<col>`).
    pub fn select(&self, condition: &str, args: &[&dyn ToSql]) -> Vec<FileRow> {
        let sql = format!("SELECT {} FROM files WHERE {}", FILE_COLS, condition);
        let run = || -> rusqlite::Result<Vec<FileRow>> {
            let mut st = self.conn().prepare_cached(&sql)?;
            let rows = st.query_map(args, file_from_row)?;
            rows.collect()
        };
        run().unwrap_or_else(|e| {
            eprintln!("[arkiv] catalog query failed: {}", e);
            Vec::new()
        })
    }

    /// Ids of rows matching a SQL condition on `files`.
    pub fn ids_where(&self, condition: &str, args: &[&dyn ToSql]) -> Vec<i64> {
        let sql = format!("SELECT files.id FROM files WHERE {}", condition);
        let run = || -> rusqlite::Result<Vec<i64>> {
            let mut st = self.conn().prepare_cached(&sql)?;
            let rows = st.query_map(args, |r| r.get(0))?;
            rows.collect()
        };
        run().unwrap_or_default()
    }

    /// Rows for these ids, in the order given (missing ids are skipped).
    pub fn get_many(&self, ids: &[i64]) -> Vec<FileRow> {
        let mut by_id: HashMap<i64, FileRow> = HashMap::with_capacity(ids.len());
        for chunk in ids.chunks(500) {
            let marks = vec!["?"; chunk.len()].join(",");
            let sql = format!("SELECT {} FROM files WHERE files.id IN ({})", FILE_COLS, marks);
            let run = || -> rusqlite::Result<Vec<FileRow>> {
                let mut st = self.conn().prepare(&sql)?;
                let rows = st.query_map(params_from_iter(chunk.iter()), file_from_row)?;
                rows.collect()
            };
            for r in run().unwrap_or_default() {
                by_id.insert(r.id, r);
            }
        }
        let mut seen = HashSet::new();
        ids.iter().filter(|id| seen.insert(**id)).filter_map(|id| by_id.remove(id)).collect()
    }

    /// Every row, ordered by id. O(catalog) memory: for exports and tests.
    pub fn all(&self) -> Vec<FileRow> {
        self.select("1 ORDER BY files.id", &[])
    }

    /// Visit every row without loading the catalog into memory.
    pub fn for_each(&self, mut f: impl FnMut(&FileRow)) {
        let sql = format!("SELECT {} FROM files ORDER BY files.id", FILE_COLS);
        let mut run = || -> rusqlite::Result<()> {
            let mut st = self.conn().prepare_cached(&sql)?;
            let mut rows = st.query([])?;
            while let Some(r) = rows.next()? {
                f(&file_from_row(r)?);
            }
            Ok(())
        };
        if let Err(e) = run() {
            eprintln!("[arkiv] catalog scan failed: {}", e);
        }
    }

    // ----- writes -----

    /// Rows written or deleted through this table since it was opened.
    pub fn write_count(&self) -> u64 {
        self.writes
    }

    fn write_row(&mut self, row: &FileRow, tags_changed: bool) {
        self.writes += 1;
        self.max_id = self.max_id.max(row.id);
        let res = (|| -> rusqlite::Result<()> {
            let c = self.db.conn();
            c.prepare_cached(
                "INSERT OR REPLACE INTO files(id, volume_id, root_id, rel_path, parent_path, name, ext, kind,
                    size, mtime_ns, has_thumb, missing, offline, abs_path, content_hash)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            )?
            .execute(params![
                row.id,
                row.volume_id,
                row.root_id,
                row.rel_path,
                row.parent_path,
                row.name,
                row.ext,
                kind_str(row.kind),
                row.size as i64,
                row.mtime_ns,
                row.has_thumb as i64,
                row.missing as i64,
                row.offline as i64,
                row.abs_path,
                row.content_hash
            ])?;
            if tags_changed {
                c.prepare_cached("DELETE FROM file_tags WHERE file_id = ?1")?.execute([row.id])?;
                let mut ins = c.prepare_cached("INSERT OR IGNORE INTO file_tags(file_id, tag_id) VALUES (?1, ?2)")?;
                for t in &row.tag_ids {
                    ins.execute(params![row.id, t])?;
                }
            }
            Ok(())
        })();
        if let Err(e) = res {
            self.fail(e);
        }
    }

    fn delete_one(&mut self, id: i64) {
        self.writes += 1;
        let res = (|| -> rusqlite::Result<()> {
            let c = self.db.conn();
            c.prepare_cached("DELETE FROM file_tags WHERE file_id = ?1")?.execute([id])?;
            c.prepare_cached("DELETE FROM files WHERE id = ?1")?.execute([id])?;
            Ok(())
        })();
        if let Err(e) = res {
            self.fail(e);
        }
    }

    /// Mutable access to one row by id; the row is written back when the guard
    /// is dropped, if it changed.
    pub fn get_mut(&mut self, id: i64) -> Option<RowMut<'_>> {
        let row = self.get(id)?;
        Some(RowMut { orig: row.clone(), row, table: self })
    }

    /// Insert a row (or replace the row with the same id). Returns its id.
    pub fn push(&mut self, row: FileRow) -> i64 {
        let id = row.id;
        // Fast path for new rows (every file of a first scan): a plain INSERT,
        // and no clearing of tags that cannot exist yet. An existing id fails
        // the INSERT and takes the replace path instead.
        let res = (|| -> rusqlite::Result<bool> {
            let c = self.db.conn();
            let inserted = c
                .prepare_cached(
                    "INSERT OR IGNORE INTO files(id, volume_id, root_id, rel_path, parent_path, name, ext, kind,
                        size, mtime_ns, has_thumb, missing, offline, abs_path, content_hash)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                )?
                .execute(params![
                    row.id,
                    row.volume_id,
                    row.root_id,
                    row.rel_path,
                    row.parent_path,
                    row.name,
                    row.ext,
                    kind_str(row.kind),
                    row.size as i64,
                    row.mtime_ns,
                    row.has_thumb as i64,
                    row.missing as i64,
                    row.offline as i64,
                    row.abs_path,
                    row.content_hash
                ])?
                == 1;
            if inserted && !row.tag_ids.is_empty() {
                let mut ins = c.prepare_cached("INSERT OR IGNORE INTO file_tags(file_id, tag_id) VALUES (?1, ?2)")?;
                for t in &row.tag_ids {
                    ins.execute(params![row.id, t])?;
                }
            }
            Ok(inserted)
        })();
        match res {
            Ok(true) => {
                self.writes += 1;
                self.max_id = self.max_id.max(row.id);
            }
            Ok(false) => self.write_row(&row, true),
            Err(e) => self.fail(e),
        }
        id
    }

    /// Insert or replace a row by id.
    pub fn replace(&mut self, row: FileRow) {
        self.write_row(&row, true);
    }

    pub fn extend(&mut self, rows: impl IntoIterator<Item = FileRow>) {
        for r in rows {
            self.push(r);
        }
    }

    /// Remove the rows with these ids. Returns how many were removed.
    pub fn remove_ids(&mut self, ids: &HashSet<i64>) -> usize {
        let mut n = 0;
        for id in ids {
            if self.contains(*id) {
                self.delete_one(*id);
                n += 1;
            }
        }
        n
    }

    /// Keep only rows for which `keep` returns true (streams the catalog).
    pub fn retain(&mut self, mut keep: impl FnMut(&FileRow) -> bool) -> usize {
        let mut drop_ids = HashSet::new();
        self.for_each(|r| {
            if !keep(r) {
                drop_ids.insert(r.id);
            }
        });
        self.remove_ids(&drop_ids)
    }

    /// Apply `edit` to the rows with these ids (missing ids are ignored).
    /// Returns how many rows were found.
    pub fn update_ids(&mut self, ids: &[i64], mut edit: impl FnMut(&mut FileRow)) -> usize {
        let mut n = 0;
        let mut seen = HashSet::with_capacity(ids.len());
        for id in ids {
            if !seen.insert(*id) {
                continue;
            }
            if let Some(mut f) = self.get_mut(*id) {
                edit(&mut f);
                n += 1;
            }
        }
        n
    }

    /// Apply `edit` to every row selected by `select` (streams the catalog).
    /// Returns how many rows were selected.
    pub fn update_where(&mut self, select: impl Fn(&FileRow) -> bool, edit: impl FnMut(&mut FileRow)) -> usize {
        let mut ids = Vec::new();
        self.for_each(|r| {
            if select(r) {
                ids.push(r.id);
            }
        });
        self.update_ids(&ids, edit)
    }

    /// Run a statement on the catalog connection (inside the current
    /// transaction). Errors force a rollback. Returns the rows changed.
    pub(crate) fn execute(&mut self, sql: &str, args: &[&dyn ToSql]) -> usize {
        let res = self.db.conn().prepare_cached(sql).and_then(|mut st| st.execute(args));
        match res {
            Ok(n) => n,
            Err(e) => {
                self.fail(e);
                0
            }
        }
    }

    pub fn clear(&mut self) {
        self.execute("DELETE FROM file_tags", &[]);
        self.execute("DELETE FROM files", &[]);
    }
}

// ---------------------------------------------------------------------------
// Undo log
// ---------------------------------------------------------------------------

/// The undo log. Entries are only appended or removed (never edited in
/// place); each has a stable sequence number, which is its key on disk, so
/// pruning old history deletes a few rows instead of rewriting the log.
#[derive(Debug, Default, Clone)]
pub struct OpLog {
    rows: Vec<OpLogEntry>,
    /// Sequence number of each row, ascending.
    seqs: Vec<i64>,
    next_seq: i64,
    /// Rows with `seq >= flushed_upto` have not been written yet.
    flushed_upto: i64,
    removed: HashMap<i64, u64>,
    gen: u64,
    max_snapshot_id: i64,
}

/// Changes captured by [`OpLog::pending`] for one write.
#[derive(Debug, Default, Clone)]
pub struct OpLogChanges {
    /// Positions (in the log) of entries to write, with their sequence numbers.
    pub added: Vec<(usize, i64)>,
    pub removed: Vec<i64>,
    upto_seq: i64,
    upto_gen: u64,
}

impl OpLogChanges {
    pub fn is_empty(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty()
    }
}

impl OpLog {
    pub fn new() -> Self {
        Self::default()
    }

    /// Entries already persisted, with their sequence numbers (ascending).
    pub(crate) fn from_persisted(entries: Vec<(i64, OpLogEntry)>) -> Self {
        let mut log = OpLog::default();
        for (seq, e) in entries {
            log.note_snapshot(&e);
            log.next_seq = log.next_seq.max(seq + 1);
            log.seqs.push(seq);
            log.rows.push(e);
        }
        log.flushed_upto = log.next_seq;
        log
    }

    fn note_snapshot(&mut self, e: &OpLogEntry) {
        if let Some(s) = &e.snapshot {
            self.max_snapshot_id = self.max_snapshot_id.max(s.id);
        }
    }

    /// Highest file id ever kept in a snapshot (so trashed-then-restored files
    /// never collide with new ones).
    pub fn max_snapshot_id(&self) -> i64 {
        self.max_snapshot_id
    }

    pub fn push(&mut self, e: OpLogEntry) {
        self.note_snapshot(&e);
        self.seqs.push(self.next_seq);
        self.next_seq += 1;
        self.rows.push(e);
    }

    pub fn extend(&mut self, entries: impl IntoIterator<Item = OpLogEntry>) {
        for e in entries {
            self.push(e);
        }
    }

    pub fn retain(&mut self, mut keep: impl FnMut(&OpLogEntry) -> bool) -> usize {
        let mut out_rows = Vec::with_capacity(self.rows.len());
        let mut out_seqs = Vec::with_capacity(self.seqs.len());
        let mut dropped = Vec::new();
        for (e, s) in std::mem::take(&mut self.rows).into_iter().zip(std::mem::take(&mut self.seqs)) {
            if keep(&e) {
                out_rows.push(e);
                out_seqs.push(s);
            } else {
                dropped.push(s);
            }
        }
        self.rows = out_rows;
        self.seqs = out_seqs;
        for s in &dropped {
            self.gen += 1;
            self.removed.insert(*s, self.gen);
        }
        dropped.len()
    }

    pub fn clear(&mut self) {
        self.retain(|_| false);
    }

    /// Record every entry as unwritten (forces a full rewrite on the next save).
    pub fn mark_all(&mut self) {
        self.flushed_upto = self.seqs.first().copied().unwrap_or(self.next_seq).min(self.flushed_upto);
    }

    pub fn has_changes(&self) -> bool {
        !self.removed.is_empty() || self.seqs.last().map(|&s| s >= self.flushed_upto).unwrap_or(false)
    }

    pub fn pending(&self) -> OpLogChanges {
        let start = self.seqs.partition_point(|&s| s < self.flushed_upto);
        let mut removed: Vec<i64> = self.removed.keys().copied().collect();
        removed.sort_unstable();
        OpLogChanges {
            added: (start..self.seqs.len()).map(|i| (i, self.seqs[i])).collect(),
            removed,
            upto_seq: self.next_seq,
            upto_gen: self.gen,
        }
    }

    pub fn settle(&mut self, c: &OpLogChanges) {
        self.flushed_upto = self.flushed_upto.max(c.upto_seq);
        let g = c.upto_gen;
        self.removed.retain(|_, gen| *gen > g);
    }
}

impl Deref for OpLog {
    type Target = [OpLogEntry];
    fn deref(&self) -> &[OpLogEntry] {
        &self.rows
    }
}

impl<'a> IntoIterator for &'a OpLog {
    type Item = &'a OpLogEntry;
    type IntoIter = std::slice::Iter<'a, OpLogEntry>;
    fn into_iter(self) -> Self::IntoIter {
        self.rows.iter()
    }
}

impl Serialize for OpLog {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(self.rows.iter())
    }
}

impl<'de> Deserialize<'de> for OpLog {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let mut log = OpLog::default();
        log.extend(Vec::<OpLogEntry>::deserialize(d)?);
        Ok(log)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(batch: &str) -> OpLogEntry {
        OpLogEntry {
            batch: batch.into(),
            file_id: 1,
            action: "move".into(),
            from_abs_path: String::new(),
            to_abs_path: String::new(),
            ts: 0,
            snapshot: None,
        }
    }

    #[test]
    fn op_log_tracks_appends_and_removals_by_sequence() {
        let mut log = OpLog::from_persisted(vec![(0, entry("a")), (1, entry("b"))]);
        assert!(!log.has_changes());
        log.push(entry("c"));
        let c = log.pending();
        assert_eq!(c.added.iter().map(|a| a.1).collect::<Vec<_>>(), vec![2]);
        log.settle(&c);
        assert!(!log.has_changes());
        // Pruning the oldest entry deletes one row; nothing is rewritten.
        log.retain(|e| e.batch != "a");
        let c = log.pending();
        assert!(c.added.is_empty());
        assert_eq!(c.removed, vec![0]);
        log.settle(&c);
        assert!(!log.has_changes());
    }
}
