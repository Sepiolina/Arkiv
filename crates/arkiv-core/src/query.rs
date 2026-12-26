use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rusqlite::types::Value;
use rusqlite::params_from_iter;

use crate::find::Query;
use crate::persist::{kind_from, kind_str};
use crate::store::{with_store, with_store_mut, Store};
use crate::system_files::SystemFiles;
use crate::table::{file_from_row, FILE_COLS};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Image,
    Video,
    Audio,
    Pdf,
    Doc,
    Archive,
    Code,
    Other,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRow {
    pub id: i64,
    pub volume_id: i64,
    /// Path relative to the volume mount, `/`-separated.
    pub rel_path: String,
    pub parent_path: String,
    pub name: String,
    pub ext: Option<String>,
    pub size: u64,
    pub mtime_ns: i64,
    pub kind: Option<Kind>,
    pub has_thumb: bool,
    pub missing: bool,
    pub offline: bool,
    #[serde(default)]
    pub root_id: i64,
    /// Absolute location on disk.
    #[serde(default)]
    pub abs_path: String,
    /// BLAKE3 of the content (computed lazily for duplicates / verification).
    #[serde(default)]
    pub content_hash: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub name: String,
    /// Volume-relative path of the folder.
    pub path: String,
    /// Files anywhere below this folder.
    pub file_count: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePage {
    pub rows: Vec<FileRow>,
    pub cursor: Option<String>,
    /// Total matching rows (all pages).
    #[serde(default)]
    pub total: u64,
    /// Total bytes of all matching rows (all pages).
    #[serde(default)]
    pub total_bytes: u64,
    /// Immediate sub-folders (browse only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folders: Option<Vec<FolderEntry>>,
    /// Nothing fits what was typed; these almost do (search only).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub close: bool,
}

/// A folder whose own name fits what was typed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderHit {
    pub volume_id: i64,
    pub name: String,
    pub path: String,
    pub file_count: u64,
}

/// The few best hits, for the quick search (Ctrl+K).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickFind {
    pub files: Vec<FileRow>,
    pub folders: Vec<FolderHit>,
    pub total: u64,
    pub close: bool,
}

/// Rows per page sent to the UI. Large catalogs are streamed page by page
/// instead of serialising hundreds of thousands of rows at once.
pub const PAGE_SIZE: usize = 1000;

fn parse_cursor(c: Option<&str>) -> usize {
    c.and_then(|s| s.trim().parse::<usize>().ok()).unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Filters {
    pub kind: Option<Kind>,
    pub ext: Option<String>,
    pub min_size: Option<u64>,
    pub max_size: Option<u64>,
    /// Epoch milliseconds.
    pub modified_after: Option<i64>,
    pub tag_id: Option<i64>,
    pub tag_ids: Option<Vec<i64>>,
    /// "any" (default) or "all"
    pub tag_mode: Option<String>,
    /// Only files without any tag.
    pub untagged: Option<bool>,
    pub volume_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DupGroup {
    pub hash: String,
    pub size: u64,
    pub count: u32,
    pub wasted: u64,
    pub files: Vec<FileRow>,
    /// Those of `files` that belong to the system or a program rather than to
    /// the person (see [`crate::system_files`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub system_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DupProgress {
    /// "scanning" | "metadata" | "fingerprinting" | "hashing" | "finalizing" | "cancelled" | "done"
    pub phase: String,
    pub done: u64,
    pub total: u64,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub cached_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DupPage {
    pub groups: Vec<DupGroup>,
    pub cursor: Option<String>,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(default)]
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KindStat {
    pub kind: Kind,
    pub count: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total_files: u64,
    pub total_bytes: u64,
    pub by_kind: Vec<KindStat>,
    pub largest: Vec<FileRow>,
    /// The largest files without those of the system and of programs.
    #[serde(default)]
    pub largest_own: Vec<FileRow>,
}

pub fn determine_kind(ext: &str) -> Kind {
    match ext.to_lowercase().as_str() {
        "jpg" | "jpeg" | "jfif" | "png" | "apng" | "gif" | "webp" | "svg" | "bmp" | "avif" | "ico" | "heic"
        | "heif" | "tif" | "tiff" | "raw" | "cr2" | "cr3" | "nef" | "arw" | "dng" | "orf" | "rw2" | "raf" => Kind::Image,
        "pdf" => Kind::Pdf,
        "doc" | "docx" | "txt" | "md" | "rtf" | "odt" | "ods" | "odp" | "xls" | "xlsx" | "csv"
        | "ppt" | "pptx" | "pages" | "numbers" | "key" | "epub" => Kind::Doc,
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "m4v" | "flv" | "wmv" | "mpg" | "mpeg"
        | "3gp" | "m2ts" | "mts" => Kind::Video,
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "wma" | "opus" | "aiff" => Kind::Audio,
        "zip" | "tar" | "gz" | "tgz" | "7z" | "rar" | "zst" | "arkiv" | "bz2" | "xz" | "iso" => {
            Kind::Archive
        }
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "json" | "html" | "htm"
        | "css" | "scss" | "toml" | "yaml" | "yml" | "xml" | "c" | "cc" | "cpp" | "h" | "hpp"
        | "cs" | "java" | "kt" | "swift" | "go" | "rb" | "php" | "sh" | "ps1" | "bat"
        | "sql" | "lua" | "dart" | "vue" | "svelte" => Kind::Code,
        _ => Kind::Other,
    }
}

/// Snapshot of the catalog (used by the CLI and diagnostics).
pub fn get_catalog_files() -> Vec<FileRow> {
    with_store(|s| s.files.all())
}

/// Kept for API compatibility: inserts/updates rows keyed by absolute path.
pub fn add_scanned_files_to_catalog(new_files: Vec<FileRow>) {
    with_store_mut(|s| {
        // One pass over the catalog finds the rows these paths already have.
        let wanted: std::collections::HashSet<&str> = new_files.iter().map(|f| f.abs_path.as_str()).collect();
        let mut existing: HashMap<String, (i64, Vec<i64>)> = HashMap::new();
        s.files.for_each(|f| {
            if wanted.contains(f.abs_path.as_str()) {
                existing.entry(f.abs_path.clone()).or_insert((f.id, f.tag_ids.clone()));
            }
        });
        drop(wanted);
        for mut nf in new_files {
            if let Some((id, tags)) = existing.get(&nf.abs_path).cloned() {
                nf.id = id;
                nf.tag_ids = tags;
                s.files.replace(nf);
            } else {
                nf.id = s.alloc_file_id();
                s.files.push(nf);
            }
        }
    });
}

/// Map volume id -> is its mount currently reachable.
pub(crate) fn online_volumes() -> HashMap<i64, bool> {
    with_store(|s| {
        s.drives
            .iter()
            .map(|d| {
                let online = d
                    .mount_path
                    .as_deref()
                    .map(|m| Path::new(m).is_dir())
                    .unwrap_or(false);
                (d.id, online)
            })
            .collect()
    })
}

pub(crate) fn decorate(mut f: FileRow, online: &HashMap<i64, bool>) -> FileRow {
    f.offline = !online.get(&f.volume_id).copied().unwrap_or(false);
    f.has_thumb = crate::preview::may_have_thumb(&f.name);
    f
}

/// Parses "key" or "key:asc|desc". Without a direction, sizes and dates sort
/// largest/newest first and everything else A→Z.
fn parse_sort(sort: &str) -> (&str, bool) {
    let (key, dir) = match sort.split_once(':') {
        Some((k, d)) => (k.trim(), Some(d.trim())),
        None => (sort.trim(), None),
    };
    let default_desc = matches!(key, "size" | "mtime" | "modified");
    let desc = match dir {
        Some("desc") => true,
        Some("asc") => false,
        _ => default_desc,
    };
    (key, desc)
}

fn kind_rank(k: Option<Kind>) -> u8 {
    k.map(|k| k as u8).unwrap_or(u8::MAX)
}

pub fn sort_refs(rows: &mut [&FileRow], sort: &str) {
    let (key, desc) = parse_sort(sort);
    let by_name = |a: &FileRow, b: &FileRow| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.abs_path.cmp(&b.abs_path))
    };
    rows.sort_by(|a, b| {
        let primary = match key {
            "size" => a.size.cmp(&b.size),
            "mtime" | "modified" => a.mtime_ns.cmp(&b.mtime_ns),
            "kind" => kind_rank(a.kind).cmp(&kind_rank(b.kind)),
            "ext" => a
                .ext
                .as_deref()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b.ext.as_deref().unwrap_or("").to_lowercase()),
            _ => std::cmp::Ordering::Equal,
        };
        let ord = primary.then_with(|| by_name(a, b));
        if desc { ord.reverse() } else { ord }
    });
}

pub fn sort_rows(rows: &mut Vec<FileRow>, sort: &str) {
    let mut refs: Vec<&FileRow> = rows.iter().collect();
    sort_refs(&mut refs, sort);
    let sorted: Vec<FileRow> = refs.into_iter().cloned().collect();
    *rows = sorted;
}

/// SQL `ORDER BY` with the same order as [`sort_refs`]: the sort key, then
/// Unicode-lowercased name, then absolute path (`desc` reverses these three),
/// then id.
fn order_by(sort: &str) -> String {
    let (key, desc) = parse_sort(sort);
    let d = if desc { " DESC" } else { "" };
    let primary = match key {
        "size" => Some("files.size".to_string()),
        "mtime" | "modified" => Some("files.mtime_ns".to_string()),
        // Same rank as `Kind as u8`; unknown/none last.
        "kind" => Some(
            "CASE files.kind WHEN 'image' THEN 0 WHEN 'video' THEN 1 WHEN 'audio' THEN 2 WHEN 'pdf' THEN 3 \
             WHEN 'doc' THEN 4 WHEN 'archive' THEN 5 WHEN 'code' THEN 6 WHEN 'other' THEN 7 ELSE 255 END"
                .to_string(),
        ),
        "ext" => Some("ulower(ifnull(files.ext, ''))".to_string()),
        _ => None,
    };
    let mut parts = Vec::new();
    if let Some(p) = primary {
        parts.push(format!("{}{}", p, d));
    }
    parts.push(format!("ulower(files.name){}", d));
    parts.push(format!("files.abs_path{}", d));
    // Full ties keep insertion (id) order in both directions, as the stable
    // in-memory sort did; it also makes OFFSET paging deterministic.
    parts.push("files.id".to_string());
    parts.join(", ")
}

/// One page of rows matching `cond` plus the totals over all pages.
fn query_page(
    s: &Store,
    cond: &str,
    args: &[Value],
    order: &str,
    limit: usize,
    start: usize,
    online: &HashMap<i64, bool>,
) -> (Vec<FileRow>, Option<String>, u64, u64) {
    let conn = s.files.conn();
    // Text matching is the one expensive filter: then a single pass with
    // window aggregates (totals over every match before LIMIT) evaluates it
    // once instead of twice. For cheap conditions that would force every row
    // to be materialized, so the totals come from their own (index-only)
    // query and the page read can stop after LIMIT rows of an index.
    let single_pass = cond.contains("_match(");
    let totals_cols = if single_pass { ", count(*) OVER (), ifnull(sum(files.size) OVER (), 0)" } else { ", 0, 0" };
    let sql = format!(
        "SELECT {}{} FROM files WHERE {} ORDER BY {} LIMIT {} OFFSET {}",
        FILE_COLS,
        totals_cols,
        cond,
        order,
        limit,
        start
    );
    let mut totals: Option<(i64, i64)> = None;
    let rows: Vec<FileRow> = conn
        .prepare_cached(&sql)
        .and_then(|mut st| {
            st.query_map(params_from_iter(args.iter()), |r| {
                Ok((file_from_row(r)?, r.get::<_, i64>(16)?, r.get::<_, i64>(17)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()
        })
        .unwrap_or_else(|e| {
            eprintln!("[arkiv] query failed: {}", e);
            Vec::new()
        })
        .into_iter()
        .map(|(f, n, b)| {
            if single_pass {
                totals.get_or_insert((n, b));
            }
            decorate(f, online)
        })
        .collect();
    let (total, total_bytes) = match totals {
        Some(t) => t,
        // Cheap condition, or past the last page: totals from their own query.
        None => conn
            .prepare_cached(&format!("SELECT count(*), ifnull(sum(files.size), 0) FROM files WHERE {}", cond))
            .and_then(|mut st| st.query_row(params_from_iter(args.iter()), |r| Ok((r.get(0)?, r.get(1)?))))
            .unwrap_or((0, 0)),
    };
    let end = start + rows.len();
    let next = if end < total as usize { Some(end.to_string()) } else { None };
    (rows, next, total as u64, total_bytes as u64)
}

/// Files directly inside `path` (volume-relative) plus a summary of its
/// immediate sub-folders. `volume_id` may also be a root id (older frontends).
pub fn browse_files(volume_id: i64, path: &str, sort: &str, cursor: Option<&str>) -> FilePage {
    let norm_path = path.trim().replace('\\', "/").trim_matches('/').to_string();
    let prefix = if norm_path.is_empty() { String::new() } else { format!("{}/", norm_path) };
    let online = online_volumes();

    with_store(|s| {
        // Which volume to show (0 = all).
        let vol: Option<i64> = if volume_id == 0 {
            None
        } else if s.drives.iter().any(|d| d.id == volume_id) {
            Some(volume_id)
        } else if let Some(r) = s.roots.iter().find(|r| r.id == volume_id) {
            Some(r.volume_id)
        } else {
            return FilePage { rows: Vec::new(), cursor: None, total: 0, total_bytes: 0, folders: Some(Vec::new()), close: false };
        };
        let vol_cond = match vol {
            Some(v) => format!("files.volume_id = {} AND ", v),
            None => String::new(),
        };

        // Files here: parent_path equals the folder, with or without stray
        // slashes (written so the (volume_id, parent_path) index is used).
        let n = Value::Text(norm_path.clone());
        let variants = vec![
            n.clone(),
            Value::Text(format!("/{}", norm_path)),
            Value::Text(format!("{}/", norm_path)),
            Value::Text(format!("/{}/", norm_path)),
        ];
        let here_cond = format!("{}files.parent_path IN (?1, ?2, ?3, ?4)", vol_cond);
        let (rows, next, total, total_bytes) = query_page(s, &here_cond, &variants, &order_by(sort), PAGE_SIZE, parse_cursor(cursor), &online);

        // Sub-folders: aggregate per distinct parent below this folder, then
        // fold into first path segments (as many rows as folders, not files).
        let mut folders: HashMap<String, (u64, u64)> = HashMap::new();
        let (sub_cond, sub_args): (String, Vec<Value>) = if norm_path.is_empty() {
            (format!("{}1", vol_cond), Vec::new())
        } else {
            // Index range: strings starting with "a/b/" lie in ["a/b/", "a/b0").
            let hi = format!("{}0", norm_path);
            (
                format!(
                    "{}((files.parent_path >= ?1 AND files.parent_path < ?2) OR (files.parent_path >= ?3 AND files.parent_path < ?4))",
                    vol_cond
                ),
                vec![
                    Value::Text(prefix.clone()),
                    Value::Text(hi.clone()),
                    Value::Text(format!("/{}", prefix)),
                    Value::Text(format!("/{}", hi)),
                ],
            )
        };
        let sql = format!(
            "SELECT files.parent_path, count(*), ifnull(sum(files.size), 0) FROM files WHERE {} GROUP BY files.parent_path",
            sub_cond
        );
        let res = s.files.conn().prepare_cached(&sql).and_then(|mut st| {
            let mut q = st.query(params_from_iter(sub_args.iter()))?;
            while let Some(r) = q.next()? {
                let raw: String = r.get(0)?;
                let count = r.get::<_, i64>(1)? as u64;
                let bytes = r.get::<_, i64>(2)? as u64;
                let parent = raw.trim_matches('/');
                if parent == norm_path || !(norm_path.is_empty() || parent.starts_with(&prefix)) {
                    continue;
                }
                let rest = if norm_path.is_empty() { parent } else { &parent[prefix.len()..] };
                let first = rest.split('/').next().unwrap_or("");
                if !first.is_empty() {
                    let e = folders.entry(first.to_string()).or_insert((0, 0));
                    e.0 += count;
                    e.1 += bytes;
                }
            }
            Ok(())
        });
        if let Err(e) = res {
            eprintln!("[arkiv] folder summary failed: {}", e);
        }

        let mut folder_list: Vec<FolderEntry> = folders
            .into_iter()
            .map(|(name, (count, bytes))| FolderEntry {
                path: format!("{}{}", prefix, name),
                name,
                file_count: count,
                total_bytes: bytes,
            })
            .collect();
        folder_list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

        FilePage { rows, cursor: next, total, total_bytes, folders: Some(folder_list), close: false }
    })
}

/// SQL condition (and its parameters) equivalent to the search filters. The
/// text, if any, is always parameter 1. `close` accepts typing mistakes.
fn search_condition(text: &str, filters: &Filters, close: bool) -> (String, Vec<Value>) {
    let mut conds: Vec<String> = Vec::new();
    let mut args: Vec<Value> = Vec::new();
    let arg = |v: Value, args: &mut Vec<Value>| {
        args.push(v);
        format!("?{}", args.len())
    };

    if !Query::parse(text).is_empty() {
        let p = arg(Value::Text(text.to_string()), &mut args);
        conds.push(if close {
            format!("near_match(files.name, files.rel_path, {p}) IS NOT NULL")
        } else {
            format!("text_match(files.name, files.rel_path, {p})")
        });
    }
    if let Some(k) = filters.kind {
        let p = arg(Value::Text(kind_str(Some(k)).unwrap_or("other").into()), &mut args);
        conds.push(format!("files.kind = {p}"));
    }
    if let Some(e) = filters.ext.as_ref().map(|e| e.trim().trim_start_matches('.').to_lowercase()) {
        if !e.is_empty() {
            let p = arg(Value::Text(e), &mut args);
            conds.push(format!("ulower(files.ext) = {p}"));
        }
    }
    if let Some(min) = filters.min_size {
        let p = arg(Value::Integer(min.min(i64::MAX as u64) as i64), &mut args);
        conds.push(format!("files.size >= {p}"));
    }
    if let Some(max) = filters.max_size {
        let p = arg(Value::Integer(max.min(i64::MAX as u64) as i64), &mut args);
        conds.push(format!("files.size <= {p}"));
    }
    if let Some(after) = filters.modified_after.map(|ms| ms.saturating_mul(1_000_000)) {
        let p = arg(Value::Integer(after), &mut args);
        conds.push(format!("files.mtime_ns >= {p}"));
    }
    if let Some(v) = filters.volume_id {
        let p = arg(Value::Integer(v), &mut args);
        conds.push(format!("files.volume_id = {p}"));
    }
    if filters.untagged.unwrap_or(false) {
        conds.push("NOT EXISTS (SELECT 1 FROM file_tags t WHERE t.file_id = files.id)".into());
    }
    let mut tag_ids: Vec<i64> = filters.tag_ids.clone().unwrap_or_default();
    if tag_ids.is_empty() {
        if let Some(t) = filters.tag_id {
            tag_ids.push(t);
        }
    }
    if !tag_ids.is_empty() {
        tag_ids.sort_unstable();
        tag_ids.dedup();
        let list = tag_ids.iter().map(|t| t.to_string()).collect::<Vec<_>>().join(",");
        if filters.tag_mode.as_deref() == Some("all") {
            conds.push(format!(
                "(SELECT count(DISTINCT t.tag_id) FROM file_tags t WHERE t.file_id = files.id AND t.tag_id IN ({})) = {}",
                list,
                tag_ids.len()
            ));
        } else {
            conds.push(format!(
                "EXISTS (SELECT 1 FROM file_tags t WHERE t.file_id = files.id AND t.tag_id IN ({}))",
                list
            ));
        }
    }
    if conds.is_empty() {
        ("1".into(), args)
    } else {
        (conds.join(" AND "), args)
    }
}

/// Search the catalog. `sort` is one of the usual orders or "best" (what fits
/// the text best comes first). If nothing fits, the page holds what almost does
/// and says so (`close`).
pub fn search_files(text: &str, filters: &Filters, sort: &str, cursor: Option<&str>) -> FilePage {
    search_some(text, filters, sort, cursor, PAGE_SIZE)
}

/// Marks the cursor of a page of close matches.
const CLOSE: char = '~';

fn search_some(text: &str, filters: &Filters, sort: &str, cursor: Option<&str>, limit: usize) -> FilePage {
    let online = online_volumes();
    let query = Query::parse(text);
    let look = |close: bool, start: usize| {
        let (cond, args) = search_condition(text, filters, close);
        let order = match parse_sort(sort).0 {
            "best" if query.is_empty() => order_by("name"),
            "best" if close => format!("near_match(files.name, files.rel_path, ?1), {}", order_by("name")),
            "best" => format!("match_rank(files.name, ?1), {}", order_by("name")),
            _ => order_by(sort),
        };
        with_store(|s| {
            let (rows, next, total, total_bytes) = query_page(s, &cond, &args, &order, limit, start, &online);
            let cursor = next.map(|c| if close { format!("{CLOSE}{c}") } else { c });
            FilePage { rows, cursor, total, total_bytes, folders: None, close }
        })
    };
    if let Some(c) = cursor.and_then(|c| c.trim().strip_prefix(CLOSE)) {
        return look(true, parse_cursor(Some(c)));
    }
    let page = look(false, parse_cursor(cursor));
    if page.total > 0 || cursor.is_some() || !query.can_be_near() {
        return page;
    }
    let near = look(true, 0);
    if near.total > 0 { near } else { page }
}

/// Folders whose own name fits the text, best first, then the fullest.
pub fn search_folders(text: &str, volume_id: Option<i64>, limit: usize) -> Vec<FolderHit> {
    let query = Query::parse(text);
    if query.is_empty() {
        return Vec::new();
    }
    let vol = volume_id.map(|v| format!("WHERE volume_id = {v}")).unwrap_or_default();
    let mut found: HashMap<(i64, String), u64> = HashMap::new();
    with_store(|s| {
        // One row per folder with files in it, straight from the index.
        let sql = format!("SELECT volume_id, parent_path, count(*) FROM files {vol} GROUP BY volume_id, parent_path");
        let res = s.files.conn().prepare_cached(&sql).and_then(|mut st| {
            let mut q = st.query([])?;
            while let Some(r) = q.next()? {
                let vol: i64 = r.get(0)?;
                let path = r.get_ref(1)?.as_str().unwrap_or("").trim_matches('/');
                let count = r.get::<_, i64>(2)? as u64;
                // The folder itself and those around it.
                let mut cur = Some(path).filter(|p| !p.is_empty());
                while let Some(p) = cur {
                    let cut = p.rfind('/');
                    let name = cut.map_or(p, |i| &p[i + 1..]);
                    if query.matches(name, name) {
                        *found.entry((vol, p.to_string())).or_insert(0) += count;
                    }
                    cur = cut.map(|i| &p[..i]);
                }
            }
            Ok(())
        });
        if let Err(e) = res {
            eprintln!("[arkiv] folder search failed: {}", e);
        }
    });
    let mut hits: Vec<(i64, FolderHit)> = found
        .into_iter()
        .map(|((volume_id, path), file_count)| {
            let name = path.rsplit('/').next().unwrap_or("").to_string();
            (query.rank(&name), FolderHit { volume_id, name, path, file_count })
        })
        .collect();
    hits.sort_by(|(ra, a), (rb, b)| {
        ra.cmp(rb).then(b.file_count.cmp(&a.file_count)).then_with(|| (a.volume_id, &a.path).cmp(&(b.volume_id, &b.path)))
    });
    hits.truncate(limit);
    hits.into_iter().map(|(_, h)| h).collect()
}

/// The few best files and folders.
pub fn quick_find(text: &str) -> QuickFind {
    if Query::parse(text).is_empty() {
        return QuickFind::default();
    }
    let page = search_some(text, &Filters::default(), "best", None, 7);
    QuickFind { files: page.rows, total: page.total, close: page.close, folders: search_folders(text, None, 3) }
}

const PARTIAL_BLOCK: u64 = 64 * 1024;
const DUP_PROGRESS_INTERVAL: Duration = Duration::from_millis(80);

/// Cheap fingerprint: first + last 64 KiB, reusing a caller-owned buffer.
/// Used to rule out most non-duplicates before paying for a full content hash.
fn partial_hash_with_buf(path: &Path, size: u64, buf: &mut [u8]) -> std::io::Result<String> {
    let mut f = fs::File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let n = f.read(buf)?;
    hasher.update(&buf[..n]);
    if size > PARTIAL_BLOCK * 2 {
        f.seek(SeekFrom::End(-(PARTIAL_BLOCK as i64)))?;
        let n = f.read(buf)?;
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

#[derive(Clone)]
struct DupCandidate {
    id: i64,
    abs: PathBuf,
    size: u64,
    mtime: i64,
    hash: Option<String>,
}

fn emit_dup_progress(
    throttle: &Mutex<(Instant, &mut (dyn FnMut(DupProgress) + Send))>,
    force: bool,
    progress: DupProgress,
) {
    let mut guard = throttle.lock().unwrap_or_else(|e| e.into_inner());
    if force || guard.0.elapsed() >= DUP_PROGRESS_INTERVAL {
        guard.0 = Instant::now();
        (guard.1)(progress);
    }
}

/// Finds files with identical content (same size *and* same BLAKE3 hash).
///
/// Only files that share a size are read; large files are first narrowed in
/// parallel by a partial fingerprint, and remaining uncached candidates are
/// hashed in parallel with reusable 1 MiB buffers. Computed hashes are batch-
/// cached in SQLite in a single transaction (even when cancelled).
///
/// All groups are returned in one page (`cursor` is always `None`). This is
/// deliberate: the Duplicates view computes the wasted-space total, the text
/// filter and its alternative sort orders over the full list, which would be
/// silently wrong over a partial page. The parameter is kept for API stability.
pub fn find_duplicates(_cursor: Option<&str>) -> DupPage {
    find_duplicates_with_progress(&AtomicBool::new(false), |_| {})
}

/// Same as [`find_duplicates`], with cooperative cancellation and live progress.
pub fn find_duplicates_with_progress(
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(DupProgress) + Send,
) -> DupPage {
    let started = Instant::now();
    let elapsed_ms = || started.elapsed().as_millis().min(u64::MAX as u128) as u64;
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 6);

    let online = online_volumes();
    let throttle = Mutex::new((
        Instant::now() - DUP_PROGRESS_INTERVAL,
        &mut on_progress as &mut (dyn FnMut(DupProgress) + Send),
    ));

    emit_dup_progress(
        &throttle,
        true,
        DupProgress {
            phase: "scanning".into(),
            done: 0,
            total: 0,
            bytes_done: 0,
            bytes_total: 0,
            cached_count: 0,
        },
    );

    if cancel.load(Ordering::Relaxed) {
        emit_dup_progress(
            &throttle,
            true,
            DupProgress {
                phase: "cancelled".into(),
                done: 0,
                total: 0,
                bytes_done: 0,
                bytes_total: 0,
                cached_count: 0,
            },
        );
        return DupPage { groups: Vec::new(), cursor: None, cancelled: true, duration_ms: elapsed_ms() };
    }

    // Files on reachable volumes whose size is shared by at least one other
    // such file (GROUP BY on the size index; only these are ever read).
    let online_ids: Vec<String> =
        online.iter().filter(|(_, on)| **on).map(|(id, _)| id.to_string()).collect();
    let candidates: Vec<DupCandidate> = if online_ids.is_empty() {
        Vec::new()
    } else {
        let vols = online_ids.join(",");
        let base = format!("files.size > 0 AND files.missing = 0 AND files.volume_id IN ({})", vols);
        let sql = format!(
            "SELECT files.id, files.abs_path, files.size, files.mtime_ns, files.content_hash FROM files
             WHERE {base} AND files.size IN (SELECT files.size FROM files WHERE {base} GROUP BY files.size HAVING count(*) > 1)"
        );
        with_store(|s| {
            s.files
                .conn()
                .prepare(&sql)
                .and_then(|mut st| {
                    st.query_map([], |r| {
                        Ok(DupCandidate {
                            id: r.get(0)?,
                            abs: PathBuf::from(r.get::<_, String>(1)?),
                            size: r.get::<_, i64>(2)? as u64,
                            mtime: r.get(3)?,
                            hash: r.get(4)?,
                        })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()
                })
                .unwrap_or_else(|e| {
                    eprintln!("[arkiv] duplicate search failed: {}", e);
                    Vec::new()
                })
        })
    };

    if candidates.is_empty() {
        emit_dup_progress(
            &throttle,
            true,
            DupProgress {
                phase: "done".into(),
                done: 0,
                total: 0,
                bytes_done: 0,
                bytes_total: 0,
                cached_count: 0,
            },
        );
        return DupPage { groups: Vec::new(), cursor: None, cancelled: false, duration_ms: elapsed_ms() };
    }

    // Phase 2: verify metadata in parallel to drop vanished files and distrust
    // cached hashes of files whose modification timestamp changed.
    let meta_total = candidates.len() as u64;
    let meta_done = AtomicU64::new(0);
    let meta_idx = AtomicUsize::new(0);
    let meta_workers = workers.min(candidates.len().max(1));

    emit_dup_progress(
        &throttle,
        true,
        DupProgress {
            phase: "metadata".into(),
            done: 0,
            total: meta_total,
            bytes_done: 0,
            bytes_total: 0,
            cached_count: 0,
        },
    );

    let survivors: Vec<DupCandidate> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(meta_workers);
        for _ in 0..meta_workers {
            let candidates = &candidates;
            let meta_idx = &meta_idx;
            let meta_done = &meta_done;
            let throttle = &throttle;
            handles.push(scope.spawn(move || {
                let mut local = Vec::new();
                loop {
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    let i = meta_idx.fetch_add(1, Ordering::Relaxed);
                    if i >= candidates.len() {
                        break;
                    }
                    let mut c = candidates[i].clone();
                    if let Ok(meta) = fs::metadata(&c.abs) {
                        let mtime = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_nanos() as i64)
                            .unwrap_or(0);
                        if meta.len() == c.size {
                            if mtime != c.mtime {
                                c.hash = None;
                                c.mtime = mtime;
                            }
                            local.push(c);
                        }
                    }
                    let d = meta_done.fetch_add(1, Ordering::Relaxed) + 1;
                    if d == meta_total || d % 64 == 0 {
                        emit_dup_progress(
                            throttle,
                            false,
                            DupProgress {
                                phase: "metadata".into(),
                                done: d,
                                total: meta_total,
                                bytes_done: 0,
                                bytes_total: 0,
                                cached_count: 0,
                            },
                        );
                    }
                }
                local
            }));
        }
        let mut out = Vec::with_capacity(candidates.len());
        for h in handles {
            if let Ok(part) = h.join() {
                out.extend(part);
            }
        }
        out
    });

    if cancel.load(Ordering::Relaxed) {
        emit_dup_progress(
            &throttle,
            true,
            DupProgress {
                phase: "cancelled".into(),
                done: meta_done.load(Ordering::Relaxed),
                total: meta_total,
                bytes_done: 0,
                bytes_total: 0,
                cached_count: 0,
            },
        );
        return DupPage { groups: Vec::new(), cursor: None, cancelled: true, duration_ms: elapsed_ms() };
    }

    let mut by_size: HashMap<u64, Vec<DupCandidate>> = HashMap::new();
    for c in survivors {
        by_size.entry(c.size).or_default().push(c);
    }

    let mut by_hash: HashMap<(u64, String), Vec<i64>> = HashMap::new();
    let mut to_fingerprint: Vec<DupCandidate> = Vec::new();
    let mut to_hash: Vec<DupCandidate> = Vec::new();
    let mut cached_count: u64 = 0;

    for (size, group) in by_size {
        if group.len() < 2 {
            continue;
        }
        let uncached_count = group.iter().filter(|c| c.hash.is_none()).count();
        if uncached_count == 0 {
            // Every file in this size bucket already has a valid cached hash.
            cached_count += group.len() as u64;
            for c in group {
                by_hash.entry((size, c.hash.unwrap_or_default())).or_default().push(c.id);
            }
        } else if size <= PARTIAL_BLOCK * 2 {
            for c in group {
                if let Some(h) = c.hash {
                    cached_count += 1;
                    by_hash.entry((size, h)).or_default().push(c.id);
                } else {
                    to_hash.push(c);
                }
            }
        } else {
            // Large bucket with at least one uncached file: fingerprint all files
            // in the bucket so cached files can still match uncached ones without
            // re-reading cached files in full.
            to_fingerprint.extend(group);
        }
    }

    // Phase 3: parallel partial fingerprinting for large same-size buckets.
    if !to_fingerprint.is_empty() {
        to_fingerprint.sort_by(|a, b| a.abs.cmp(&b.abs));
        let fp_total = to_fingerprint.len() as u64;
        let fp_done = AtomicU64::new(0);
        let fp_idx = AtomicUsize::new(0);
        let fp_workers = workers.min(to_fingerprint.len().max(1));

        emit_dup_progress(
            &throttle,
            true,
            DupProgress {
                phase: "fingerprinting".into(),
                done: 0,
                total: fp_total,
                bytes_done: 0,
                bytes_total: 0,
                cached_count,
            },
        );

        let fp_results: Vec<(DupCandidate, Option<String>)> = std::thread::scope(|scope| {
            let mut handles = Vec::with_capacity(fp_workers);
            for _ in 0..fp_workers {
                let to_fingerprint = &to_fingerprint;
                let fp_idx = &fp_idx;
                let fp_done = &fp_done;
                let throttle = &throttle;
                handles.push(scope.spawn(move || {
                    let mut buf = vec![0u8; PARTIAL_BLOCK as usize];
                    let mut local = Vec::new();
                    loop {
                        if cancel.load(Ordering::Relaxed) {
                            break;
                        }
                        let i = fp_idx.fetch_add(1, Ordering::Relaxed);
                        if i >= to_fingerprint.len() {
                            break;
                        }
                        let c = to_fingerprint[i].clone();
                        let ph = partial_hash_with_buf(&c.abs, c.size, &mut buf).ok();
                        local.push((c, ph));
                        let d = fp_done.fetch_add(1, Ordering::Relaxed) + 1;
                        emit_dup_progress(
                            throttle,
                            false,
                            DupProgress {
                                phase: "fingerprinting".into(),
                                done: d,
                                total: fp_total,
                                bytes_done: 0,
                                bytes_total: 0,
                                cached_count,
                            },
                        );
                    }
                    local
                }));
            }
            let mut out = Vec::with_capacity(to_fingerprint.len());
            for h in handles {
                if let Ok(part) = h.join() {
                    out.extend(part);
                }
            }
            out
        });

        if cancel.load(Ordering::Relaxed) {
            emit_dup_progress(
                &throttle,
                true,
                DupProgress {
                    phase: "cancelled".into(),
                    done: fp_done.load(Ordering::Relaxed),
                    total: fp_total,
                    bytes_done: 0,
                    bytes_total: 0,
                    cached_count,
                },
            );
            return DupPage { groups: Vec::new(), cursor: None, cancelled: true, duration_ms: elapsed_ms() };
        }

        let mut fp_buckets: HashMap<(u64, String), Vec<DupCandidate>> = HashMap::new();
        for (c, ph) in fp_results {
            match ph {
                Some(p) => fp_buckets.entry((c.size, p)).or_default().push(c),
                None => {
                    // Preserve known cached duplicates even if partial read failed.
                    if let Some(h) = c.hash {
                        cached_count += 1;
                        by_hash.entry((c.size, h)).or_default().push(c.id);
                    }
                }
            }
        }

        for ((size, _), bucket) in fp_buckets {
            if bucket.len() > 1 {
                for c in bucket {
                    if let Some(h) = c.hash {
                        cached_count += 1;
                        by_hash.entry((size, h)).or_default().push(c.id);
                    } else {
                        to_hash.push(c);
                    }
                }
            } else if let Some(c) = bucket.into_iter().next() {
                // Singleton partial hash: uncached files cannot match anything.
                // Cached entries can safely be kept (singletons are filtered out later).
                if let Some(h) = c.hash {
                    cached_count += 1;
                    by_hash.entry((size, h)).or_default().push(c.id);
                }
            }
        }
    }

    // Phase 4: parallel full BLAKE3 hashing, largest files first (LPT scheduling)
    // to eliminate tail latency on giant media/archive files.
    to_hash.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.abs.cmp(&b.abs)));
    let hash_total = to_hash.len() as u64;
    let bytes_total: u64 = to_hash.iter().map(|c| c.size).sum();
    let hash_done = AtomicU64::new(0);
    let bytes_done = AtomicU64::new(0);
    let hash_idx = AtomicUsize::new(0);
    let mut new_hashes: Vec<(i64, u64, i64, String)> = Vec::new();

    if !to_hash.is_empty() {
        let hash_workers = workers.min(to_hash.len().max(1));
        emit_dup_progress(
            &throttle,
            true,
            DupProgress {
                phase: "hashing".into(),
                done: 0,
                total: hash_total,
                bytes_done: 0,
                bytes_total,
                cached_count,
            },
        );

        let hashed_parts: Vec<(DupCandidate, String)> = std::thread::scope(|scope| {
            let mut handles = Vec::with_capacity(hash_workers);
            for _ in 0..hash_workers {
                let to_hash = &to_hash;
                let hash_idx = &hash_idx;
                let hash_done = &hash_done;
                let bytes_done = &bytes_done;
                let throttle = &throttle;
                handles.push(scope.spawn(move || {
                    let mut buf = vec![0u8; 1 << 20];
                    let mut local = Vec::new();
                    loop {
                        if cancel.load(Ordering::Relaxed) {
                            break;
                        }
                        let i = hash_idx.fetch_add(1, Ordering::Relaxed);
                        if i >= to_hash.len() {
                            break;
                        }
                        let c = to_hash[i].clone();
                        match crate::verify::compute_file_blake3_with_buf(
                            &c.abs,
                            &mut buf,
                            cancel,
                            bytes_done,
                        ) {
                            Ok(Some(h)) => local.push((c, h)),
                            Ok(None) => break, // cancelled mid-file
                            Err(_) => {}
                        }
                        let d = hash_done.fetch_add(1, Ordering::Relaxed) + 1;
                        emit_dup_progress(
                            throttle,
                            false,
                            DupProgress {
                                phase: "hashing".into(),
                                done: d,
                                total: hash_total,
                                bytes_done: bytes_done.load(Ordering::Relaxed),
                                bytes_total,
                                cached_count,
                            },
                        );
                    }
                    local
                }));
            }
            let mut out = Vec::with_capacity(to_hash.len());
            for h in handles {
                if let Ok(part) = h.join() {
                    out.extend(part);
                }
            }
            out
        });

        for (c, h) in hashed_parts {
            new_hashes.push((c.id, c.size, c.mtime, h.clone()));
            by_hash.entry((c.size, h)).or_default().push(c.id);
        }
    }

    // Phase 5: batch-cache all computed hashes in a single SQL transaction,
    // even if cancelled, so resuming or re-running is near-instant.
    emit_dup_progress(
        &throttle,
        true,
        DupProgress {
            phase: "finalizing".into(),
            done: hash_done.load(Ordering::Relaxed),
            total: hash_total,
            bytes_done: bytes_done.load(Ordering::Relaxed),
            bytes_total,
            cached_count,
        },
    );

    if !new_hashes.is_empty() {
        with_store_mut(|s| {
            for (id, size, mtime, h) in &new_hashes {
                let sz = *size as i64;
                s.files.execute(
                    "UPDATE files SET content_hash = ?1 WHERE id = ?2 AND size = ?3 AND mtime_ns = ?4",
                    &[h, id, &sz, mtime],
                );
            }
        });
    }

    if cancel.load(Ordering::Relaxed) {
        emit_dup_progress(
            &throttle,
            true,
            DupProgress {
                phase: "cancelled".into(),
                done: hash_done.load(Ordering::Relaxed),
                total: hash_total,
                bytes_done: bytes_done.load(Ordering::Relaxed),
                bytes_total,
                cached_count,
            },
        );
        return DupPage { groups: Vec::new(), cursor: None, cancelled: true, duration_ms: elapsed_ms() };
    }

    let mut groups: Vec<DupGroup> = with_store(|s| {
        let wanted: Vec<i64> = by_hash.values().filter(|ids| ids.len() > 1).flatten().copied().collect();
        let idx: HashMap<i64, FileRow> = s.files.get_many(&wanted).into_iter().map(|f| (f.id, f)).collect();
        if idx.is_empty() {
            return Vec::new();
        }
        let system = SystemFiles::for_whole_catalog(s.files.conn()).ids_among(s.files.conn(), idx.values());
        by_hash
            .into_iter()
            .filter(|(_, ids)| ids.len() > 1)
            .map(|((size, hash), ids)| {
                let mut files: Vec<FileRow> = ids
                    .iter()
                    .filter_map(|id| idx.get(id).map(|f| decorate(f.clone(), &online)))
                    .collect();
                files.sort_by(|a, b| a.abs_path.cmp(&b.abs_path));
                let count = files.len() as u32;
                DupGroup {
                    hash,
                    size,
                    count,
                    wasted: size * (count as u64).saturating_sub(1),
                    system_ids: files.iter().map(|f| f.id).filter(|id| system.contains(id)).collect(),
                    files,
                }
            })
            .filter(|g| g.count > 1)
            .collect()
    });

    groups.sort_by(|a, b| b.wasted.cmp(&a.wasted).then_with(|| a.hash.cmp(&b.hash)));
    emit_dup_progress(
        &throttle,
        true,
        DupProgress {
            phase: "done".into(),
            done: hash_total,
            total: hash_total,
            bytes_done: bytes_total,
            bytes_total,
            cached_count,
        },
    );
    DupPage { groups, cursor: None, cancelled: false, duration_ms: elapsed_ms() }
}

/// How many of the largest files are listed.
const LARGEST: usize = 50;
/// The search for the largest files that are not system files reads this many
/// at a time, and gives up after this many pages (a drive full of system files).
const LARGEST_PAGE: usize = 200;
const LARGEST_PAGES: usize = 15;

pub fn calculate_stats() -> Stats {
    let online = online_volumes();
    with_store(|s| {
        let conn = s.files.conn();

        let kinds = [
            Kind::Image,
            Kind::Video,
            Kind::Audio,
            Kind::Pdf,
            Kind::Doc,
            Kind::Archive,
            Kind::Code,
            Kind::Other,
        ];
        let mut acc: HashMap<Kind, (u64, u64)> = HashMap::new();
        let res = conn
            .prepare_cached("SELECT kind, count(*), ifnull(sum(size), 0) FROM files WHERE missing = 0 GROUP BY kind")
            .and_then(|mut st| {
                let mut q = st.query([])?;
                while let Some(r) = q.next()? {
                    let k = r.get::<_, Option<String>>(0)?.and_then(|k| kind_from(&k)).unwrap_or(Kind::Other);
                    let e = acc.entry(k).or_insert((0, 0));
                    e.0 += r.get::<_, i64>(1)? as u64;
                    e.1 += r.get::<_, i64>(2)? as u64;
                }
                Ok(())
            });
        if let Err(e) = res {
            eprintln!("[arkiv] stats failed: {}", e);
        }
        // Totals come from the same index-only pass (files_stats).
        let total_files: u64 = acc.values().map(|v| v.0).sum();
        let total_bytes: u64 = acc.values().map(|v| v.1).sum();
        let by_kind = kinds
            .iter()
            .map(|k| {
                let (count, bytes) = acc.get(k).copied().unwrap_or((0, 0));
                KindStat { kind: *k, count, bytes }
            })
            .collect();

        // Uses the size index: no full sort. `+` keeps the planner on it (walk
        // largest first, stop early) instead of filtering by `missing` and
        // sorting all.
        let by_size = |limit: usize, skip: usize| {
            s.files.select(
                "+files.missing = 0 ORDER BY files.size DESC LIMIT ?1 OFFSET ?2",
                &[&(limit as i64), &(skip as i64)],
            )
        };
        let mut largest = Vec::new();
        let mut largest_own: Vec<FileRow> = Vec::new();
        let mut judge = SystemFiles::on_demand();
        for page in 0..LARGEST_PAGES {
            let rows = by_size(LARGEST_PAGE, page * LARGEST_PAGE);
            if page == 0 {
                largest = rows.iter().take(LARGEST).map(|f| decorate(f.clone(), &online)).collect();
            }
            let last = rows.len() < LARGEST_PAGE;
            for f in rows {
                if largest_own.len() == LARGEST {
                    break;
                }
                if !judge.is_system(conn, &f) {
                    largest_own.push(decorate(f, &online));
                }
            }
            if last || largest_own.len() == LARGEST {
                break;
            }
        }

        Stats { total_files, total_bytes, by_kind, largest, largest_own }
    })
}

fn file_path_by_id(file_id: i64) -> Result<PathBuf, String> {
    let p = with_store(|s| s.files.get(file_id).map(|f| f.abs_path.clone()))
        .ok_or_else(|| format!("File #{} is not in the catalog", file_id))?;
    let path = PathBuf::from(p);
    if !path.exists() {
        return Err(format!(
            "File not found on disk (moved, deleted or drive disconnected): {}",
            path.display()
        ));
    }
    Ok(path)
}

/// A small picture of a catalog file as a `data:` URL, or None when there is none.
pub fn resolve_thumb_url(file_id: i64) -> Option<String> {
    let (file, private) = with_store(|s| (s.files.get(file_id), s.files.db().encrypted()));
    let file = file?;
    let dir = crate::preview::cache_dir();
    static TIDIED: std::sync::Mutex<Option<bool>> = std::sync::Mutex::new(None);
    let mut tidied = TIDIED.lock().unwrap_or_else(|e| e.into_inner());
    if *tidied != Some(private) {
        *tidied = Some(private);
        let dir = dir.clone();
        std::thread::spawn(move || drop_kept_thumbs(&dir, private));
    }
    drop(tidied);
    // With a password on the catalog, no pictures of its files are left on the disk.
    let cache = (!private).then_some(dir.as_path());
    crate::preview::thumb_url(Path::new(&file.abs_path), cache, Some((file.size, file.mtime_ns)))
}

/// A large look at a catalog file.
pub fn preview_file(file_id: i64) -> Result<crate::preview::FilePreview, String> {
    Ok(crate::preview::preview(&file_path_by_id(file_id)?))
}

/// Remove kept pictures that are never used again: those made by earlier versions,
/// or all of them. Only touches names Arkiv gives them ("<32 hex>_256px.jpg").
fn drop_kept_thumbs(dir: &Path, all: bool) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name();
        let ours = name.to_str().and_then(|n| n.split_once('_')).is_some_and(|(key, rest)| {
            key.len() == 32
                && key.bytes().all(|b| b.is_ascii_hexdigit())
                && (rest == "256px.jpg" || (all && rest.starts_with("v2_")))
        });
        if ours {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// Open a catalog file with the system's default application.
pub fn open_file_externally(file_id: i64) -> Result<(), String> {
    let path = file_path_by_id(file_id)?;
    open_path_with_system(&path)
}

pub fn open_path_with_system(path: &Path) -> Result<(), String> {
    use std::process::Command;
    #[cfg(windows)]
    let res = Command::new("explorer").arg(path).spawn();
    #[cfg(target_os = "macos")]
    let res = Command::new("open").arg(path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let res = Command::new("xdg-open").arg(path).spawn();
    res.map(|_| ()).map_err(|e| format!("Could not open {}: {}", path.display(), e))
}

/// Show a catalog file selected in the system file manager.
pub fn reveal_file_in_explorer(file_id: i64) -> Result<(), String> {
    reveal_path(&file_path_by_id(file_id)?)
}

/// Show a file selected in the system file manager.
pub fn reveal_path(path: &Path) -> Result<(), String> {
    use std::process::Command;
    #[cfg(windows)]
    let res = {
        use std::os::windows::process::CommandExt;
        // explorer needs `/select,"path"` as a single raw argument.
        Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", path.display()))
            .spawn()
    };
    #[cfg(target_os = "macos")]
    let res = Command::new("open").arg("-R").arg(path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let res = Command::new("xdg-open")
        .arg(path.parent().unwrap_or(Path::new("/")))
        .spawn();
    res.map(|_| ()).map_err(|e| format!("Could not reveal {}: {}", path.display(), e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kept_pictures_are_cleared_without_touching_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let k = "0123456789abcdef0123456789abcdef";
        let put = |n: &str| fs::write(dir.path().join(n), "x").unwrap();
        let left = || {
            let mut v: Vec<String> =
                fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
            v.sort();
            v
        };
        put(&format!("{k}_256px.jpg"));
        put(&format!("{k}_v2_320px.jpg"));
        put("my_256px.jpg");
        drop_kept_thumbs(dir.path(), false);
        assert_eq!(left(), [format!("{k}_v2_320px.jpg"), "my_256px.jpg".into()]);
        drop_kept_thumbs(dir.path(), true);
        assert_eq!(left(), ["my_256px.jpg"]);
    }

    use crate::store::test_support::isolated_store;
    use tempfile::tempdir;

    fn row(id: i64, abs: &Path, size: u64) -> FileRow {
        FileRow {
            id,
            volume_id: 1,
            rel_path: abs.file_name().unwrap().to_string_lossy().to_string(),
            parent_path: "/".into(),
            name: abs.file_name().unwrap().to_string_lossy().to_string(),
            size,
            abs_path: abs.to_string_lossy().to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn duplicates_require_identical_content_not_just_size() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let d = t.path().join("files");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("a.txt"), b"same-content").unwrap();
        fs::write(d.join("b.txt"), b"same-content").unwrap();
        fs::write(d.join("c.txt"), b"diff-content").unwrap(); // same size, different bytes

        with_store_mut(|s| {
            s.drives.push(crate::volume::DriveInfo {
                id: 1,
                mount_path: Some(d.to_string_lossy().to_string()),
                ..Default::default()
            });
            s.files.push(row(1, &d.join("a.txt"), 12));
            s.files.push(row(2, &d.join("b.txt"), 12));
            s.files.push(row(3, &d.join("c.txt"), 12));
        });

        let page = find_duplicates(None);
        assert_eq!(page.groups.len(), 1);
        let ids: Vec<i64> = page.groups[0].files.iter().map(|f| f.id).collect();
        assert_eq!(ids, vec![1, 2]);
        assert_eq!(page.groups[0].wasted, 12);
    }

    #[test]
    fn system_files_are_marked_in_duplicates_and_left_out_of_the_biggest_own_files() {
        let t = tempfile::Builder::new().prefix("arkiv-sys").tempdir().unwrap();
        let _g = isolated_store(t.path());
        let d = t.path().join("files");
        fs::create_dir_all(&d).unwrap();
        for n in ["a.dll", "b.dll", "holiday.txt"] {
            fs::write(d.join(n), b"same-content").unwrap();
        }
        with_store_mut(|s| {
            s.drives.push(crate::volume::DriveInfo {
                id: 1,
                mount_path: Some(d.to_string_lossy().to_string()),
                ..Default::default()
            });
            for (i, n) in ["a.dll", "b.dll", "holiday.txt"].iter().enumerate() {
                let mut r = row(i as i64 + 1, &d.join(n), 12);
                r.ext = n.rsplit('.').next().map(String::from);
                r.parent_path = String::new();
                s.files.push(r);
            }
        });
        let page = find_duplicates(None);
        assert_eq!(page.groups[0].count, 3, "nothing is dropped by the engine");
        let stats = calculate_stats();
        assert_eq!(stats.largest.len(), 3);
        // The test folder of Windows runners is itself inside AppData.
        if !d.to_string_lossy().to_lowercase().contains("appdata") {
            assert_eq!(page.groups[0].system_ids, vec![1, 2]);
            assert_eq!(stats.largest_own.iter().map(|f| f.id).collect::<Vec<_>>(), vec![3]);
        }
    }

    #[test]
    fn large_duplicates_found_via_partial_then_full_hash() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let d = t.path().join("big");
        fs::create_dir_all(&d).unwrap();
        let mut a = vec![7u8; 300_000];
        fs::write(d.join("a.bin"), &a).unwrap();
        fs::write(d.join("b.bin"), &a).unwrap();
        a[150_000] = 9; // differs only in the middle: partial hash collides, full does not
        fs::write(d.join("c.bin"), &a).unwrap();
        with_store_mut(|s| {
            s.drives.push(crate::volume::DriveInfo {
                id: 1,
                mount_path: Some(d.to_string_lossy().to_string()),
                ..Default::default()
            });
            s.files.push(row(1, &d.join("a.bin"), 300_000));
            s.files.push(row(2, &d.join("b.bin"), 300_000));
            s.files.push(row(3, &d.join("c.bin"), 300_000));
        });
        let page = find_duplicates(None);
        assert_eq!(page.groups.len(), 1);
        assert_eq!(page.groups[0].count, 2);
    }

    #[test]
    fn large_duplicates_mixed_cached_and_uncached_still_match() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let d = t.path().join("mixed");
        fs::create_dir_all(&d).unwrap();
        let data = vec![7u8; 300_000];
        let mut diff = data.clone();
        diff[150_000] = 42;
        diff[0] = 1; // different partial hash too
        let pa = d.join("a.bin");
        let pb = d.join("b.bin");
        let pc = d.join("c.bin");
        fs::write(&pa, &data).unwrap();
        fs::write(&pb, &data).unwrap();
        fs::write(&pc, &diff).unwrap();
        let mtime_of = |p: &Path| {
            fs::metadata(p)
                .unwrap()
                .modified()
                .unwrap()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos() as i64
        };
        let hash_a = crate::verify::compute_file_blake3(&pa).unwrap();
        with_store_mut(|s| {
            s.drives.push(crate::volume::DriveInfo {
                id: 1,
                mount_path: Some(d.to_string_lossy().to_string()),
                ..Default::default()
            });
            let mut ra = row(1, &pa, 300_000);
            ra.mtime_ns = mtime_of(&pa);
            ra.content_hash = Some(hash_a);
            let mut rb = row(2, &pb, 300_000);
            rb.mtime_ns = mtime_of(&pb);
            let mut rc = row(3, &pc, 300_000);
            rc.mtime_ns = mtime_of(&pc);
            s.files.extend([ra, rb, rc]);
        });

        let mut events = Vec::new();
        let page = find_duplicates_with_progress(&AtomicBool::new(false), |p| events.push(p));
        assert!(!page.cancelled);
        assert_eq!(page.groups.len(), 1);
        let ids: Vec<i64> = page.groups[0].files.iter().map(|f| f.id).collect();
        assert_eq!(ids, vec![1, 2]);
        assert!(events.last().is_some_and(|e| e.phase == "done" && e.cached_count >= 1));
    }

    #[test]
    fn find_duplicates_caches_hashes_and_reuses_them() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let d = t.path().join("cache");
        fs::create_dir_all(&d).unwrap();
        let pa = d.join("a.txt");
        let pb = d.join("b.txt");
        fs::write(&pa, b"duplicate-cache-test").unwrap();
        fs::write(&pb, b"duplicate-cache-test").unwrap();
        let mtime_of = |p: &Path| {
            fs::metadata(p)
                .unwrap()
                .modified()
                .unwrap()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos() as i64
        };
        with_store_mut(|s| {
            s.drives.push(crate::volume::DriveInfo {
                id: 1,
                mount_path: Some(d.to_string_lossy().to_string()),
                ..Default::default()
            });
            let mut ra = row(1, &pa, 20);
            ra.mtime_ns = mtime_of(&pa);
            let mut rb = row(2, &pb, 20);
            rb.mtime_ns = mtime_of(&pb);
            s.files.extend([ra, rb]);
        });

        let p1 = find_duplicates_with_progress(&AtomicBool::new(false), |_| {});
        assert_eq!(p1.groups.len(), 1);
        let stored_hash = with_store(|s| s.files.get(1).and_then(|f| f.content_hash));
        assert!(stored_hash.is_some());

        let mut last_done: Option<DupProgress> = None;
        let p2 = find_duplicates_with_progress(&AtomicBool::new(false), |p| {
            if p.phase == "done" {
                last_done = Some(p);
            }
        });
        assert_eq!(p2.groups.len(), 1);
        assert_eq!(last_done.unwrap().cached_count, 2);
    }

    #[test]
    fn find_duplicates_respects_cancel_flag() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let cancel = AtomicBool::new(true);
        let mut phases = Vec::new();
        let page = find_duplicates_with_progress(&cancel, |p| phases.push(p.phase));
        assert!(page.cancelled);
        assert!(page.groups.is_empty());
        assert_eq!(phases.last().map(String::as_str), Some("cancelled"));
    }

    #[test]
    fn browse_matches_folder_boundaries() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            let mut a = FileRow { id: 1, volume_id: 1, parent_path: "photos".into(), name: "a".into(), ..Default::default() };
            a.rel_path = "photos/a".into();
            let mut b = FileRow { id: 2, volume_id: 1, parent_path: "photos2".into(), name: "b".into(), ..Default::default() };
            b.rel_path = "photos2/b".into();
            let mut c = FileRow { id: 3, volume_id: 1, parent_path: "photos/x".into(), name: "c".into(), ..Default::default() };
            c.rel_path = "photos/x/c".into();
            s.drives.push(crate::volume::DriveInfo { id: 1, ..Default::default() });
            s.files.extend([a, b, c]);
        });
        let page = browse_files(1, "photos", "name", None);
        let ids: Vec<i64> = page.rows.iter().map(|f| f.id).collect();
        assert_eq!(ids, vec![1], "only direct children, and not photos2/");
        let folders = page.folders.unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].name, "x");
        assert_eq!(folders[0].path, "photos/x");
        assert_eq!(folders[0].file_count, 1);

        let root = browse_files(1, "", "name", None);
        assert!(root.rows.is_empty());
        let names: Vec<String> = root.folders.unwrap().into_iter().map(|f| f.name).collect();
        assert_eq!(names, vec!["photos", "photos2"]);
    }

    #[test]
    fn search_is_paged_and_sorted_both_ways() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            for i in 0..(PAGE_SIZE as i64 + 5) {
                s.files.push(FileRow { id: i + 1, name: format!("f{:05}", i), size: i as u64, ..Default::default() });
            }
        });
        let p1 = search_files("", &Filters::default(), "size:asc", None);
        assert_eq!(p1.rows.len(), PAGE_SIZE);
        assert_eq!(p1.total, PAGE_SIZE as u64 + 5);
        assert_eq!(p1.rows[0].size, 0);
        let p2 = search_files("", &Filters::default(), "size:asc", p1.cursor.as_deref());
        assert_eq!(p2.rows.len(), 5);
        assert!(p2.cursor.is_none());
        let d = search_files("", &Filters::default(), "size:desc", None);
        assert_eq!(d.rows[0].size, PAGE_SIZE as u64 + 4);
    }

    #[test]
    fn search_filters_by_tags() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            s.files.push(FileRow { id: 1, name: "a".into(), tag_ids: vec![1, 2], ..Default::default() });
            s.files.push(FileRow { id: 2, name: "b".into(), tag_ids: vec![1], ..Default::default() });
        });
        let mut f = Filters::default();
        f.tag_ids = Some(vec![1, 2]);
        f.tag_mode = Some("all".into());
        assert_eq!(search_files("", &f, "name", None).rows.len(), 1);
        f.tag_mode = Some("any".into());
        assert_eq!(search_files("", &f, "name", None).rows.len(), 2);
    }

    #[test]
    fn search_untagged_only() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            s.files.push(FileRow { id: 1, name: "a".into(), tag_ids: vec![1], ..Default::default() });
            s.files.push(FileRow { id: 2, name: "b".into(), ..Default::default() });
        });
        let f = Filters { untagged: Some(true), ..Default::default() };
        let rows = search_files("", &f, "name", None).rows;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, 2);
    }

    #[test]
    fn search_puts_the_best_first_and_forgives_typing_mistakes() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let put = |id: i64, rel: &str| {
            let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
            FileRow {
                id,
                volume_id: 1,
                rel_path: rel.into(),
                parent_path: parent.into(),
                name: name.into(),
                abs_path: format!("/v/{rel}"),
                size: id as u64,
                ..Default::default()
            }
        };
        with_store_mut(|s| {
            s.files.extend(vec![
                put(1, "Holiday/a.jpg"),
                put(2, "Docs/my holiday plan.txt"),
                put(3, "Docs/holiday.txt"),
                put(4, "Docs/Holiday packing.txt"),
                put(5, "Docs/bankholidays.txt"),
                put(6, "Docs/invoice 2024.pdf"),
                put(7, "Holiday/Rome/b.jpg"),
            ])
        });
        let ids = |p: &FilePage| p.rows.iter().map(|f| f.id).collect::<Vec<_>>();
        let none = Filters::default();
        let page = search_files("holiday", &none, "best", None);
        assert_eq!((ids(&page), page.total, page.close), (vec![3, 4, 2, 5, 1, 7], 6, false));
        assert_eq!(ids(&search_files("", &none, "best", None)), ids(&search_files("", &none, "name", None)));
        assert_eq!(ids(&search_files("-holiday", &none, "best", None)), [6]);

        let page = search_files("holliday", &none, "best", None);
        assert!(page.close);
        assert_eq!(page.total, 6);
        assert_eq!(&ids(&page)[4..], [1, 7], "names before folders");
        // Filters still count, and the next page stays with the close ones.
        assert_eq!(search_files("holliday", &Filters { min_size: Some(7), ..none.clone() }, "best", None).total, 1);
        assert_eq!(ids(&search_files("holliday", &none, "size:asc", Some("~2"))), [3, 4, 5, 7]);
        let nothing = search_files("zzzzzz", &none, "best", None);
        assert!(!nothing.close && nothing.total == 0);

        let hit = |path: &str, n: u64| FolderHit { volume_id: 1, name: path.rsplit('/').next().unwrap().into(), path: path.into(), file_count: n };
        assert_eq!(search_folders("holi", None, 5), [hit("Holiday", 2)]);
        assert_eq!(search_folders("rome", Some(1), 5), [hit("Holiday/Rome", 1)]);
        assert!(search_folders("rome", Some(2), 5).is_empty() && search_folders(" ", None, 5).is_empty());
        let q = quick_find("holiday");
        assert_eq!((q.files.len(), q.folders.len(), q.total), (6, 1, 6));
    }

    /// Reference: the in-memory filter + sort the SQL queries replaced.
    fn reference(all: &[FileRow], keep: impl Fn(&FileRow) -> bool, sort: &str) -> Vec<i64> {
        let mut refs: Vec<&FileRow> = all.iter().filter(|f| keep(f)).collect();
        sort_refs(&mut refs, sort);
        refs.iter().map(|f| f.id).collect()
    }

    fn all_pages(text: &str, filters: &Filters, sort: &str) -> (Vec<i64>, u64, u64) {
        let mut ids = Vec::new();
        let mut cursor: Option<String> = None;
        let first = search_files(text, filters, sort, None);
        let (total, bytes) = (first.total, first.total_bytes);
        let mut page = first;
        loop {
            ids.extend(page.rows.iter().map(|f| f.id));
            match page.cursor.take() {
                Some(c) => {
                    cursor = Some(c);
                    page = search_files(text, filters, sort, cursor.as_deref());
                }
                None => break,
            }
        }
        let _ = cursor;
        (ids, total, bytes)
    }

    #[test]
    fn sql_queries_match_the_in_memory_reference() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        // Names with Unicode case pairs, ties on every sort key, missing kinds
        // and extensions, several folders: 2,500 rows (more than two pages).
        let names = ["Äpfel", "äpfel", "zebra", "Zebra", "ßtraße", "ÉCOLE", "école", "a", "B", "Ωmega", "ωmega", "日本"];
        let exts = [Some("JPG"), Some("jpg"), Some("txt"), None, Some("Pdf")];
        let kinds = [Some(Kind::Image), Some(Kind::Doc), None, Some(Kind::Other), Some(Kind::Pdf)];
        let mut rows = Vec::new();
        for i in 0..2500i64 {
            let n = names[(i as usize * 7) % names.len()];
            let ext = exts[(i as usize * 3) % exts.len()];
            let name = match ext {
                Some(e) => format!("{n}{}.{e}", i % 5),
                None => format!("{n}{}", i % 5),
            };
            let folder = format!("Top{}/Sub{}", i % 4, i % 3);
            rows.push(FileRow {
                id: i + 1,
                volume_id: 1 + (i % 2),
                rel_path: format!("{folder}/{name}"),
                parent_path: folder.clone(),
                abs_path: format!("/v{}/{folder}/{name}", 1 + (i % 2)),
                ext: ext.map(|e| e.to_string()),
                kind: kinds[(i as usize) % kinds.len()],
                size: ((i * 37) % 50) as u64,
                mtime_ns: (i % 11) * 1_000,
                tag_ids: match i % 4 {
                    0 => vec![],
                    1 => vec![1],
                    2 => vec![2, 1],
                    _ => vec![2],
                },
                name,
                ..Default::default()
            });
        }
        with_store_mut(|s| s.files.extend(rows.clone()));

        for sort in ["name", "name:desc", "size", "size:asc", "mtime", "modified:asc", "kind", "kind:desc", "ext", "ext:desc", "bogus"] {
            let (ids, total, bytes) = all_pages("", &Filters::default(), sort);
            assert_eq!(ids, reference(&rows, |_| true, sort), "order differs for sort `{sort}`");
            assert_eq!(total, rows.len() as u64);
            assert_eq!(bytes, rows.iter().map(|f| f.size).sum::<u64>());
        }

        type Keep = Box<dyn Fn(&FileRow) -> bool>;
        let cases: Vec<(&str, Filters, Keep)> = vec![
            ("äpfel", Filters::default(), Box::new(|f| f.name.to_lowercase().contains("äpfel") || f.rel_path.to_lowercase().contains("äpfel"))),
            ("ÉCOLE", Filters::default(), Box::new(|f| f.name.to_lowercase().contains("école"))),
            ("sub1", Filters::default(), Box::new(|f| f.rel_path.to_lowercase().contains("sub1"))),
            ("", Filters { ext: Some(".jpg".into()), ..Default::default() }, Box::new(|f| f.ext.as_deref().map(|e| e.to_lowercase()) == Some("jpg".into()))),
            ("", Filters { kind: Some(Kind::Image), ..Default::default() }, Box::new(|f| f.kind == Some(Kind::Image))),
            ("", Filters { min_size: Some(10), max_size: Some(20), ..Default::default() }, Box::new(|f| f.size >= 10 && f.size <= 20)),
            ("", Filters { modified_after: Some(0), ..Default::default() }, Box::new(|f| f.mtime_ns >= 0)),
            ("", Filters { volume_id: Some(2), ..Default::default() }, Box::new(|f| f.volume_id == 2)),
            ("", Filters { untagged: Some(true), ..Default::default() }, Box::new(|f| f.tag_ids.is_empty())),
            ("", Filters { tag_ids: Some(vec![1, 2]), ..Default::default() }, Box::new(|f| f.tag_ids.contains(&1) || f.tag_ids.contains(&2))),
            ("", Filters { tag_ids: Some(vec![1, 2, 2]), tag_mode: Some("all".into()), ..Default::default() }, Box::new(|f| f.tag_ids.contains(&1) && f.tag_ids.contains(&2))),
            ("", Filters { tag_id: Some(2), ..Default::default() }, Box::new(|f| f.tag_ids.contains(&2))),
        ];
        for (text, filters, keep) in cases {
            for sort in ["name", "size", "kind"] {
                let (ids, total, _) = all_pages(text, &filters, sort);
                let want = reference(&rows, &keep, sort);
                assert_eq!(total as usize, want.len(), "count differs for {text:?} {filters:?}");
                assert_eq!(ids, want, "rows differ for {text:?} {filters:?} sort {sort}");
            }
        }

        // Browse: files directly in a folder and the folder tiles below it.
        with_store_mut(|s| s.drives.push(crate::volume::DriveInfo { id: 1, mount_path: Some("/v1".into()), ..Default::default() }));
        // (Volume 1 holds the even ids, so its top folders are Top0 and Top2.)
        let page = browse_files(1, "Top2", "name", None);
        let want_here = reference(&rows, |f| f.volume_id == 1 && f.parent_path == "Top2", "name");
        assert_eq!(page.rows.iter().map(|f| f.id).collect::<Vec<_>>(), want_here);
        let folders = page.folders.unwrap();
        let names: Vec<_> = folders.iter().map(|f| f.name.clone()).collect();
        assert_eq!(names, vec!["Sub0", "Sub1", "Sub2"]);
        for f in &folders {
            let inside: Vec<&FileRow> =
                rows.iter().filter(|r| r.volume_id == 1 && r.parent_path.starts_with(&format!("Top2/{}", f.name))).collect();
            assert_eq!(f.file_count, inside.len() as u64);
            assert_eq!(f.total_bytes, inside.iter().map(|r| r.size).sum::<u64>());
            assert_eq!(f.path, format!("Top2/{}", f.name));
            assert!(f.file_count > 0);
        }
        let root = browse_files(1, "", "name", None);
        assert_eq!(root.total, 0);
        let tops: Vec<_> = root.folders.clone().unwrap().iter().map(|f| f.name.clone()).collect();
        assert_eq!(tops, vec!["Top0", "Top2"]);
        assert_eq!(root.folders.unwrap().iter().map(|f| f.file_count).sum::<u64>(), rows.iter().filter(|r| r.volume_id == 1).count() as u64);
    }
}
