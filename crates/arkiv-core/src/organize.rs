//! File operations on catalog files: organize, move, rename, trash and undo.
//!
//! Every operation that touches the disk records one undoable batch in the
//! catalog's operation log. Paths sent by the frontend are never trusted on
//! their own: each item is checked against the catalog row it refers to.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::query::{determine_kind, FileRow, Kind};
use crate::store::{parent_of_rel, with_store, with_store_mut, Store};
use crate::verify::compute_file_blake3;
use crate::walk::path_key;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum OrganizeMode {
    ByKind,
    ByDate,
    ByExt,
    BySize,
    /// One folder per tag (optionally nested under the tag's category).
    ByTag,
    /// A user-defined chain of rules (see [`crate::rules`]).
    ByRules,
}

impl OrganizeMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_lowercase().as_str() {
            "bykind" | "kind" => Some(OrganizeMode::ByKind),
            "bydate" | "date" | "year" | "month" => Some(OrganizeMode::ByDate),
            "byext" | "ext" | "byextension" | "extension" => Some(OrganizeMode::ByExt),
            "bysize" | "size" => Some(OrganizeMode::BySize),
            "bytag" | "tag" | "tags" => Some(OrganizeMode::ByTag),
            "byrules" | "rules" => Some(OrganizeMode::ByRules),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PlanStatus {
    Move,
    SkipSameName,
    SkipExists,
    /// ByTag only: the file has none of the tags chosen for organizing.
    SkipNoTag,
    /// ByRules only: no rule matches the file (and there is no catch-all folder).
    SkipNoRule,
}

/// Extra settings for the `ByTag` and `ByRules` modes.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OrganizeOptions {
    /// Tags that become folders, highest priority first. A file with several
    /// of these tags goes into the folder of the first one it has.
    /// Empty = every tag, ordered by category then name.
    pub tag_ids: Vec<i64>,
    /// Put tag folders inside a folder named after the tag's category.
    pub nest_by_category: bool,
    /// Folder for files that have none of the tags. `None` leaves them in place.
    pub untagged_folder: Option<String>,
    /// ByRules: the chain, first matching rule wins.
    pub rules: Vec<crate::rules::OrganizeRule>,
    /// ByRules: folder (template) for files no rule matches. `None` leaves them in place.
    pub unmatched_folder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    pub file_id: i64,
    pub from: String,
    pub to: String,
    pub status: PlanStatus,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub ok: u32,
    pub skipped: u32,
    pub failed: u32,
    pub batch: String,
    pub messages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchMoveRecord {
    pub file_id: i64,
    pub original_path: String,
    pub new_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchInfo {
    pub batch: String,
    /// Epoch milliseconds.
    pub ts: i64,
    pub action: String,
    pub count: u32,
    pub undone: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<BatchMoveRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpLogEntry {
    pub batch: String,
    pub file_id: i64,
    pub action: String,
    pub from_abs_path: String,
    pub to_abs_path: String,
    pub ts: i64,
    /// Full catalog row for trashed files (they leave the index until restored).
    #[serde(default)]
    pub snapshot: Option<FileRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameItem {
    pub file_id: i64,
    pub new_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameResult {
    pub report: Report,
    pub updated_files: Vec<FileRow>,
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Unique, sortable batch id.
pub fn generate_batch_uuid(prefix: &str) -> String {
    use rand::RngCore;
    let mut rnd = [0u8; 4];
    rand::rngs::OsRng.fill_bytes(&mut rnd);
    format!("{}-{}-{}", prefix, now_ms(), hex::encode(rnd))
}

/// Maps file extension or kind to target folder name for ByKind mode.
pub fn get_kind_folder(ext: Option<&str>, kind: Option<Kind>) -> &'static str {
    if let Some(k) = kind {
        match k {
            Kind::Image => "Images",
            Kind::Video => "Videos",
            Kind::Audio => "Audio",
            Kind::Pdf => "PDFs",
            Kind::Doc => "Documents",
            Kind::Archive => "Archives",
            Kind::Code => "Code",
            Kind::Other => "Other",
        }
    } else if let Some(e) = ext {
        match e.to_lowercase().as_str() {
            "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "svg" | "tiff" | "ico" | "raw" => "Images",
            "mp4" | "mkv" | "mov" | "avi" | "wmv" | "flv" | "webm" | "m4v" => "Videos",
            "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "wma" => "Audio",
            "pdf" => "PDFs",
            "doc" | "docx" | "txt" | "md" | "rtf" | "odt" | "xls" | "xlsx" | "csv" | "ppt" | "pptx" => "Documents",
            "zip" | "tar" | "gz" | "bz2" | "7z" | "rar" | "xz" => "Archives",
            "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "go" | "c" | "cpp" | "h" | "hpp" | "html" | "css" | "json" | "toml" | "yaml" | "yml" | "sh" | "sql" => "Code",
            _ => "Other",
        }
    } else {
        "Other"
    }
}

/// Converts unix timestamp seconds to (year, month).
pub fn timestamp_to_year_month(seconds: i64) -> (i32, u32) {
    let (y, m, _) = timestamp_to_ymd(seconds);
    (y, m)
}

/// Converts unix timestamp seconds to (year, month, day), UTC.
pub fn timestamp_to_ymd(seconds: i64) -> (i32, u32, u32) {
    if seconds <= 0 {
        return (1970, 1, 1);
    }
    let mut days = seconds / 86400;
    let mut year = 1970;
    loop {
        let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
        let days_in_year = if is_leap { 366 } else { 365 };
        if days < days_in_year {
            break;
        }
        days -= days_in_year;
        year += 1;
    }
    let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let days_in_months: [i64; 12] = if is_leap {
        [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    } else {
        [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    };
    let mut month = 1;
    for &dim in &days_in_months {
        if days < dim {
            break;
        }
        days -= dim;
        month += 1;
    }
    (year, month.min(12) as u32, (days + 1) as u32)
}


pub(crate) fn size_folder(size: u64) -> &'static str {
    const MB: u64 = 1024 * 1024;
    match size {
        s if s < MB => "Small (under 1 MB)",
        s if s < 100 * MB => "Medium (1-100 MB)",
        s if s < 1024 * MB => "Large (100 MB-1 GB)",
        _ => "Huge (over 1 GB)",
    }
}

/// Turns a tag or category name into a safe single folder name.
pub fn folder_name_for(label: &str) -> String {
    let cleaned: String = label
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if (c as u32) < 32 => '_',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if cleaned.is_empty() {
        return "_".into();
    }
    #[cfg(windows)]
    {
        let stem = cleaned.split('.').next().unwrap_or("").to_uppercase();
        let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5",
            "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6",
            "LPT7", "LPT8", "LPT9"];
        if reserved.contains(&stem.as_str()) {
            return format!("{}_", cleaned);
        }
    }
    cleaned
}

pub(crate) fn same_file_path(a: &Path, b: &Path) -> bool {
    path_key(a) == path_key(b)
}

/// Moves a file: same-volume rename, or copy + BLAKE3 verify + delete across volumes.
pub fn move_file_cross_or_same_volume<P: AsRef<Path>, Q: AsRef<Path>>(
    from: P,
    to: Q,
) -> io::Result<()> {
    let from = from.as_ref();
    let to = to.as_ref();
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    if to.exists() && !same_file_path(from, to) {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "destination already exists"));
    }
    match fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(rename_err) => {
            // Only a real file can be copied across volumes.
            if !from.is_file() {
                return Err(rename_err);
            }
            fs::copy(from, to)?;
            let verified = match (compute_file_blake3(from), compute_file_blake3(to)) {
                (Ok(a), Ok(b)) => a == b,
                _ => false,
            };
            if !verified {
                let _ = fs::remove_file(to);
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Checksum mismatch during cross-volume copy verification",
                ));
            }
            if let Err(e) = fs::remove_file(from) {
                // Do not leave two copies behind (e.g. source locked by another program).
                let _ = fs::remove_file(to);
                return Err(e);
            }
            Ok(())
        }
    }
}

/// Validate a new file name (no separators, no reserved names).
pub fn validate_file_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("Name cannot be empty".into());
    }
    if n == "." || n == ".." {
        return Err("Invalid name".into());
    }
    if n.contains('/') || n.contains('\\') || n.contains('\0') {
        return Err("Name cannot contain path separators".into());
    }
    #[cfg(windows)]
    {
        if n.contains(|c: char| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || (c as u32) < 32)
        {
            return Err("Name contains characters not allowed on Windows (<>:\"|?*)".into());
        }
        let stem = n.split('.').next().unwrap_or("").to_uppercase();
        let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5",
            "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6",
            "LPT7", "LPT8", "LPT9"];
        if reserved.contains(&stem.as_str()) {
            return Err(format!("'{}' is a reserved name on Windows", n));
        }
        if n.ends_with('.') || n.ends_with(' ') {
            return Err("Name cannot end with a dot or space on Windows".into());
        }
    }
    Ok(n.to_string())
}

/// Update a catalog row after its file moved to `new_abs`. Returns the
/// updated row (None if the id is not in the catalog).
pub(crate) fn relocate_row(s: &mut Store, id: i64, new_abs: &Path) -> Option<FileRow> {
    let vol = s.volume_for_path(new_abs).cloned();
    let mut f = s.files.get_mut(id)?;
    f.abs_path = new_abs.to_string_lossy().to_string();
    f.name = new_abs
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    f.ext = new_abs.extension().map(|e| e.to_string_lossy().to_string());
    f.kind = f.ext.as_deref().map(determine_kind);
    if let Some(v) = vol {
        let mount = v.mount_path.clone().unwrap_or_default();
        let rel = crate::store::relative_to(Path::new(&mount), new_abs);
        f.volume_id = v.id;
        f.parent_path = parent_of_rel(&rel);
        f.rel_path = rel;
    } else {
        f.rel_path = f.abs_path.replace('\\', "/");
        f.parent_path = parent_of_rel(&f.rel_path);
    }
    f.missing = false;
    Some(f.clone())
}

/// Resolve a user-entered destination folder. Absolute paths are used as-is;
/// relative ones are taken relative to `base`.
fn resolve_dest(dest: &str, base: &Path) -> PathBuf {
    let d = dest.trim();
    let p = Path::new(d);
    let is_real_absolute = p.is_absolute() && {
        #[cfg(windows)]
        {
            true
        }
        #[cfg(not(windows))]
        {
            // "/organized" typed in the UI means "organized" inside the folder,
            // unless the absolute folder (or its parent) really exists.
            p.exists() || p.parent().map(|pp| pp != Path::new("/") && pp.exists()).unwrap_or(false)
        }
    };
    if is_real_absolute {
        p.to_path_buf()
    } else {
        let rel = d.trim_start_matches(|c| c == '/' || c == '\\');
        if rel.is_empty() { base.to_path_buf() } else { base.join(rel) }
    }
}

fn record_batch(s: &mut Store, batch: &str, action: &str, entries: Vec<OpLogEntry>) {
    if entries.is_empty() {
        return;
    }
    s.batches.push(BatchInfo {
        batch: batch.to_string(),
        ts: now_ms(),
        action: action.to_string(),
        count: entries.len() as u32,
        undone: false,
        items: Vec::new(),
    });
    s.op_log.extend(entries);
    prune_history(s);
}

/// Op-log action for a folder an operation created (undo removes it again
/// when it is empty). Not a file: never counted or listed as one.
pub(crate) const MKDIR: &str = "mkdir";

/// Keep the history bounded.
pub(crate) fn prune_history(s: &mut Store) {
    const MAX_BATCHES: usize = 500;
    if s.batches.len() > MAX_BATCHES {
        let drop: HashSet<String> = s.batches[..s.batches.len() - MAX_BATCHES]
            .iter()
            .filter(|b| b.undone || b.action != "trash")
            .map(|b| b.batch.clone())
            .collect();
        s.batches.retain(|b| !drop.contains(&b.batch));
        s.op_log.retain(|e| !drop.contains(&e.batch));
    }
}

// ==================== Organize ====================

pub fn plan_organization(file_ids: &[i64], mode: &str, dest: &str) -> Result<Vec<PlanItem>, String> {
    plan_organization_with_options(file_ids, mode, dest, &OrganizeOptions::default())
}

pub fn plan_organization_with_options(
    file_ids: &[i64],
    mode: &str,
    dest: &str,
    options: &OrganizeOptions,
) -> Result<Vec<PlanItem>, String> {
    let mode = OrganizeMode::parse(mode).ok_or_else(|| format!("Unknown organize mode '{}'", mode))?;
    if file_ids.is_empty() {
        return Err("Select at least one file to organize".into());
    }
    // ByTag: priority-ordered (tag id, relative folder) pairs.
    let tag_folders: Vec<(i64, PathBuf)> = if mode == OrganizeMode::ByTag {
        with_store(|s| {
            let ordered: Vec<&crate::tags::Tag> = if options.tag_ids.is_empty() {
                let mut all: Vec<&crate::tags::Tag> = s.tags.iter().collect();
                all.sort_by(|a, b| {
                    a.category.clone().unwrap_or_default().to_lowercase()
                        .cmp(&b.category.clone().unwrap_or_default().to_lowercase())
                        .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                });
                all
            } else {
                options.tag_ids.iter().filter_map(|id| s.tags.iter().find(|t| t.id == *id)).collect()
            };
            ordered
                .into_iter()
                .map(|t| {
                    let mut p = PathBuf::new();
                    if options.nest_by_category {
                        if let Some(c) = t.category.as_deref().filter(|c| !c.trim().is_empty()) {
                            p.push(folder_name_for(c));
                        }
                    }
                    p.push(folder_name_for(&t.name));
                    (t.id, p)
                })
                .collect()
        })
    } else {
        Vec::new()
    };
    if mode == OrganizeMode::ByTag && tag_folders.is_empty() {
        return Err("Choose at least one tag to organize by".into());
    }
    // ByRules: compile once (bad patterns are reported before anything moves).
    let (rules, catch_all, tag_map): (Vec<crate::rules::CompiledRule>, Option<crate::rules::CompiledRule>, HashMap<i64, crate::tags::Tag>) =
        if mode == OrganizeMode::ByRules {
            let compiled = crate::rules::compile_rules(&options.rules)?;
            let catch_all = match options.unmatched_folder.as_deref().map(str::trim).filter(|f| !f.is_empty()) {
                Some(f) => crate::rules::compile_rules(&[crate::rules::OrganizeRule {
                    name: "Everything else".into(),
                    enabled: true,
                    folder: f.to_string(),
                    ..Default::default()
                }])?
                .pop(),
                None => None,
            };
            let tags = with_store(|s| s.tags.iter().map(|t| (t.id, t.clone())).collect());
            (compiled, catch_all, tags)
        } else {
            (Vec::new(), None, HashMap::new())
        };
    let tag_refs: HashMap<i64, &crate::tags::Tag> = tag_map.iter().map(|(k, v)| (*k, v)).collect();
    let untagged_folder = options
        .untagged_folder
        .as_deref()
        .map(str::trim)
        .filter(|f| !f.is_empty())
        .map(folder_name_for);
    let rows: Vec<(FileRow, PathBuf)> = with_store(|s| {
        file_ids
            .iter()
            .filter_map(|id| s.files.get(*id))
            .map(|f| {
                // Relative destinations are resolved inside the file's root folder.
                let base = s
                    .roots
                    .iter()
                    .find(|r| r.id == f.root_id)
                    .map(|r| PathBuf::from(&r.rel_path))
                    .or_else(|| {
                        s.volume_for_path(Path::new(&f.abs_path))
                            .and_then(|v| v.mount_path.clone())
                            .map(PathBuf::from)
                    })
                    .unwrap_or_else(|| {
                        Path::new(&f.abs_path).parent().map(Path::to_path_buf).unwrap_or_default()
                    });
                (f.clone(), base)
            })
            .collect()
    });

    let mut planned_targets: HashSet<String> = HashSet::new();
    let mut plan = Vec::with_capacity(rows.len());
    for (row, base) in rows {
        let dest_base = resolve_dest(dest, &base);
        let from = PathBuf::from(&row.abs_path);
        let folder: PathBuf = match mode {
            OrganizeMode::ByKind => get_kind_folder(row.ext.as_deref(), row.kind).into(),
            OrganizeMode::ByDate => {
                let (y, m) = timestamp_to_year_month(row.mtime_ns / 1_000_000_000);
                format!("{}-{:02}", y, m).into()
            }
            OrganizeMode::ByExt => match &row.ext {
                Some(e) if !e.trim().is_empty() => folder_name_for(&e.trim().to_lowercase()).into(),
                _ => "no_ext".into(),
            },
            OrganizeMode::BySize => size_folder(row.size).into(),
            OrganizeMode::ByRules => match crate::rules::first_match(&rules, &row).or(catch_all.as_ref()) {
                Some(rule) => rule.folder_for(&row, &tag_refs),
                None => {
                    plan.push(PlanItem {
                        file_id: row.id,
                        from: from.to_string_lossy().to_string(),
                        to: from.to_string_lossy().to_string(),
                        status: PlanStatus::SkipNoRule,
                    });
                    continue;
                }
            },
            OrganizeMode::ByTag => {
                let hit = tag_folders.iter().find(|(id, _)| row.tag_ids.contains(id));
                match (hit, &untagged_folder) {
                    (Some((_, p)), _) => p.clone(),
                    (None, Some(u)) => PathBuf::from(u),
                    (None, None) => {
                        plan.push(PlanItem {
                            file_id: row.id,
                            from: from.to_string_lossy().to_string(),
                            to: from.to_string_lossy().to_string(),
                            status: PlanStatus::SkipNoTag,
                        });
                        continue;
                    }
                }
            }
        };
        let to = dest_base.join(folder).join(&row.name);
        let to_key = path_key(&to);
        let status = if same_file_path(&from, &to) {
            PlanStatus::SkipSameName
        } else if to.exists() || !planned_targets.insert(to_key) {
            PlanStatus::SkipExists
        } else {
            PlanStatus::Move
        };
        plan.push(PlanItem {
            file_id: row.id,
            from: from.to_string_lossy().to_string(),
            to: to.to_string_lossy().to_string(),
            status,
        });
    }
    Ok(plan)
}

/// Executes a list of (file id, destination) moves as one undoable batch.
fn execute_moves(moves: Vec<(i64, PathBuf)>, action: &str, prefix: &str) -> (Report, Vec<FileRow>) {
    let batch = generate_batch_uuid(prefix);
    let mut report = Report { batch: batch.clone(), ..Default::default() };

    let sources: HashMap<i64, PathBuf> = with_store(|s| {
        moves
            .iter()
            .filter_map(|(id, _)| {
                s.files.get(*id).map(|f| (*id, PathBuf::from(&f.abs_path)))
            })
            .collect()
    });

    let mut done: Vec<(i64, PathBuf, PathBuf)> = Vec::new();
    for (id, to) in moves {
        let Some(from) = sources.get(&id).cloned() else {
            report.skipped += 1;
            report.messages.push(format!("File #{} is no longer in the catalog", id));
            continue;
        };
        if same_file_path(&from, &to) {
            report.skipped += 1;
            continue;
        }
        if to.exists() {
            report.skipped += 1;
            report.messages.push(format!("Skipped '{}': destination already exists", to.display()));
            continue;
        }
        if !from.exists() {
            report.failed += 1;
            report.messages.push(format!("'{}' no longer exists on disk", from.display()));
            continue;
        }
        match move_file_cross_or_same_volume(&from, &to) {
            Ok(()) => {
                report.ok += 1;
                done.push((id, from, to));
            }
            Err(e) => {
                report.failed += 1;
                report.messages.push(format!("Failed to move '{}': {}", from.display(), e));
            }
        }
    }

    let updated = with_store_mut(|s| {
        let mut entries = Vec::new();
        let mut updated = Vec::new();
        let ts = now_ms();
        for (id, from, to) in &done {
            if let Some(row) = relocate_row(s, *id, to) {
                updated.push(row);
            }
            entries.push(OpLogEntry {
                batch: batch.clone(),
                file_id: *id,
                action: action.to_string(),
                from_abs_path: from.to_string_lossy().to_string(),
                to_abs_path: to.to_string_lossy().to_string(),
                ts,
                snapshot: None,
            });
        }
        record_batch(s, &batch, action, entries);
        updated
    });
    (report, updated)
}

pub fn apply_organization(plan: &[PlanItem]) -> Report {
    let mut moves = Vec::new();
    let mut pre_skipped = 0u32;
    let mut messages = Vec::new();
    let catalog: HashMap<i64, String> = with_store(|s| {
        plan.iter()
            .filter_map(|p| s.files.get(p.file_id).map(|f| (p.file_id, f.abs_path.clone())))
            .collect()
    });
    for item in plan {
        if item.status != PlanStatus::Move {
            pre_skipped += 1;
            continue;
        }
        // The plan comes from the UI: only move the file the catalog says it is.
        match catalog.get(&item.file_id) {
            Some(abs) if same_file_path(Path::new(abs), Path::new(&item.from)) => {
                moves.push((item.file_id, PathBuf::from(&item.to)));
            }
            _ => {
                pre_skipped += 1;
                messages.push(format!("Skipped '{}': plan is out of date, re-plan first", item.from));
            }
        }
    }
    let (mut report, _) = execute_moves(moves, "organize", "organize");
    report.skipped += pre_skipped;
    report.messages.extend(messages);
    report
}

/// Move files into a folder. Relative destinations are relative to each file's volume.
pub fn move_files_to(file_ids: &[i64], destination: &str) -> Report {
    let moves: Vec<(i64, PathBuf)> = with_store(|s| {
        file_ids
            .iter()
            .filter_map(|id| s.files.get(*id))
            .map(|f| {
                let base = s
                    .volume_for_path(Path::new(&f.abs_path))
                    .and_then(|v| v.mount_path.clone())
                    .map(PathBuf::from)
                    .unwrap_or_else(|| Path::new(&f.abs_path).parent().map(Path::to_path_buf).unwrap_or_default());
                (f.id, resolve_dest(destination, &base).join(&f.name))
            })
            .collect()
    });
    let missing = file_ids.len() - moves.len();
    let (mut report, _) = execute_moves(moves, "move", "move");
    report.skipped += missing as u32;
    report
}

pub fn rename_file(file_id: i64, new_name: &str) -> Result<FileRow, String> {
    let name = validate_file_name(new_name)?;
    let from = with_store(|s| s.files.get(file_id).map(|f| PathBuf::from(&f.abs_path)))
        .ok_or_else(|| format!("File #{} is not in the catalog", file_id))?;
    let to = from.parent().unwrap_or(Path::new("")).join(&name);
    if from.file_name().map(|n| n.to_string_lossy() == name).unwrap_or(false) {
        return with_store(|s| s.files.get(file_id))
            .ok_or_else(|| "File vanished".to_string());
    }
    // Case-only rename on case-insensitive filesystems: go through a temp name.
    let case_only = same_file_path(&from, &to);
    if !case_only && to.exists() {
        return Err(format!("A file named '{}' already exists there", name));
    }
    if case_only {
        let tmp = from.with_file_name(format!(".arkiv-rename-{}", file_id));
        fs::rename(&from, &tmp).map_err(|e| e.to_string())?;
        if let Err(e) = fs::rename(&tmp, &to) {
            let _ = fs::rename(&tmp, &from);
            return Err(e.to_string());
        }
        let (_r, mut updated) = record_completed(vec![(file_id, from, to)], "rename", "rename");
        return updated.pop().ok_or_else(|| "File vanished".to_string());
    }
    let (report, mut updated) = execute_moves(vec![(file_id, to)], "rename", "rename");
    if report.ok == 1 {
        updated.pop().ok_or_else(|| "File vanished".to_string())
    } else {
        Err(report.messages.join("; "))
    }
}

/// Book-keeping for renames performed outside `execute_moves`.
fn record_completed(done: Vec<(i64, PathBuf, PathBuf)>, action: &str, prefix: &str) -> (Report, Vec<FileRow>) {
    let batch = generate_batch_uuid(prefix);
    let report = Report { ok: done.len() as u32, batch: batch.clone(), ..Default::default() };
    let updated = with_store_mut(|s| {
        let ts = now_ms();
        let mut entries = Vec::new();
        let mut updated = Vec::new();
        for (id, from, to) in &done {
            if let Some(row) = relocate_row(s, *id, to) {
                updated.push(row);
            }
            entries.push(OpLogEntry {
                batch: batch.clone(),
                file_id: *id,
                action: action.to_string(),
                from_abs_path: from.to_string_lossy().to_string(),
                to_abs_path: to.to_string_lossy().to_string(),
                ts,
                snapshot: None,
            });
        }
        record_batch(s, &batch, action, entries);
        updated
    });
    (report, updated)
}

/// Renames several files at once. Handles swaps / chains (a→b, b→a) safely by
/// going through temporary names.
pub fn batch_rename_files(items: &[RenameItem]) -> BatchRenameResult {
    let mut report = Report::default();
    let rows: HashMap<i64, PathBuf> = with_store(|s| {
        items
            .iter()
            .filter_map(|i| s.files.get(i.file_id).map(|f| (i.file_id, PathBuf::from(&f.abs_path))))
            .collect()
    });

    // Validate everything first.
    let mut planned: Vec<(i64, PathBuf, PathBuf)> = Vec::new();
    let mut targets: HashSet<String> = HashSet::new();
    let source_keys: HashSet<String> = rows.values().map(|p| path_key(p)).collect();
    for it in items {
        let Some(from) = rows.get(&it.file_id).cloned() else {
            report.skipped += 1;
            report.messages.push(format!("File #{} is not in the catalog", it.file_id));
            continue;
        };
        let name = match validate_file_name(&it.new_name) {
            Ok(n) => n,
            Err(e) => {
                report.failed += 1;
                report.messages.push(format!("{}: {}", from.display(), e));
                continue;
            }
        };
        let to = from.parent().unwrap_or(Path::new("")).join(&name);
        if from == to {
            report.skipped += 1;
            continue;
        }
        let tk = path_key(&to);
        if !targets.insert(tk.clone()) {
            report.failed += 1;
            report.messages.push(format!("Two files would be renamed to '{}'", name));
            continue;
        }
        if to.exists() && !source_keys.contains(&tk) {
            report.failed += 1;
            report.messages.push(format!("'{}' already exists", to.display()));
            continue;
        }
        if !from.exists() {
            report.failed += 1;
            report.messages.push(format!("'{}' no longer exists on disk", from.display()));
            continue;
        }
        planned.push((it.file_id, from, to));
    }

    // Phase 1: move to temp names. Phase 2: temp → final.
    let mut staged: Vec<(i64, PathBuf, PathBuf, PathBuf)> = Vec::new();
    for (id, from, to) in planned {
        let tmp = from.with_file_name(format!(".arkiv-rename-{}-{}", id, now_ms()));
        match fs::rename(&from, &tmp) {
            Ok(()) => staged.push((id, from, tmp, to)),
            Err(e) => {
                report.failed += 1;
                report.messages.push(format!("Failed to rename '{}': {}", from.display(), e));
            }
        }
    }
    let mut done = Vec::new();
    for (id, from, tmp, to) in staged {
        if to.exists() {
            let _ = fs::rename(&tmp, &from);
            report.failed += 1;
            report.messages.push(format!("'{}' already exists", to.display()));
            continue;
        }
        match fs::rename(&tmp, &to) {
            Ok(()) => done.push((id, from, to)),
            Err(e) => {
                let _ = fs::rename(&tmp, &from);
                report.failed += 1;
                report.messages.push(format!("Failed to rename '{}': {}", from.display(), e));
            }
        }
    }

    let (rec, updated_files) = record_completed(done, "rename", "rename");
    report.ok = rec.ok;
    report.batch = rec.batch;
    BatchRenameResult { report, updated_files }
}

// ==================== Trash ====================

/// Trash folder for a file: `<volume>/.arkiv_trash/<batch>` when writable
/// (fast same-volume rename), otherwise `<data dir>/trash/<batch>`.
fn trash_dir_for(s: &Store, abs: &Path, batch: &str) -> PathBuf {
    if let Some(mount) = s.volume_for_path(abs).and_then(|v| v.mount_path.clone()) {
        let dir = Path::new(&mount).join(".arkiv_trash").join(batch);
        if fs::create_dir_all(&dir).is_ok() {
            return dir;
        }
    }
    crate::config::determine_data_dir().join("trash").join(batch)
}

/// Moves files into Arkiv's safe trash and removes them from the index.
/// Fully undoable from the batch history.
pub fn trash_selected_files(file_ids: &[i64]) -> Report {
    let batch = generate_batch_uuid("trash");
    let mut report = Report { batch: batch.clone(), ..Default::default() };

    let plan: Vec<(FileRow, PathBuf)> = with_store(|s| {
        file_ids
            .iter()
            .filter_map(|id| s.files.get(*id))
            .map(|f| {
                let dir = trash_dir_for(s, Path::new(&f.abs_path), &batch);
                (f.clone(), dir.join(format!("{}_{}", f.id, f.name)))
            })
            .collect()
    });
    report.skipped += (file_ids.len() - plan.len()) as u32;

    let mut trashed: Vec<(FileRow, PathBuf)> = Vec::new();
    let mut vanished: Vec<i64> = Vec::new();
    for (row, dest) in plan {
        let src = PathBuf::from(&row.abs_path);
        if !src.exists() {
            // Already gone: drop the stale catalog entry.
            vanished.push(row.id);
            report.skipped += 1;
            report.messages.push(format!("'{}' was already missing; removed from catalog", row.name));
            continue;
        }
        match move_file_cross_or_same_volume(&src, &dest) {
            Ok(()) => {
                report.ok += 1;
                if let Some(picture) = crate::preview::kept_picture(&src, row.size, row.mtime_ns) {
                    let _ = fs::remove_file(picture);
                }
                trashed.push((row, dest));
            }
            Err(e) => {
                report.failed += 1;
                report.messages.push(format!("Failed to trash '{}': {}", row.name, e));
            }
        }
    }

    with_store_mut(|s| {
        let ts = now_ms();
        let ids: HashSet<i64> = trashed.iter().map(|(r, _)| r.id).chain(vanished.iter().copied()).collect();
        s.files.retain(|f| !ids.contains(&f.id));
        let entries = trashed
            .into_iter()
            .map(|(row, dest)| OpLogEntry {
                batch: batch.clone(),
                file_id: row.id,
                action: "trash".into(),
                from_abs_path: row.abs_path.clone(),
                to_abs_path: dest.to_string_lossy().to_string(),
                ts,
                snapshot: Some(row),
            })
            .collect();
        record_batch(s, &batch, "trash", entries);
    });
    report
}

// ==================== Undo / history ====================

pub fn undo_operation_batch(batch: &str) -> Report {
    let mut report = Report { batch: batch.to_string(), ..Default::default() };
    let (entries, already_undone) = with_store(|s| {
        (
            s.op_log.iter().filter(|e| e.batch == batch).cloned().collect::<Vec<_>>(),
            s.batches.iter().any(|b| b.batch == batch && b.undone),
        )
    });
    if already_undone {
        report.messages.push("This batch was already undone".into());
        return report;
    }
    if entries.is_empty() {
        report.messages.push(format!("No operations found for batch '{}'", batch));
        return report;
    }

    // Newest first. Progress is committed every few hundred files, so a crash
    // or power cut part-way leaves the catalog matching the disk and Undo can
    // simply be pressed again.
    const CHUNK: usize = 500;
    let mut restored_total = 0u32;
    let mut trash_dirs: HashSet<PathBuf> = HashSet::new();
    let ordered: Vec<OpLogEntry> = entries.into_iter().rev().collect();
    for chunk in ordered.chunks(CHUNK) {
        let mut restored: Vec<OpLogEntry> = Vec::new();
        let mut settled: Vec<OpLogEntry> = Vec::new();
        for e in chunk {
            if e.action == MKDIR {
                // A folder the operation created: remove it if it is empty again.
                let _ = fs::remove_dir(&e.to_abs_path);
                settled.push(e.clone());
                continue;
            }
            let original = Path::new(&e.from_abs_path);
            let current = Path::new(&e.to_abs_path);
            let case_only = same_file_path(original, current);
            if original.exists() && !case_only {
                if !current.exists() {
                    // Already back where it was (an earlier undo stopped
                    // before it could record this one).
                    report.ok += 1;
                    restored.push(e.clone());
                    continue;
                }
                report.skipped += 1;
                report.messages.push(format!("Skipped '{}': that path is occupied again", e.from_abs_path));
                continue;
            }
            if !current.exists() {
                report.failed += 1;
                report.messages.push(format!("Cannot restore '{}': '{}' is missing", e.from_abs_path, e.to_abs_path));
                continue;
            }
            let res = if case_only {
                let tmp = current.with_file_name(format!(".arkiv-undo-{}", e.file_id));
                fs::rename(current, &tmp).and_then(|_| fs::rename(&tmp, original))
            } else {
                move_file_cross_or_same_volume(current, original)
            };
            match res {
                Ok(()) => {
                    report.ok += 1;
                    restored.push(e.clone());
                }
                Err(err) => {
                    report.failed += 1;
                    report.messages.push(format!("Failed to restore '{}': {}", e.from_abs_path, err));
                }
            }
        }
        for e in &restored {
            if e.action == "trash" {
                if let Some(dir) = Path::new(&e.to_abs_path).parent() {
                    trash_dirs.insert(dir.to_path_buf());
                }
            }
        }
        if restored.is_empty() && settled.is_empty() {
            continue;
        }
        restored_total += restored.len() as u32;
        with_store_mut(|s| {
            for e in &restored {
                let original = PathBuf::from(&e.from_abs_path);
                if let Some(mut snap) = e.snapshot.clone() {
                    if s.files.contains(snap.id) {
                        snap.id = s.alloc_file_id();
                    }
                    let id = s.files.push(snap);
                    relocate_row(s, id, &original);
                } else {
                    relocate_row(s, e.file_id, &original);
                }
            }
            // What is back no longer needs undoing.
            let done: HashSet<(i64, &str, &str)> = restored
                .iter()
                .chain(settled.iter())
                .map(|e| (e.file_id, e.action.as_str(), e.to_abs_path.as_str()))
                .collect();
            s.op_log.retain(|e| {
                e.batch != batch || !done.contains(&(e.file_id, e.action.as_str(), e.to_abs_path.as_str()))
            });
        });
    }

    with_store_mut(|s| {
        if let Some(b) = s.batches.iter_mut().find(|b| b.batch == batch) {
            if report.failed == 0 {
                b.undone = true;
            } else {
                // Partially undone: what is left is what still needs restoring.
                b.count = b.count.saturating_sub(restored_total);
            }
        }
    });

    // Clean up empty trash folders.
    for dir in trash_dirs {
        let _ = fs::remove_dir(dir);
    }
    report
}

pub fn list_operation_batches(limit: u32) -> Vec<BatchInfo> {
    with_store(|s| {
        let mut list = s.batches.clone();
        list.sort_by(|a, b| b.ts.cmp(&a.ts));
        if limit > 0 && (limit as usize) < list.len() {
            list.truncate(limit as usize);
        }
        for b in list.iter_mut() {
            b.items = s
                .op_log
                .iter()
                .filter(|e| e.batch == b.batch && e.action != MKDIR)
                .take(200)
                .map(|e| BatchMoveRecord {
                    file_id: e.file_id,
                    original_path: e.from_abs_path.clone(),
                    new_path: e.to_abs_path.clone(),
                })
                .collect();
        }
        list
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::isolated_store;
    use crate::volume::DriveInfo;
    use tempfile::tempdir;

    fn setup(dir: &Path, names: &[&str]) -> Vec<i64> {
        with_store_mut(|s| {
            s.drives.push(DriveInfo {
                id: 1,
                mount_path: Some(dir.to_string_lossy().to_string()),
                ..Default::default()
            });
            names
                .iter()
                .map(|n| {
                    let p = dir.join(n);
                    fs::write(&p, format!("content of {}", n)).unwrap();
                    let id = s.alloc_file_id();
                    s.files.push(FileRow {
                        id,
                        volume_id: 1,
                        rel_path: n.to_string(),
                        parent_path: "/".into(),
                        name: n.to_string(),
                        ext: Path::new(n).extension().map(|e| e.to_string_lossy().to_string()),
                        size: 10,
                        abs_path: p.to_string_lossy().to_string(),
                        ..Default::default()
                    });
                    id
                })
                .collect()
        })
    }

    #[test]
    fn trash_and_undo_restores_file_and_catalog_row() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let vol = t.path().join("vol");
        fs::create_dir_all(&vol).unwrap();
        let ids = setup(&vol, &["a.txt", "b.txt"]);
        crate::tags::create_new_tag("keep".into(), None, None).unwrap();
        crate::tags::tag_file_ids(&[ids[0]], 1).unwrap();

        let rep = trash_selected_files(&[ids[0]]);
        assert_eq!(rep.ok, 1, "{:?}", rep.messages);
        assert!(!vol.join("a.txt").exists());
        assert_eq!(with_store(|s| s.files.len()), 1);

        let undo = undo_operation_batch(&rep.batch);
        assert_eq!(undo.ok, 1, "{:?}", undo.messages);
        assert_eq!(fs::read_to_string(vol.join("a.txt")).unwrap(), "content of a.txt");
        let row = with_store(|s| s.files.get(ids[0])).unwrap();
        assert_eq!(row.tag_ids, vec![1], "tags survive trash + undo");
        assert!(list_operation_batches(10)[0].undone);
        // second undo is a no-op
        assert_eq!(undo_operation_batch(&rep.batch).ok, 0);
    }

    #[test]
    fn organize_by_rule_chain_apply_and_undo() {
        use crate::rules::OrganizeRule;
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let vol = t.path().join("vol");
        fs::create_dir_all(&vol).unwrap();
        let ids = setup(&vol, &["Screenshot 01.png", "trip.jpg", "invoice-2024.pdf", "notes.txt"]);
        with_store_mut(|s| { s.files.update_where(|_| true, |f| f.kind = f.ext.as_deref().map(determine_kind)); });
        let opts = OrganizeOptions {
            rules: vec![
                OrganizeRule { name: "Screens".into(), enabled: true, name_pattern: Some("^screenshot".into()), folder: "Screenshots".into(), ..Default::default() },
                OrganizeRule { name: "Photos".into(), enabled: true, kinds: vec![Kind::Image], folder: "Photos/{year}".into(), ..Default::default() },
                OrganizeRule { name: "Bills".into(), enabled: true, name_pattern: Some(r"invoice-\d{4}".into()), folder: "Bills/{ext}".into(), ..Default::default() },
            ],
            ..Default::default()
        };
        let plan = plan_organization_with_options(&ids, "rules", "sorted", &opts).unwrap();
        let status = |i: usize| plan.iter().find(|p| p.file_id == ids[i]).unwrap().status;
        assert_eq!(status(3), PlanStatus::SkipNoRule, "no rule matches notes.txt");
        let rep = apply_organization(&plan);
        assert_eq!(rep.ok, 3, "{:?}", rep.messages);
        let year = timestamp_to_year_month(with_store(|s| s.files.get(ids[1]).unwrap().mtime_ns) / 1_000_000_000).0;
        assert!(vol.join("sorted/Screenshots/Screenshot 01.png").exists());
        assert!(vol.join(format!("sorted/Photos/{year}/trip.jpg")).exists());
        assert!(vol.join("sorted/Bills/pdf/invoice-2024.pdf").exists());
        assert!(vol.join("notes.txt").exists());

        // A catch-all folder picks up the rest.
        let opts2 = OrganizeOptions { unmatched_folder: Some("Other/{kind}".into()), ..opts.clone() };
        let plan2 = plan_organization_with_options(&[ids[3]], "rules", "sorted", &opts2).unwrap();
        assert!(plan2[0].to.replace('\\', "/").ends_with("sorted/Other/Documents/notes.txt"), "{}", plan2[0].to);

        // A bad pattern is refused before anything is planned.
        let bad = OrganizeOptions { rules: vec![OrganizeRule { enabled: true, name_pattern: Some("[".into()), ..Default::default() }], ..Default::default() };
        assert!(plan_organization_with_options(&ids, "rules", "sorted", &bad).unwrap_err().contains("invalid name pattern"));

        let undo = undo_operation_batch(&rep.batch);
        assert_eq!(undo.ok, 3, "{:?}", undo.messages);
        assert!(vol.join("trip.jpg").exists() && vol.join("Screenshot 01.png").exists());
    }

    #[test]
    fn organize_by_kind_and_undo() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let vol = t.path().join("vol");
        fs::create_dir_all(&vol).unwrap();
        let ids = setup(&vol, &["p.jpg", "d.pdf"]);
        with_store_mut(|s| { s.files.update_where(|_| true, |f| f.kind = f.ext.as_deref().map(determine_kind)); });

        let plan = plan_organization(&ids, "kind", "/organized").unwrap();
        assert!(plan.iter().all(|p| p.status == PlanStatus::Move));
        let rep = apply_organization(&plan);
        assert_eq!(rep.ok, 2, "{:?}", rep.messages);
        assert!(vol.join("organized/Images/p.jpg").exists());
        assert!(vol.join("organized/PDFs/d.pdf").exists());
        let row = with_store(|s| s.files.get(ids[0])).unwrap();
        assert_eq!(row.rel_path, "organized/Images/p.jpg");
        assert_eq!(row.parent_path, "organized/Images");

        let undo = undo_operation_batch(&rep.batch);
        assert_eq!(undo.ok, 2);
        assert!(vol.join("p.jpg").exists());
    }

    #[test]
    fn organize_by_tag_priority_category_and_untagged() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let vol = t.path().join("vol");
        fs::create_dir_all(&vol).unwrap();
        let ids = setup(&vol, &["a.jpg", "b.jpg", "c.jpg"]);
        let trip = crate::tags::create_new_tag("Trip: Oslo".into(), Some("Places".into()), None).unwrap();
        let fav = crate::tags::create_new_tag("Favourites".into(), None, None).unwrap();
        crate::tags::tag_file_ids(&[ids[0], ids[1]], trip.id).unwrap();
        crate::tags::tag_file_ids(&[ids[1]], fav.id).unwrap();

        // Priority: Favourites first, so b.jpg (both tags) lands in Favourites.
        let opts = OrganizeOptions {
            tag_ids: vec![fav.id, trip.id],
            nest_by_category: true,
            untagged_folder: None,
            ..Default::default()
        };
        let plan = plan_organization_with_options(&ids, "tag", "sorted", &opts).unwrap();
        let by_id = |id: i64| plan.iter().find(|p| p.file_id == id).unwrap().clone();
        assert!(by_id(ids[0]).to.replace('\\', "/").ends_with("sorted/Places/Trip_ Oslo/a.jpg"));
        assert!(by_id(ids[1]).to.replace('\\', "/").ends_with("sorted/Favourites/b.jpg"));
        assert_eq!(by_id(ids[2]).status, PlanStatus::SkipNoTag);

        let rep = apply_organization(&plan);
        assert_eq!(rep.ok, 2, "{:?}", rep.messages);
        assert_eq!(rep.skipped, 1);
        assert!(vol.join("sorted/Places/Trip_ Oslo/a.jpg").exists());
        assert!(vol.join("c.jpg").exists(), "untagged file stays put");

        // With an untagged folder, leftovers are collected too.
        let opts = OrganizeOptions { untagged_folder: Some("Untagged".into()), ..opts };
        let plan = plan_organization_with_options(&[ids[2]], "tag", "sorted", &opts).unwrap();
        assert_eq!(plan[0].status, PlanStatus::Move);
        assert!(plan[0].to.replace('\\', "/").ends_with("sorted/Untagged/c.jpg"));

        // No tags chosen and none exist → clear error.
        crate::tags::delete_existing_tag(trip.id);
        crate::tags::delete_existing_tag(fav.id);
        assert!(plan_organization_with_options(&ids, "tag", "x", &OrganizeOptions::default()).is_err());
    }

    #[test]
    fn folder_names_are_sanitized() {
        assert_eq!(folder_name_for("a/b\\c"), "a_b_c");
        assert_eq!(folder_name_for("  ..hidden.  "), "hidden");
        assert_eq!(folder_name_for("   "), "_");
    }

    #[test]
    fn tampered_plan_is_rejected() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let vol = t.path().join("vol");
        fs::create_dir_all(&vol).unwrap();
        let ids = setup(&vol, &["a.txt"]);
        fs::write(vol.join("secret.txt"), "x").unwrap();
        let plan = vec![PlanItem {
            file_id: ids[0],
            from: vol.join("secret.txt").to_string_lossy().to_string(),
            to: vol.join("stolen.txt").to_string_lossy().to_string(),
            status: PlanStatus::Move,
        }];
        let rep = apply_organization(&plan);
        assert_eq!(rep.ok, 0);
        assert!(vol.join("secret.txt").exists());
    }

    #[test]
    fn move_rename_and_swap() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let vol = t.path().join("vol");
        fs::create_dir_all(&vol).unwrap();
        let ids = setup(&vol, &["a.txt", "b.txt"]);

        let rep = move_files_to(&[ids[0]], "Docs/Work");
        assert_eq!(rep.ok, 1, "{:?}", rep.messages);
        assert!(vol.join("Docs/Work/a.txt").exists());

        let r = rename_file(ids[0], "renamed.txt").unwrap();
        assert_eq!(r.name, "renamed.txt");
        assert!(vol.join("Docs/Work/renamed.txt").exists());
        assert!(rename_file(ids[0], "../x").is_err());

        // swap names within one batch
        fs::write(vol.join("c.txt"), "C").unwrap();
        let more = setup(&vol, &["x.txt", "y.txt"]);
        let res = batch_rename_files(&[
            RenameItem { file_id: more[0], new_name: "y.txt".into() },
            RenameItem { file_id: more[1], new_name: "x.txt".into() },
        ]);
        assert_eq!(res.report.ok, 2, "{:?}", res.report.messages);
        assert_eq!(fs::read_to_string(vol.join("y.txt")).unwrap(), "content of x.txt");
        assert_eq!(fs::read_to_string(vol.join("x.txt")).unwrap(), "content of y.txt");
    }
}
