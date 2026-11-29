//! Change-tracked containers for the two large parts of the catalog: the file
//! index ([`FileTable`]) and the undo log ([`OpLog`]).
//!
//! Both are read like slices (they `Deref` to `[T]`), but can only be changed
//! through methods that record **which rows changed**. The database layer
//! ([`crate::persist`]) then writes exactly those rows, so saving after one
//! edit costs the same whether the catalog holds 300 or 3,000,000 files. The
//! compiler enforces this: there is no `&mut` access to the rows that bypasses
//! the bookkeeping.
//!
//! Recording works as "peek, write, settle": [`FileTable::pending`] captures
//! the current changes without clearing them, and [`FileTable::settle`] clears
//! only the changes that were captured. Every change carries a generation
//! number, so a row edited again while a write was in flight stays pending,
//! and a write that fails (or is never attempted) loses nothing.
//!
//! [`FileTable`] also keeps an id → position index, so looking a file up by id
//! is O(1) instead of a scan over every row.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};
use std::ops::Deref;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::organize::OpLogEntry;
use crate::query::FileRow;

/// Hasher for integer row ids. The ids are generated locally (not supplied by
/// an attacker), so the default DoS-resistant SipHash is unnecessary; a
/// multiply-shift hash builds the 300k-row index noticeably faster at startup.
#[derive(Default, Clone, Copy)]
pub struct IdHasher(u64);

impl Hasher for IdHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(8) ^ b as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        }
    }
    fn write_i64(&mut self, v: i64) {
        let x = (v as u64 ^ self.0).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        self.0 = x ^ (x >> 32);
    }
}

type IdMap<V> = HashMap<i64, V, BuildHasherDefault<IdHasher>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Change {
    Upsert,
    Remove,
}

/// The file index: rows in insertion order, unique by `id`.
#[derive(Debug, Default, Clone)]
pub struct FileTable {
    rows: Vec<FileRow>,
    pos: IdMap<usize>,
    /// Highest id ever stored here (never decreases, so ids are never reused).
    max_id: i64,
    changes: IdMap<(Change, u64)>,
    gen: u64,
}

/// Changes captured by [`FileTable::pending`] for one write.
#[derive(Debug, Default, Clone)]
pub struct FileChanges {
    /// Ids of rows to insert or replace (all present in the table).
    pub upserts: Vec<i64>,
    /// Ids of rows to delete.
    pub removes: Vec<i64>,
    upto: u64,
}

impl FileChanges {
    pub fn is_empty(&self) -> bool {
        self.upserts.is_empty() && self.removes.is_empty()
    }
}

impl FileTable {
    pub fn new() -> Self {
        Self::default()
    }

    /// Rows that are already persisted (nothing pending).
    pub(crate) fn from_persisted(rows: Vec<FileRow>) -> Self {
        Self::build(rows, false)
    }

    /// Rows that are not persisted yet (every row pending).
    pub fn from_rows(rows: Vec<FileRow>) -> Self {
        Self::build(rows, true)
    }

    fn build(rows: Vec<FileRow>, pending: bool) -> Self {
        // Fast path (always taken for rows read from the database, whose ids
        // are unique): keep the vector as is and index it in one pass.
        let mut pos = IdMap::with_capacity_and_hasher(rows.len(), Default::default());
        let mut max_id = 0;
        let mut duplicates = false;
        for (i, r) in rows.iter().enumerate() {
            max_id = max_id.max(r.id);
            duplicates |= pos.insert(r.id, i).is_some();
        }
        let mut t = if duplicates {
            // Legacy JSON may repeat an id: the last row wins, as it did on disk.
            let mut t = FileTable::default();
            for r in rows {
                t.insert_row(r);
            }
            t
        } else {
            FileTable { rows, pos, max_id, ..Default::default() }
        };
        if pending {
            t.changes.reserve(t.rows.len());
            t.mark_all();
        }
        t
    }

    fn mark(&mut self, id: i64, c: Change) {
        self.gen += 1;
        self.changes.insert(id, (c, self.gen));
    }

    /// Insert without recording a change. A duplicate id replaces the earlier
    /// row (ids are unique, as in the database).
    fn insert_row(&mut self, row: FileRow) -> usize {
        self.max_id = self.max_id.max(row.id);
        if let Some(&i) = self.pos.get(&row.id) {
            self.rows[i] = row;
            return i;
        }
        let i = self.rows.len();
        self.pos.insert(row.id, i);
        self.rows.push(row);
        i
    }

    fn reindex(&mut self) {
        self.pos.clear();
        for (i, r) in self.rows.iter().enumerate() {
            self.pos.insert(r.id, i);
        }
    }

    pub fn get(&self, id: i64) -> Option<&FileRow> {
        self.pos.get(&id).map(|&i| &self.rows[i])
    }

    pub fn index_of(&self, id: i64) -> Option<usize> {
        self.pos.get(&id).copied()
    }

    pub fn contains(&self, id: i64) -> bool {
        self.pos.contains_key(&id)
    }

    /// Highest id ever held (including rows that were removed since).
    pub fn max_id(&self) -> i64 {
        self.max_id
    }

    /// Mutable access to one row by id; the row is recorded as changed.
    /// Callers must not change `id` (use [`FileTable::replace_at`] for that).
    pub fn get_mut(&mut self, id: i64) -> Option<&mut FileRow> {
        let i = *self.pos.get(&id)?;
        Some(self.at_mut(i))
    }

    /// Mutable access to the row at `idx`; the row is recorded as changed.
    /// Callers must not change `id` (use [`FileTable::replace_at`] for that).
    pub fn at_mut(&mut self, idx: usize) -> &mut FileRow {
        let id = self.rows[idx].id;
        self.mark(id, Change::Upsert);
        &mut self.rows[idx]
    }

    /// Replace the row at `idx` (its id may change).
    pub fn replace_at(&mut self, idx: usize, row: FileRow) {
        let old = self.rows[idx].id;
        if old != row.id {
            if let Some(&other) = self.pos.get(&row.id) {
                // Keep ids unique: drop the other row that holds this id (it
                // is re-recorded as an upsert below), then replace as usual.
                self.rows.remove(other);
                self.reindex();
                let idx = if other < idx { idx - 1 } else { idx };
                return self.replace_at(idx, row);
            }
            self.pos.remove(&old);
            self.mark(old, Change::Remove);
            self.pos.insert(row.id, idx);
        }
        self.max_id = self.max_id.max(row.id);
        let id = row.id;
        self.rows[idx] = row;
        self.mark(id, Change::Upsert);
    }

    /// Append a row (or replace the row with the same id). Returns its index.
    pub fn push(&mut self, row: FileRow) -> usize {
        let id = row.id;
        let i = self.insert_row(row);
        self.mark(id, Change::Upsert);
        i
    }

    pub fn extend(&mut self, rows: impl IntoIterator<Item = FileRow>) {
        for r in rows {
            self.push(r);
        }
    }

    /// Keep only rows for which `keep` returns true. Returns how many were removed.
    pub fn retain(&mut self, mut keep: impl FnMut(&FileRow) -> bool) -> usize {
        let mut removed = Vec::new();
        self.rows.retain(|r| {
            let k = keep(r);
            if !k {
                removed.push(r.id);
            }
            k
        });
        if removed.is_empty() {
            return 0;
        }
        for id in &removed {
            self.mark(*id, Change::Remove);
        }
        self.reindex();
        removed.len()
    }

    /// Remove the rows with these ids. Returns how many were removed.
    pub fn remove_ids(&mut self, ids: &HashSet<i64>) -> usize {
        if ids.iter().all(|id| !self.pos.contains_key(id)) {
            return 0;
        }
        self.retain(|r| !ids.contains(&r.id))
    }

    /// Apply `edit` to every row selected by `select`; exactly the selected
    /// rows are recorded as changed. Returns how many rows were selected.
    pub fn update_where(&mut self, select: impl Fn(&FileRow) -> bool, mut edit: impl FnMut(&mut FileRow)) -> usize {
        let mut n = 0;
        for i in 0..self.rows.len() {
            if select(&self.rows[i]) {
                edit(self.at_mut(i));
                n += 1;
            }
        }
        n
    }

    /// Apply `edit` to the rows with these ids (missing ids are ignored).
    /// Returns how many rows were edited.
    pub fn update_ids(&mut self, ids: &[i64], mut edit: impl FnMut(&mut FileRow)) -> usize {
        let mut seen = HashSet::with_capacity(ids.len());
        let mut n = 0;
        for id in ids {
            if !seen.insert(*id) {
                continue;
            }
            if let Some(f) = self.get_mut(*id) {
                edit(f);
                n += 1;
            }
        }
        n
    }

    pub fn clear(&mut self) {
        let ids: Vec<i64> = self.rows.iter().map(|r| r.id).collect();
        for id in ids {
            self.mark(id, Change::Remove);
        }
        self.rows.clear();
        self.pos.clear();
    }

    /// Record every row as changed (forces a full rewrite on the next save).
    pub fn mark_all(&mut self) {
        let ids: Vec<i64> = self.rows.iter().map(|r| r.id).collect();
        for id in ids {
            self.mark(id, Change::Upsert);
        }
    }

    pub fn has_changes(&self) -> bool {
        !self.changes.is_empty()
    }

    /// Capture the pending changes without clearing them.
    pub fn pending(&self) -> FileChanges {
        let mut c = FileChanges { upto: self.gen, ..Default::default() };
        for (id, (kind, _)) in &self.changes {
            match kind {
                Change::Upsert if self.pos.contains_key(id) => c.upserts.push(*id),
                // An upsert for a row that is gone is a removal.
                Change::Upsert | Change::Remove => c.removes.push(*id),
            }
        }
        c.upserts.sort_unstable();
        c.removes.sort_unstable();
        c
    }

    /// Forget the changes captured in `c` (they were written). Changes made
    /// after `c` was captured stay pending.
    pub fn settle(&mut self, c: &FileChanges) {
        let upto = c.upto;
        self.changes.retain(|_, (_, g)| *g > upto);
    }
}

impl Deref for FileTable {
    type Target = [FileRow];
    fn deref(&self) -> &[FileRow] {
        &self.rows
    }
}

impl<'a> IntoIterator for &'a FileTable {
    type Item = &'a FileRow;
    type IntoIter = std::slice::Iter<'a, FileRow>;
    fn into_iter(self) -> Self::IntoIter {
        self.rows.iter()
    }
}

impl Serialize for FileTable {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(self.rows.iter())
    }
}

impl<'de> Deserialize<'de> for FileTable {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(FileTable::from_rows(Vec::<FileRow>::deserialize(d)?))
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

    fn row(id: i64) -> FileRow {
        FileRow { id, name: format!("f{id}"), ..Default::default() }
    }

    #[test]
    fn edits_are_recorded_and_settled() {
        let mut t = FileTable::from_persisted((1..=5).map(row).collect());
        assert!(!t.has_changes());
        t.get_mut(3).unwrap().missing = true;
        let c = t.pending();
        assert_eq!(c.upserts, vec![3]);
        t.settle(&c);
        assert!(!t.has_changes());
    }

    #[test]
    fn an_edit_during_a_write_stays_pending() {
        let mut t = FileTable::from_persisted(vec![row(1)]);
        t.get_mut(1).unwrap().size = 1;
        let c = t.pending();
        t.get_mut(1).unwrap().size = 2; // after capture
        t.settle(&c);
        assert_eq!(t.pending().upserts, vec![1]);
    }

    #[test]
    fn a_dropped_write_loses_nothing() {
        let mut t = FileTable::new();
        t.push(row(1));
        let _ = t.pending();
        assert_eq!(t.pending().upserts, vec![1]);
    }

    #[test]
    fn remove_then_readd_is_an_upsert() {
        let mut t = FileTable::from_persisted(vec![row(1), row(2)]);
        t.remove_ids(&HashSet::from([1]));
        assert_eq!(t.pending().removes, vec![1]);
        t.push(row(1));
        let c = t.pending();
        assert_eq!((c.upserts, c.removes), (vec![1], vec![]));
        assert_eq!(t.get(2).unwrap().id, 2);
        assert_eq!(t.index_of(1), Some(1));
    }

    #[test]
    fn index_survives_retain_and_ids_are_unique() {
        let mut t = FileTable::from_rows((1..=10).map(row).collect());
        t.retain(|r| r.id % 2 == 0);
        assert_eq!(t.len(), 5);
        for id in [2, 4, 6, 8, 10] {
            assert_eq!(t.get(id).unwrap().id, id);
        }
        assert!(t.get(3).is_none());
        t.push(row(4)); // same id replaces, never duplicates
        assert_eq!(t.len(), 5);
        assert_eq!(t.max_id(), 10);
    }

    #[test]
    fn update_where_marks_only_selected_rows() {
        let mut t = FileTable::from_persisted((1..=100).map(row).collect());
        let n = t.update_where(|r| r.id > 95, |r| r.missing = true);
        assert_eq!(n, 5);
        assert_eq!(t.pending().upserts, vec![96, 97, 98, 99, 100]);
    }

    #[test]
    fn replace_at_with_a_new_id() {
        let mut t = FileTable::from_persisted(vec![row(1), row(2)]);
        t.replace_at(0, row(7));
        assert!(t.get(1).is_none());
        assert_eq!(t.get(7).unwrap().id, 7);
        let c = t.pending();
        assert_eq!((c.upserts, c.removes), (vec![7], vec![1]));
    }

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
