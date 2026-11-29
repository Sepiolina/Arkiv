# Proposal: catalog storage

**Status:** option B was chosen. **Phase 1 is implemented** (SQLCipher-backed catalog, encrypted at rest, incremental writes; `docs/STATE.md` §2e). **Phase 2, step 1 is implemented** (change tracking at the mutation sites, so a save is O(changed rows); O(1) id lookups; `docs/STATE.md` §2f). Still open: step 2, SQL-side queries and dropping the in-memory working set. The measurements below are of the original JSON catalog.

## Phase 2, step 2: when and how

At 300k files, browse is 17–37 ms, search 20–140 ms and stats ~17 ms from memory; an indexed SQLite query would not be faster for substring name search (`LIKE '%x%'` cannot use an index) and adds disk reads. The remaining reason to do it is **RAM** (the working set is a few hundred MB at 300k files) and **cold start** (~350 ms, linear). Recommended trigger: catalogs beyond ~1–2 million files.

Because every mutation now goes through `FileTable` / `OpLog` methods, the path is narrower than it was:
1. Move the read paths (`browse_files`, `search_files`, `find_duplicates`, `calculate_stats`, tag counts) to SQL on the existing indexes (`files_volume_parent`, `files_size`, `files_hash`, `file_tags_tag`); add an FTS5 table if name search must stay fast.
2. Make `FileTable` a write-through cache (or replace it with prepared statements) behind the same method names, so `organize.rs`, `scan.rs`, `tags.rs`, `verify.rs` and `volume.rs` keep compiling unchanged.
3. Keep `perf.rs` as the gate.

## Measured today (release build, 300,000 synthetic files, 1 vCPU)

| Operation | Time |
| :--- | ---: |
| Catalog file size on disk | ~102 MB |
| Cold start (read + parse JSON) | ~400 ms |
| Background write (serialise + fsync) | ~320 ms |
| Browse a folder | 18–21 ms |
| Search, page 1 | 35 ms |
| Search all, sorted by size | 138 ms |
| Stats | 16 ms |
| Tag 1,000 files (UI-visible part) | 8 ms |

Reproduce: `cargo test --release -p arkiv-core --test perf -- --ignored --nocapture`

**Reads are fast** because the whole catalog is an in-memory `Vec<FileRow>`. The weaknesses are elsewhere:

1. **Every change rewrites the whole file.** Tagging one file at 300k rows writes ~100 MB. Writes are debounced (400 ms) and atomic (temp file + rename), so this is safe but wasteful, and it grows linearly with the catalog.
2. **Crash window.** Up to ~400 ms of changes can be lost on a hard crash or power loss.
3. **Memory.** The entire catalog lives in RAM (hundreds of MB at 300k files, in-memory structs are larger than JSON).
4. **Startup.** Cold start grows linearly. 400 ms is fine; 2M files would be ~3 s.
5. **Queries are linear scans.** Fine at 300k; at several million, sorted search and duplicate grouping will cross the 1 s mark.

## Options

### A. Keep JSON, harden it (cheapest)
Keep the in-memory model. Add: rolling backup (`arkiv_store.json.bak`), write-ahead journal for the last few operations, optional zstd compression of the file.
- Pros: no migration, no API change, small diff.
- Cons: does not fix write amplification or memory; just narrows the crash window.

### B. SQLite (recommended long-term)
Use `rusqlite` with the `bundled` feature (no system dependency, works on Windows/macOS/Linux and in a portable USB layout), WAL mode.

Proposed schema:

```sql
CREATE TABLE drives  (id INTEGER PRIMARY KEY, uuid TEXT, label TEXT, mount_path TEXT);
CREATE TABLE roots   (id INTEGER PRIMARY KEY, volume_id INTEGER, rel_path TEXT, alias TEXT);
CREATE TABLE files   (id INTEGER PRIMARY KEY, volume_id INTEGER NOT NULL, rel_path TEXT NOT NULL,
                      parent_path TEXT NOT NULL, name TEXT NOT NULL, ext TEXT, kind TEXT,
                      size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL, content_hash TEXT,
                      missing INTEGER NOT NULL DEFAULT 0, UNIQUE(volume_id, rel_path));
CREATE INDEX files_parent ON files(volume_id, parent_path);
CREATE INDEX files_size   ON files(size);
CREATE INDEX files_hash   ON files(content_hash) WHERE content_hash IS NOT NULL;
CREATE TABLE tags      (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT, color TEXT);
CREATE TABLE file_tags (file_id INTEGER, tag_id INTEGER, PRIMARY KEY(file_id, tag_id)) WITHOUT ROWID;
CREATE INDEX file_tags_tag ON file_tags(tag_id);
CREATE TABLE batches (batch TEXT PRIMARY KEY, ts INTEGER, action TEXT, undone INTEGER);
CREATE TABLE op_log  (id INTEGER PRIMARY KEY, batch TEXT, file_id INTEGER, original_path TEXT, new_path TEXT, snapshot TEXT);
```

- Pros: incremental, transactional writes (tag 1 file = write a few pages, not 100 MB); crash-safe by design; no full-catalog RAM copy; indexed folder browse, size/hash lookups and `GROUP BY content_hash` for duplicates; `file_tags` makes "files with tag X" an index lookup instead of scanning `tagIds` vectors.
- Cons: a real migration. `query.rs` (~31 KB), `organize.rs`, `tags.rs`, `scan.rs`, `verify.rs`, `volume.rs` all read or mutate `Store` directly through `with_store` / `with_store_mut`, and `store.rs` owns the global state. The 300k-row perf test must keep passing.
- Risk: FTS-style name search would need either `LIKE` (fine to a few hundred thousand) or an FTS5 table (extra size).

### C. Embedded KV store (sled / redb)
Transactional and pure Rust, but you would hand-build every index and query. SQLite gives the same durability with far less custom code. Not recommended here.

### D. Per-volume JSON shards
Split one file per drive/root so a change rewrites only that shard. Cheap and fits the "USB stick" model, but still whole-shard rewrites and still all in RAM. A reasonable stop-gap if A is not enough.

## Recommendation

1. **Now:** keep JSON (the numbers above are fine up to a few hundred thousand files). Do **A** (backup + journal) if crash loss matters.
2. **If catalogs grow past ~500k files, or you want zero-loss durability:** move to **B**.

## Suggested migration path for B (when you decide)

1. Introduce a `Catalog` trait with the ~25 operations the other modules actually need; implement it over the existing `Store` first (no behaviour change, all current tests keep passing).
2. Add `SqliteCatalog` behind the same trait; run the existing tests and `perf.rs` against both.
3. On first launch with a SQLite build: if `arkiv_store.json` exists, import it in one transaction, then rename it to `arkiv_store.migrated.json` (never delete it).
4. Remove the old implementation after one release.

The JSON export/import already in Settings stays useful as a portable backup format.
