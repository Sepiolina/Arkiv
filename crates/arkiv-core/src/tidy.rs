//! "Tidy up": sort a whole drive (or one folder of it) into a few big group
//! folders — by type, by date, by tag or by the user's own groups.
//!
//! Made to be hard to get wrong:
//!
//! * **Look first.** [`plan_tidy`] moves nothing. It returns a short summary
//!   (each group with its count, size and a few names, plus what stays and
//!   why); the full list of moves stays on this side under a plan id.
//! * **Nothing is lost or overwritten.** Files keep their names. A name that
//!   is taken gets " (2)". By default each file keeps its folder inside its
//!   group (`Pictures/Holiday 2019/IMG_0001.jpg`), so albums stay together.
//! * **Programs and projects are left whole.** A folder that looks like an
//!   installed program, a code project or a library package (`.app`,
//!   `.photoslibrary`, …) is never split up. Hidden, system and unfinished
//!   files (downloads in progress, Office lock files) stay too.
//! * **Crash safe.** Each chunk of moves is written to the catalog's undo log
//!   *before* the files move and confirmed after. If the app or the computer
//!   stops part-way, [`recover_interrupted`] works out from the disk which
//!   moves happened and repairs the catalog, so Undo still puts everything
//!   back.
//! * **Exact undo.** Folders the tidy created are recorded and removed again
//!   by Undo (only when empty). Folders it emptied come back with the files.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::organize::{
    folder_name_for, generate_batch_uuid, move_file_cross_or_same_volume, now_ms, prune_history,
    relocate_row, same_file_path, timestamp_to_ymd, BatchInfo, OpLogEntry, MKDIR,
};
use crate::query::{FileRow, Kind};
use crate::store::{with_store, with_store_mut};
use crate::walk::{is_within, path_key, ExemptSet};

/// History action of a tidy batch.
pub const ACTION: &str = "tidy";
/// Default name of the folder everything is sorted into.
pub const DEFAULT_FOLDER: &str = "Sorted";
/// Marker kept next to the catalog while a tidy runs (names the batch).
const RUNNING_MARKER: &str = "tidy-in-progress.json";
/// Moves per catalog commit.
const CHUNK: usize = 256;
/// Names shown per group in the preview.
const SAMPLES: usize = 6;

static CANCEL: AtomicBool = AtomicBool::new(false);
/// Tests: after this many moves, stop (or crash, with `TEST_CRASH`).
#[cfg(test)]
static TEST_STOP_AFTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
#[cfg(test)]
static TEST_CRASH: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);
/// The last plan made, waiting for "Tidy up".
static PLAN: Mutex<Option<StoredPlan>> = Mutex::new(None);

/// Ask a running tidy to stop after the file it is moving.
pub fn cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

pub fn is_running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

struct RunGuard;

impl RunGuard {
    fn acquire() -> Result<RunGuard, String> {
        if RUNNING.swap(true, Ordering::SeqCst) {
            return Err("Already tidying. Wait for it to finish.".into());
        }
        CANCEL.store(false, Ordering::SeqCst);
        Ok(RunGuard)
    }
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

// ==================== Request ====================

/// How files are grouped.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TidyHow {
    /// Pictures, Videos, Music, Documents, …
    #[default]
    Type,
    /// Year, then month (or just year), from the file's date.
    Date,
    /// One folder per tag.
    Tag,
    /// The user's own groups.
    Groups,
}

/// A group the user made: a name plus what belongs in it. A file belongs if
/// it matches **any** of the lists (its kind, extension, a tag or a word in
/// its name). The first group a file belongs to wins.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TidyGroup {
    pub name: String,
    /// Emoji shown in the app.
    pub icon: Option<String>,
    pub kinds: Vec<Kind>,
    /// Without the dot, any case.
    pub extensions: Vec<String>,
    pub tag_ids: Vec<i64>,
    /// Words in the file name, any case.
    pub words: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TidyRequest {
    /// The catalog folder (drive) to tidy.
    pub root_id: i64,
    /// Only this folder inside it (absolute path). `None` = the whole thing.
    pub inside: Option<String>,
    pub how: TidyHow,
    /// Date: "2024" instead of "2024/03 March".
    pub years_only: bool,
    /// Tag: these tags, first one a file has wins. Empty = every tag.
    pub tag_ids: Vec<i64>,
    /// Groups: the user's groups, in order.
    pub groups: Vec<TidyGroup>,
    /// Keep each file's folder inside its group (keeps albums together).
    pub keep_folders: bool,
    /// The folder everything goes into, inside the chosen place.
    pub folder_name: String,
    /// Tag / Groups: folder for files that fit no group. `None` = they stay.
    pub others_folder: Option<String>,
    /// Remove folders the tidy left empty.
    pub remove_empty_folders: bool,
}

impl Default for TidyRequest {
    fn default() -> Self {
        TidyRequest {
            root_id: 0,
            inside: None,
            how: TidyHow::Type,
            years_only: false,
            tag_ids: Vec::new(),
            groups: Vec::new(),
            keep_folders: true,
            folder_name: DEFAULT_FOLDER.into(),
            others_folder: None,
            remove_empty_folders: true,
        }
    }
}

// ==================== Plan ====================

/// Why a file stays where it is.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum StayReason {
    /// Already inside the folder everything is sorted into.
    AlreadySorted,
    /// Fits no group (Tag / Groups without an "everything else" folder).
    NoGroup,
    /// Part of a program, code project or library package.
    AppOrProject,
    /// Hidden, system or unfinished (download in progress, lock file).
    Hidden,
    /// Not on the disk right now.
    Missing,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyGroupPreview {
    /// Display name ("Pictures", "2024 · March", a tag's name).
    pub name: String,
    /// Where it goes, relative to the chosen place, `/`-separated.
    pub folder: String,
    /// What the app draws: a kind ("image", "video", …), "date", "tag",
    /// "group" or "others".
    pub key: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub files: u64,
    pub bytes: u64,
    pub samples: Vec<String>,
    /// A few file ids, for thumbnails.
    pub sample_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyStay {
    pub reason: StayReason,
    pub files: u64,
    pub bytes: u64,
    pub samples: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyExample {
    pub from: String,
    pub to: String,
}

/// What [`plan_tidy`] shows before anything moves.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyPlan {
    pub plan_id: String,
    /// The chosen place.
    pub place: String,
    /// The folder everything goes into.
    pub dest: String,
    /// Files in the place.
    pub total_files: u64,
    pub moving_files: u64,
    pub moving_bytes: u64,
    pub groups: Vec<TidyGroupPreview>,
    pub staying: Vec<TidyStay>,
    /// Files that get " (2)" because their name is taken.
    pub renamed: u64,
    /// A few "before → after" paths, relative to the place.
    pub examples: Vec<TidyExample>,
}

#[derive(Debug, Clone)]
struct Move {
    id: i64,
    from: PathBuf,
    to: PathBuf,
    size: u64,
    /// Got a " (2)" name at planning time.
    renamed: bool,
}

struct StoredPlan {
    id: String,
    place: PathBuf,
    dest: PathBuf,
    moves: Vec<Move>,
    remove_empty: bool,
}

/// One group a file can go to.
struct Target {
    preview: TidyGroupPreview,
    /// Relative folder under the destination.
    rel: PathBuf,
}

/// File types, in the order they are shown.
fn type_targets() -> Vec<(&'static str, &'static str)> {
    vec![
        ("image", "Pictures"),
        ("video", "Videos"),
        ("audio", "Music"),
        ("doc", "Documents"),
        ("archive", "Archives"),
        ("code", "Code"),
        ("program", "Programs"),
        ("other", "Other"),
    ]
}

/// Installers and programs (their kind is "other" in the catalog).
fn is_program_ext(ext: &str) -> bool {
    matches!(
        ext,
        "exe" | "msi" | "msix" | "appx" | "dmg" | "pkg" | "deb" | "rpm" | "apk" | "appimage" | "flatpak" | "snap"
    )
}

fn type_key(row: &FileRow) -> &'static str {
    let ext = row.ext.as_deref().unwrap_or("").to_lowercase();
    let kind = row.kind.or_else(|| row.ext.as_deref().map(crate::query::determine_kind));
    match kind {
        Some(Kind::Image) => "image",
        Some(Kind::Video) => "video",
        Some(Kind::Audio) => "audio",
        Some(Kind::Pdf) | Some(Kind::Doc) => "doc",
        Some(Kind::Archive) => "archive",
        Some(Kind::Code) => "code",
        _ if is_program_ext(&ext) => "program",
        _ => "other",
    }
}

/// Folder names that already mean a type group ("Photos" in Pictures), so
/// keeping folders does not give `Pictures/Photos/…` or `Videos/Videos/…`.
fn same_as_group(folder: &str, key: &str, group_folder: &str) -> bool {
    let f = folder.trim().to_lowercase();
    if f == group_folder.to_lowercase() {
        return true;
    }
    let words: &[&str] = match key {
        "image" => &["pictures", "picture", "photos", "photo", "images", "image", "pics", "imgs"],
        "video" => &["videos", "video", "movies", "movie", "films", "clips"],
        "audio" => &["music", "audio", "songs", "sounds"],
        "doc" => &["documents", "document", "docs", "papers"],
        "archive" => &["archives", "archive", "zips", "zip files"],
        "program" => &["programs", "apps", "applications", "installers"],
        _ => &[],
    };
    words.contains(&f.as_str())
}

const MONTHS: [&str; 12] = [
    "January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
    "November", "December",
];

/// Names of files that are hidden, belong to the system, or are still being
/// written by another program.
fn is_hidden_or_unfinished(name: &str) -> bool {
    let lower = name.to_lowercase();
    name.starts_with('.')
        || name.starts_with("~$")
        || name.starts_with('$')
        || matches!(lower.as_str(), "thumbs.db" | "ehthumbs.db" | "desktop.ini" | "icon\r" | ".ds_store")
        || lower.ends_with(crate::relocate::PART_SUFFIX)
        || lower == crate::transfer::LOG
        || [".crdownload", ".part", ".partial", ".download", ".opdownload", ".tmp", ".lock"]
            .iter()
            .any(|s| lower.ends_with(s))
}

/// File names that mark a folder as a code project or an installed program.
fn is_project_marker(name: &str) -> bool {
    let lower = name.to_lowercase();
    matches!(
        lower.as_str(),
        "package.json"
            | "cargo.toml"
            | "go.mod"
            | "pom.xml"
            | "build.gradle"
            | "build.gradle.kts"
            | "cmakelists.txt"
            | "makefile"
            | "setup.py"
            | "pyproject.toml"
            | "composer.json"
            | "gemfile"
            | "mix.exs"
            | "pubspec.yaml"
            | "info.plist"
    ) || lower.ends_with(".sln")
        || lower.ends_with(".csproj")
        || lower.ends_with(".vcxproj")
}

/// Folder names that are really one thing to the user (macOS packages and
/// app libraries): never split.
fn is_package_dir(name: &str) -> bool {
    let lower = name.to_lowercase();
    [
        ".app", ".photoslibrary", ".fcpbundle", ".lrdata", ".lrlibrary", ".bundle", ".framework",
        ".xcodeproj", ".xcworkspace", ".pkg", ".musiclibrary", ".tvlibrary", ".imovielibrary",
        ".aplibrary", ".logicx", ".band", ".rtfd", ".pages", ".numbers", ".key", ".sparsebundle",
    ]
    .iter()
    .any(|s| lower.ends_with(s))
}

/// `file` relative to `place`, if it lies inside it.
fn rel_within(place: &Path, file: &Path) -> Option<PathBuf> {
    if let Ok(r) = file.strip_prefix(place) {
        return Some(r.to_path_buf());
    }
    // Same folder written differently (case on Windows / macOS, separators).
    let pk = path_key(place);
    if !is_within(&path_key(file), &pk) {
        return None;
    }
    let skip = place.components().filter(|c| !matches!(c, Component::CurDir)).count();
    Some(file.components().skip(skip).collect())
}

/// `name (2).ext`, `name (3).ext`, … for a taken name.
fn numbered(path: &Path, n: u32) -> PathBuf {
    let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let name = match path.extension() {
        Some(e) if !stem.is_empty() => format!("{} ({}).{}", stem, n, e.to_string_lossy()),
        _ => format!("{} ({})", path.file_name().map(|s| s.to_string_lossy()).unwrap_or_default(), n),
    };
    path.with_file_name(name)
}

/// Remembers which folders exist, so planning stats each folder once.
#[derive(Default)]
struct DirCache {
    known: HashMap<PathBuf, bool>,
}

impl DirCache {
    fn exists(&mut self, dir: &Path) -> bool {
        if let Some(e) = self.known.get(dir) {
            return *e;
        }
        let e = dir.is_dir();
        self.known.insert(dir.to_path_buf(), e);
        e
    }

    /// Could a file be at `p` right now?
    fn taken_on_disk(&mut self, p: &Path) -> bool {
        match p.parent() {
            Some(parent) if !self.exists(parent) => false,
            _ => p.symlink_metadata().is_ok(),
        }
    }
}

/// A free name for `want`: not on disk and not planned for another file.
fn free_target(want: PathBuf, planned: &mut HashSet<String>, dirs: &mut DirCache) -> (PathBuf, bool) {
    let mut to = want.clone();
    let mut n = 1;
    loop {
        let key = path_key(&to);
        if !planned.contains(&key) && !dirs.taken_on_disk(&to) {
            planned.insert(key);
            return (to, n > 1);
        }
        n += 1;
        to = numbered(&want, n);
    }
}

/// Where the chosen place is and where its files go.
fn resolve_place(req: &TidyRequest) -> Result<(PathBuf, PathBuf, i64), String> {
    let root = with_store(|s| s.roots.iter().find(|r| r.id == req.root_id).cloned())
        .ok_or_else(|| "That folder is no longer in your Library".to_string())?;
    let root_path = PathBuf::from(&root.rel_path);
    if !root_path.is_dir() {
        let name = root.alias.clone().unwrap_or_else(|| root.rel_path.clone());
        return Err(format!("Can't find {}. Plug the drive in, then try again.", name));
    }
    let place = match req.inside.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(inside) => {
            // Written the way the drive's files are (symlinks resolved, as
            // when the drive was added).
            let p = crate::walk::canonical(Path::new(inside));
            if rel_within(&root_path, &p).is_none() {
                return Err("That folder is not inside the chosen drive".into());
            }
            if !p.is_dir() {
                return Err(format!("Can't find the folder {}", p.display()));
            }
            p
        }
        None => root_path,
    };
    let folder = folder_name_for(if req.folder_name.trim().is_empty() { DEFAULT_FOLDER } else { &req.folder_name });
    let dest = place.join(&folder);
    if dest.exists() && !dest.is_dir() {
        return Err(format!("There is already a file called \"{}\" here. Pick another folder name.", folder));
    }
    Ok((place, dest, root.volume_id))
}

/// Works out where every file in the chosen place would go. Moves nothing.
pub fn plan_tidy(req: &TidyRequest) -> Result<TidyPlan, String> {
    let (place, dest, volume_id) = resolve_place(req)?;
    let place_key = path_key(&place);
    let dest_key = path_key(&dest);

    // Every catalog file inside the place, in path order.
    let mut rows: Vec<FileRow> = with_store(|s| {
        s.files.select("(files.volume_id = ?1 OR files.root_id = ?2)", &[&volume_id, &req.root_id])
    });
    rows.retain(|r| is_within(&path_key(Path::new(&r.abs_path)), &place_key));
    rows.sort_by(|a, b| a.abs_path.cmp(&b.abs_path));

    let tags = with_store(|s| s.tags.clone());
    let exempt = ExemptSet::from_config();

    // ---- groups ----
    let mut targets: Vec<Target> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut add_target = |targets: &mut Vec<Target>, key: String, preview: TidyGroupPreview, rel: PathBuf| -> usize {
        *index.entry(key).or_insert_with(|| {
            targets.push(Target { preview, rel });
            targets.len() - 1
        })
    };
    let others_name = req
        .others_folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(folder_name_for);

    // Tag mode: tags in priority order, folder names made unique.
    let tag_order: Vec<crate::tags::Tag> = if req.how == TidyHow::Tag {
        let mut list: Vec<crate::tags::Tag> = if req.tag_ids.is_empty() {
            let mut all = tags.clone();
            all.sort_by_key(|t| t.name.to_lowercase());
            all
        } else {
            req.tag_ids.iter().filter_map(|id| tags.iter().find(|t| t.id == *id).cloned()).collect()
        };
        list.dedup_by_key(|t| t.id);
        if list.is_empty() {
            return Err("Make a tag first, or pick another way to sort".into());
        }
        list
    } else {
        Vec::new()
    };
    let tag_folder: HashMap<i64, String> = {
        let mut used: HashMap<String, u32> = HashMap::new();
        tag_order
            .iter()
            .map(|t| {
                let base = folder_name_for(&t.name);
                let n = used.entry(base.to_lowercase()).or_insert(0);
                *n += 1;
                let name = match (*n, t.category.as_deref().filter(|c| !c.trim().is_empty())) {
                    (1, _) => base,
                    (_, Some(c)) => format!("{} ({})", base, folder_name_for(c)),
                    (k, None) => format!("{} ({})", base, k),
                };
                (t.id, name)
            })
            .collect()
    };
    let tag_rank: HashMap<i64, usize> = tag_order.iter().enumerate().map(|(i, t)| (t.id, i)).collect();

    // Groups mode.
    let groups: Vec<(TidyGroup, String, HashSet<String>, Vec<String>)> = if req.how == TidyHow::Groups {
        let mut used = HashSet::new();
        let list: Vec<_> = req
            .groups
            .iter()
            .filter(|g| !g.name.trim().is_empty())
            .map(|g| {
                let mut folder = folder_name_for(&g.name);
                let mut n = 2;
                while !used.insert(folder.to_lowercase()) {
                    folder = format!("{} ({})", folder_name_for(&g.name), n);
                    n += 1;
                }
                let exts: HashSet<String> = g
                    .extensions
                    .iter()
                    .map(|e| e.trim().trim_start_matches('.').to_lowercase())
                    .filter(|e| !e.is_empty())
                    .collect();
                let words: Vec<String> =
                    g.words.iter().map(|w| w.trim().to_lowercase()).filter(|w| !w.is_empty()).collect();
                (g.clone(), folder, exts, words)
            })
            .collect();
        if list.is_empty() {
            return Err("Make at least one group first".into());
        }
        list
    } else {
        Vec::new()
    };

    // ---- programs and projects: folders that must stay whole ----
    let mut protected: HashMap<PathBuf, bool> = HashMap::new();
    {
        let mut has_exe: HashSet<PathBuf> = HashSet::new();
        let mut dlls: HashMap<PathBuf, u32> = HashMap::new();
        for r in &rows {
            let p = Path::new(&r.abs_path);
            let Some(parent) = p.parent() else { continue };
            let lower = r.name.to_lowercase();
            if is_project_marker(&r.name) {
                protected.insert(parent.to_path_buf(), true);
            }
            if lower.ends_with(".exe") {
                has_exe.insert(parent.to_path_buf());
            }
            if lower.ends_with(".dll") {
                *dlls.entry(parent.to_path_buf()).or_insert(0) += 1;
            }
        }
        // An installed program: a program file next to its libraries (one
        // stray .dll in Downloads does not count).
        for d in has_exe {
            if dlls.get(&d).copied().unwrap_or(0) >= 2 {
                protected.insert(d, true);
            }
        }
    }
    // Is `dir` (or a folder above it, up to the place) a program or project?
    // Every folder walked is remembered with the answer, so each folder is
    // looked at (and checked for `.git`) once.
    let in_protected = |dir: &Path, protected: &mut HashMap<PathBuf, bool>| -> bool {
        let mut chain: Vec<PathBuf> = Vec::new();
        let mut cur = Some(dir);
        let mut verdict = false;
        while let Some(d) = cur {
            if let Some(v) = protected.get(d) {
                verdict = *v;
                break;
            }
            let name = d.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if is_package_dir(&name) || [".git", ".svn", ".hg"].iter().any(|v| d.join(v).exists()) {
                protected.insert(d.to_path_buf(), true);
                verdict = true;
                break;
            }
            chain.push(d.to_path_buf());
            if path_key(d) == place_key {
                break;
            }
            cur = d.parent();
        }
        for d in chain {
            protected.insert(d, verdict);
        }
        verdict
    };

    // ---- walk the files ----
    let mut plan = TidyPlan {
        plan_id: generate_batch_uuid("plan"),
        place: place.to_string_lossy().to_string(),
        dest: dest.to_string_lossy().to_string(),
        total_files: rows.len() as u64,
        ..Default::default()
    };
    let mut stays: HashMap<StayReason, TidyStay> = HashMap::new();
    let mut stay = |reason: StayReason, r: &FileRow| {
        let e = stays.entry(reason).or_insert(TidyStay { reason, files: 0, bytes: 0, samples: Vec::new() });
        e.files += 1;
        e.bytes += r.size;
        if e.samples.len() < SAMPLES {
            e.samples.push(r.name.clone());
        }
    };
    let mut moves: Vec<(Move, usize)> = Vec::new();
    let mut planned: HashSet<String> = HashSet::new();
    let mut dirs = DirCache::default();
    for r in &rows {
        let from = PathBuf::from(&r.abs_path);
        if is_within(&path_key(&from), &dest_key) {
            stay(StayReason::AlreadySorted, r);
            continue;
        }
        let Some(rel) = rel_within(&place, &from) else { continue };
        let rel_dir = rel.parent().map(Path::to_path_buf).unwrap_or_default();
        let hidden_dir = rel_dir.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.'));
        if hidden_dir || is_hidden_or_unfinished(&r.name) || exempt.contains(&from) {
            stay(StayReason::Hidden, r);
            continue;
        }
        if r.missing || r.offline {
            stay(StayReason::Missing, r);
            continue;
        }
        if let Some(parent) = from.parent() {
            if in_protected(parent, &mut protected) {
                stay(StayReason::AppOrProject, r);
                continue;
            }
        }

        // Which group?
        let slot: Option<usize> = match req.how {
            TidyHow::Type => {
                let key = type_key(r);
                let name = type_targets().into_iter().find(|(k, _)| *k == key).map(|(_, n)| n).unwrap_or("Other");
                Some(add_target(
                    &mut targets,
                    format!("type:{}", key),
                    TidyGroupPreview { name: name.into(), key: key.into(), ..Default::default() },
                    PathBuf::from(name),
                ))
            }
            TidyHow::Date => {
                let secs = r.mtime_ns / 1_000_000_000;
                if secs <= 0 {
                    Some(add_target(
                        &mut targets,
                        "date:none".into(),
                        TidyGroupPreview { name: "No date".into(), key: "date".into(), ..Default::default() },
                        PathBuf::from("No date"),
                    ))
                } else {
                    let (y, m, _) = timestamp_to_ymd(secs);
                    if req.years_only {
                        Some(add_target(
                            &mut targets,
                            format!("date:{}", y),
                            TidyGroupPreview { name: y.to_string(), key: "date".into(), ..Default::default() },
                            PathBuf::from(y.to_string()),
                        ))
                    } else {
                        let month = MONTHS[(m.clamp(1, 12) - 1) as usize];
                        Some(add_target(
                            &mut targets,
                            format!("date:{}-{:02}", y, m),
                            TidyGroupPreview {
                                name: format!("{} · {}", y, month),
                                key: "date".into(),
                                ..Default::default()
                            },
                            PathBuf::from(y.to_string()).join(format!("{:02} {}", m, month)),
                        ))
                    }
                }
            }
            TidyHow::Tag => {
                let best = r.tag_ids.iter().filter_map(|t| tag_rank.get(t).map(|rank| (*rank, *t))).min();
                best.map(|(_, tid)| {
                    let t = tags.iter().find(|t| t.id == tid);
                    let folder = tag_folder.get(&tid).cloned().unwrap_or_else(|| tid.to_string());
                    add_target(
                        &mut targets,
                        format!("tag:{}", tid),
                        TidyGroupPreview {
                            name: t.map(|t| t.name.clone()).unwrap_or_else(|| folder.clone()),
                            key: "tag".into(),
                            color: t.and_then(|t| t.color.clone()),
                            ..Default::default()
                        },
                        PathBuf::from(folder),
                    )
                })
            }
            TidyHow::Groups => {
                let ext = r.ext.as_deref().unwrap_or("").to_lowercase();
                let name = r.name.to_lowercase();
                let kind = r.kind.or_else(|| r.ext.as_deref().map(crate::query::determine_kind));
                groups
                    .iter()
                    .enumerate()
                    .find(|(_, (g, _, exts, words))| {
                        kind.map(|k| g.kinds.contains(&k)).unwrap_or(false)
                            || (!ext.is_empty() && exts.contains(&ext))
                            || g.tag_ids.iter().any(|t| r.tag_ids.contains(t))
                            || words.iter().any(|w| name.contains(w.as_str()))
                    })
                    .map(|(i, (g, folder, _, _))| {
                        add_target(
                            &mut targets,
                            format!("group:{}", i),
                            TidyGroupPreview {
                                name: g.name.trim().to_string(),
                                key: "group".into(),
                                icon: g.icon.clone(),
                                ..Default::default()
                            },
                            PathBuf::from(folder),
                        )
                    })
            }
        };
        let slot = match (slot, &others_name) {
            (Some(s), _) => s,
            (None, Some(o)) => add_target(
                &mut targets,
                "others".into(),
                TidyGroupPreview { name: o.clone(), key: "others".into(), ..Default::default() },
                PathBuf::from(o),
            ),
            (None, None) => {
                stay(StayReason::NoGroup, r);
                continue;
            }
        };

        let mut want = dest.join(&targets[slot].rel);
        if req.keep_folders {
            // Drop a top folder that only repeats the group ("Videos/…" in Videos).
            let group_folder = targets[slot].rel.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let mut parts = rel_dir.components();
            let kept: PathBuf = match parts.next() {
                Some(first) if same_as_group(&first.as_os_str().to_string_lossy(), &targets[slot].preview.key, &group_folder) => {
                    parts.collect()
                }
                _ => rel_dir.clone(),
            };
            want.push(&kept);
        }
        want.push(&r.name);
        let (to, renamed) = free_target(want, &mut planned, &mut dirs);
        if renamed {
            plan.renamed += 1;
        }
        let g = &mut targets[slot].preview;
        g.files += 1;
        g.bytes += r.size;
        if g.samples.len() < SAMPLES {
            g.samples.push(r.name.clone());
        }
        if g.sample_ids.len() < 4 {
            g.sample_ids.push(r.id);
        }
        moves.push((Move { id: r.id, from, to, size: r.size, renamed }, slot));
    }

    // ---- summary ----
    for t in &mut targets {
        t.preview.folder = rel_within(&place, &dest.join(&t.rel))
            .unwrap_or_else(|| t.rel.clone())
            .to_string_lossy()
            .replace('\\', "/");
    }
    let mut order: Vec<usize> = (0..targets.len()).collect();
    match req.how {
        TidyHow::Type => {
            let rank: HashMap<&str, usize> = type_targets().iter().enumerate().map(|(i, (k, _))| (*k, i)).collect();
            order.sort_by_key(|&i| rank.get(targets[i].preview.key.as_str()).copied().unwrap_or(99));
        }
        // Newest first, "No date" last.
        TidyHow::Date => order.sort_by_key(|&i| (targets[i].rel == Path::new("No date"), std::cmp::Reverse(targets[i].rel.clone()))),
        // Biggest first, "everything else" last.
        TidyHow::Tag | TidyHow::Groups => {
            order.sort_by_key(|&i| (targets[i].preview.key == "others", std::cmp::Reverse(targets[i].preview.files)))
        }
    }
    plan.groups = order.iter().map(|&i| targets[i].preview.clone()).collect();
    plan.moving_files = moves.len() as u64;
    plan.moving_bytes = moves.iter().map(|(m, _)| m.size).sum();
    let mut staying: Vec<TidyStay> = stays.into_values().collect();
    staying.sort_by_key(|s| std::cmp::Reverse(s.files));
    plan.staying = staying;
    // Examples: the first file of each of the first few groups, in the order
    // the groups are shown, so the change is easy to picture.
    let mut first_of: HashMap<usize, &Move> = HashMap::new();
    for (m, slot) in &moves {
        first_of.entry(*slot).or_insert(m);
    }
    let show = |p: &Path| rel_within(&place, p).unwrap_or_else(|| p.to_path_buf()).to_string_lossy().replace('\\', "/");
    plan.examples = order
        .iter()
        .filter_map(|i| first_of.get(i))
        .take(4)
        .map(|m| TidyExample { from: show(&m.from), to: show(&m.to) })
        .collect();

    let stored = StoredPlan {
        id: plan.plan_id.clone(),
        place,
        dest,
        moves: moves.into_iter().map(|(m, _)| m).collect(),
        remove_empty: req.remove_empty_folders,
    };
    *PLAN.lock().unwrap_or_else(|e| e.into_inner()) = Some(stored);
    Ok(plan)
}

// ==================== Run ====================

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyProgress {
    pub done: u64,
    pub total: u64,
    pub bytes_done: u64,
    pub bytes_total: u64,
    /// Name of the file being moved.
    pub current: String,
    /// "moving" or "cleaning".
    pub phase: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyReport {
    /// History batch (for Undo). Empty if nothing moved.
    pub batch: String,
    pub dest: String,
    pub moved: u64,
    pub moved_bytes: u64,
    /// Changed or gone since the preview: left alone.
    pub skipped: u64,
    pub failed: u64,
    /// Got " (2)" because the name was taken when it moved.
    pub renamed: u64,
    /// Empty folders removed afterwards.
    pub removed_folders: u64,
    pub cancelled: bool,
    pub seconds: f64,
    /// First problems, in plain words.
    pub messages: Vec<String>,
}

impl TidyReport {
    fn note(&mut self, msg: String) {
        if self.messages.len() < 50 {
            self.messages.push(msg);
        }
    }
}

/// Next to the catalog the batch is recorded in.
fn marker_path() -> PathBuf {
    crate::store::store_path().with_file_name(RUNNING_MARKER)
}

#[derive(Serialize, Deserialize)]
struct Marker {
    batch: String,
}

fn write_marker(batch: &str) -> std::io::Result<()> {
    let path = marker_path();
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut f = fs::File::create(&path)?;
    f.write_all(serde_json::to_string(&Marker { batch: batch.into() }).unwrap_or_default().as_bytes())?;
    f.sync_all()
}

/// Folders between `place` (exclusive) and `dir` (inclusive) that do not
/// exist yet, top-down.
fn missing_dirs(place: &Path, dir: &Path, created: &HashSet<PathBuf>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut cur = Some(dir);
    while let Some(d) = cur {
        if same_file_path(d, place) || created.contains(d) || d.is_dir() {
            break;
        }
        out.push(d.to_path_buf());
        cur = d.parent();
    }
    out.reverse();
    out
}

/// Moves the files of the last plan. Progress is reported about every 100 ms.
pub fn run_tidy(plan_id: &str, progress: &mut dyn FnMut(&TidyProgress)) -> Result<TidyReport, String> {
    let _guard = RunGuard::acquire()?;
    if crate::store::catalog_status().locked {
        return Err(crate::ArkivError::CatalogLocked.to_string());
    }
    recover_now();
    let plan = {
        let mut lock = PLAN.lock().unwrap_or_else(|e| e.into_inner());
        match lock.take() {
            Some(p) if p.id == plan_id => p,
            other => {
                *lock = other;
                return Err("This preview is out of date. Look again, then tidy up.".into());
            }
        }
    };
    let _awake = crate::transfer::KeepAwake::new();
    let started = Instant::now();
    let batch = generate_batch_uuid(ACTION);
    let mut report = TidyReport { dest: plan.dest.to_string_lossy().to_string(), ..Default::default() };
    let mut prog = TidyProgress {
        total: plan.moves.len() as u64,
        bytes_total: plan.moves.iter().map(|m| m.size).sum(),
        phase: "moving".into(),
        ..Default::default()
    };
    if plan.moves.is_empty() {
        prog.phase = "done".into();
        progress(&prog);
        return Ok(report);
    }
    progress(&prog);
    write_marker(&batch).map_err(|e| format!("Can't write to Arkiv's data folder: {}", e))?;

    let mut created: HashSet<PathBuf> = HashSet::new();
    let mut moved_from: Vec<PathBuf> = Vec::new();
    let mut taken: HashSet<String> = HashSet::new();
    let mut last_tick = Instant::now();
    let mut batch_open = false;

    'chunks: for chunk in plan.moves.chunks(CHUNK) {
        if CANCEL.load(Ordering::SeqCst) {
            report.cancelled = true;
            break;
        }
        // 1. Check each file against the catalog and the disk, right now.
        let ids: Vec<i64> = chunk.iter().map(|m| m.id).collect();
        let rows: HashMap<i64, FileRow> =
            with_store(|s| s.files.get_many(&ids)).into_iter().map(|r| (r.id, r)).collect();
        let mut ready: Vec<(i64, PathBuf, PathBuf, u64)> = Vec::new();
        let mut new_dirs: Vec<PathBuf> = Vec::new();
        let mut gone: Vec<i64> = Vec::new();
        for m in chunk {
            let current = rows.get(&m.id).map(|r| PathBuf::from(&r.abs_path));
            if !current.map(|c| same_file_path(&c, &m.from)).unwrap_or(false) {
                report.skipped += 1;
                report.note(format!("'{}' changed since the preview, left alone", m.from.display()));
                prog.done += 1;
                prog.bytes_done += m.size;
                continue;
            }
            if m.from.symlink_metadata().is_err() {
                report.skipped += 1;
                report.note(format!("'{}' is gone, left alone", m.from.display()));
                gone.push(m.id);
                prog.done += 1;
                prog.bytes_done += m.size;
                continue;
            }
            let mut to = m.to.clone();
            let mut n = 1;
            while to.symlink_metadata().is_ok() || taken.contains(&path_key(&to)) {
                n += 1;
                to = numbered(&m.to, n);
            }
            if n > 1 || m.renamed {
                report.renamed += 1;
            }
            taken.insert(path_key(&to));
            if let Some(parent) = to.parent() {
                for d in missing_dirs(&plan.place, parent, &created) {
                    if created.insert(d.clone()) {
                        new_dirs.push(d);
                    }
                }
            }
            ready.push((m.id, m.from.clone(), to, m.size));
        }
        if !gone.is_empty() {
            // So the next preview shows them as missing instead of offering them again.
            with_store_mut(|s| {
                s.files.update_ids(&gone, |f| f.missing = true);
            });
        }
        if ready.is_empty() {
            continue;
        }

        // 2. Write down what is about to happen (folders first, then files).
        let ts = now_ms();
        let intents: Vec<OpLogEntry> = new_dirs
            .iter()
            .map(|d| OpLogEntry {
                batch: batch.clone(),
                file_id: 0,
                action: MKDIR.into(),
                from_abs_path: String::new(),
                to_abs_path: d.to_string_lossy().to_string(),
                ts,
                snapshot: None,
            })
            .chain(ready.iter().map(|(id, from, to, _)| OpLogEntry {
                batch: batch.clone(),
                file_id: *id,
                action: ACTION.into(),
                from_abs_path: from.to_string_lossy().to_string(),
                to_abs_path: to.to_string_lossy().to_string(),
                ts,
                snapshot: None,
            }))
            .collect();
        let first = !batch_open;
        let n_ready = ready.len() as u32;
        with_store_mut(|s| {
            if first {
                s.batches.push(BatchInfo {
                    batch: batch.clone(),
                    ts,
                    action: ACTION.into(),
                    count: 0,
                    undone: false,
                    items: Vec::new(),
                });
                prune_history(s);
            }
            if let Some(b) = s.batches.iter_mut().find(|b| b.batch == batch) {
                b.count += n_ready;
            }
            s.op_log.extend(intents);
        });
        batch_open = true;

        // 3. Move.
        for d in &new_dirs {
            if let Err(e) = fs::create_dir(d) {
                if !d.is_dir() {
                    report.note(format!("Can't make the folder '{}': {}", d.display(), e));
                }
            }
        }
        let mut done: Vec<(i64, PathBuf)> = Vec::new();
        let mut undone: HashSet<(i64, String)> = HashSet::new();
        let mut stop = false;
        for (id, from, to, size) in &ready {
            if stop || CANCEL.load(Ordering::SeqCst) {
                stop = true;
                undone.insert((*id, to.to_string_lossy().to_string()));
                continue;
            }
            match move_file_cross_or_same_volume(from, to) {
                Ok(()) => {
                    report.moved += 1;
                    report.moved_bytes += size;
                    done.push((*id, to.clone()));
                    moved_from.push(from.clone());
                    #[cfg(test)]
                    if report.moved == TEST_STOP_AFTER.load(Ordering::SeqCst) {
                        if TEST_CRASH.load(Ordering::SeqCst) {
                            panic!("simulated crash");
                        }
                        CANCEL.store(true, Ordering::SeqCst);
                    }
                }
                Err(e) => {
                    report.failed += 1;
                    report.note(format!("Couldn't move '{}': {}", from.display(), e));
                    undone.insert((*id, to.to_string_lossy().to_string()));
                }
            }
            prog.done += 1;
            prog.bytes_done += size;
            if last_tick.elapsed() >= Duration::from_millis(100) {
                prog.current = from.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                progress(&prog);
                last_tick = Instant::now();
            }
        }

        // 4. Confirm: the catalog follows the files; what did not move is
        //    dropped from the undo log.
        with_store_mut(|s| {
            for (id, to) in &done {
                relocate_row(s, *id, to);
            }
            if !undone.is_empty() {
                s.op_log.retain(|e| {
                    e.batch != batch
                        || e.action != ACTION
                        || !undone.contains(&(e.file_id, e.to_abs_path.clone()))
                });
                if let Some(b) = s.batches.iter_mut().find(|b| b.batch == batch) {
                    b.count = b.count.saturating_sub(undone.len() as u32);
                }
            }
        });
        if stop {
            report.cancelled = true;
            break 'chunks;
        }
    }

    // 5. Folders the files left empty.
    if plan.remove_empty && !moved_from.is_empty() {
        prog.phase = "cleaning".into();
        prog.current = String::new();
        progress(&prog);
        report.removed_folders = remove_emptied(&plan.place, &plan.dest, &moved_from);
    }

    // 6. Done: a batch that moved nothing is not history.
    with_store_mut(|s| {
        let empty = s.batches.iter().any(|b| b.batch == batch && b.count == 0);
        if empty {
            s.batches.retain(|b| b.batch != batch);
            s.op_log.retain(|e| e.batch != batch);
        }
    });
    if report.moved == 0 {
        // Nothing moved: take away the folders made for it, deepest first.
        let mut dirs: Vec<&PathBuf> = created.iter().collect();
        dirs.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
        for d in dirs {
            let _ = fs::remove_dir(d);
        }
    } else {
        report.batch = batch.clone();
    }
    let _ = fs::remove_file(marker_path());
    report.seconds = started.elapsed().as_secs_f64();
    prog.phase = "done".into();
    progress(&prog);
    Ok(report)
}

/// Removes folders that became empty because their files moved: only those
/// the files came from (and their parents), never the place itself, never
/// the destination, never a folder that still holds anything.
fn remove_emptied(place: &Path, dest: &Path, moved_from: &[PathBuf]) -> u64 {
    let place_key = path_key(place);
    let dest_key = path_key(dest);
    let mut candidates: HashSet<PathBuf> = HashSet::new();
    for f in moved_from {
        let mut cur = f.parent();
        while let Some(d) = cur {
            let k = path_key(d);
            if k == place_key || !is_within(&k, &place_key) || is_within(&dest_key, &k) || is_within(&k, &dest_key) {
                break;
            }
            if !candidates.insert(d.to_path_buf()) {
                break; // already walked from here up
            }
            cur = d.parent();
        }
    }
    let mut list: Vec<PathBuf> = candidates.into_iter().collect();
    list.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
    let mut removed = 0;
    for d in list {
        let empty = fs::read_dir(&d).map(|mut it| it.next().is_none()).unwrap_or(false);
        if empty && fs::remove_dir(&d).is_ok() {
            removed += 1;
        }
    }
    removed
}

// ==================== Crash recovery ====================

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyRecovery {
    pub batch: String,
    /// Moves that had happened: kept, and undoable.
    pub kept: u64,
    /// Moves that had not happened yet: forgotten.
    pub dropped: u64,
    pub messages: Vec<String>,
}

/// If a tidy was interrupted (crash, power cut), bring the catalog back in
/// line with the disk. Safe to call any time; does nothing while a tidy runs,
/// while the catalog is locked, or when nothing was interrupted.
pub fn recover_interrupted() -> Option<TidyRecovery> {
    if !marker_path().exists() {
        return None;
    }
    // A running tidy owns the marker.
    let _guard = RunGuard::acquire().ok()?;
    recover_now()
}

fn recover_now() -> Option<TidyRecovery> {
    let marker = marker_path();
    let text = fs::read_to_string(&marker).ok()?;
    if crate::store::catalog_status().locked {
        return None;
    }
    let Ok(Marker { batch }) = serde_json::from_str::<Marker>(&text) else {
        let _ = fs::remove_file(&marker);
        return None;
    };
    let (entries, rows): (Vec<OpLogEntry>, HashMap<i64, FileRow>) = with_store(|s| {
        let entries: Vec<OpLogEntry> = s.op_log.iter().filter(|e| e.batch == batch).cloned().collect();
        let ids: Vec<i64> = entries.iter().filter(|e| e.action == ACTION).map(|e| e.file_id).collect();
        let rows = s.files.get_many(&ids).into_iter().map(|r| (r.id, r)).collect();
        (entries, rows)
    });
    let mut rec = TidyRecovery { batch: batch.clone(), ..Default::default() };
    let mut relocate: Vec<(i64, PathBuf)> = Vec::new();
    let mut drop: HashSet<(i64, String)> = HashSet::new();
    for e in entries.iter().filter(|e| e.action == ACTION) {
        let from = Path::new(&e.from_abs_path);
        let to = Path::new(&e.to_abs_path);
        let at = rows.get(&e.file_id).map(|r| PathBuf::from(&r.abs_path));
        let key = (e.file_id, e.to_abs_path.clone());
        match at {
            Some(a) if same_file_path(&a, to) => rec.kept += 1,
            Some(a) if same_file_path(&a, from) => {
                let (f, t) = (from.symlink_metadata().ok(), to.symlink_metadata().ok());
                match (f, t) {
                    (None, Some(_)) => {
                        relocate.push((e.file_id, to.to_path_buf()));
                        rec.kept += 1;
                    }
                    (Some(fm), Some(tm)) => {
                        // A copy to another drive was cut off: the original is
                        // intact, so the unfinished copy goes.
                        if tm.is_file() && tm.len() <= fm.len() {
                            let _ = fs::remove_file(to);
                        } else {
                            rec.messages.push(format!("Both '{}' and '{}' exist; left both", from.display(), to.display()));
                        }
                        drop.insert(key);
                        rec.dropped += 1;
                    }
                    _ => {
                        drop.insert(key);
                        rec.dropped += 1;
                    }
                }
            }
            _ => {
                drop.insert(key);
                rec.dropped += 1;
            }
        }
    }
    let kept = rec.kept as u32;
    let empty_dirs: Vec<String> = if kept == 0 {
        entries.iter().filter(|e| e.action == MKDIR).map(|e| e.to_abs_path.clone()).collect()
    } else {
        Vec::new()
    };
    with_store_mut(|s| {
        for (id, to) in &relocate {
            relocate_row(s, *id, to);
        }
        if kept == 0 {
            s.batches.retain(|b| b.batch != batch);
            s.op_log.retain(|e| e.batch != batch);
        } else {
            s.op_log.retain(|e| {
                e.batch != batch || e.action != ACTION || !drop.contains(&(e.file_id, e.to_abs_path.clone()))
            });
            if let Some(b) = s.batches.iter_mut().find(|b| b.batch == batch) {
                b.count = kept;
            }
        }
    });
    for d in empty_dirs.iter().rev() {
        let _ = fs::remove_dir(d);
    }
    let _ = fs::remove_file(&marker);
    Some(rec)
}

// ==================== Places ====================

/// A catalog folder that can be tidied.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyPlace {
    pub root_id: i64,
    pub name: String,
    pub path: String,
    pub files: u64,
    pub bytes: u64,
    /// Plugged in and readable right now.
    pub available: bool,
}

/// Every catalog folder with how many files it holds.
pub fn tidy_places() -> Vec<TidyPlace> {
    let (roots, counts): (Vec<crate::volume::Root>, HashMap<i64, (u64, u64)>) = with_store(|s| {
        let mut counts = HashMap::new();
        if let Ok(mut st) = s.files.conn().prepare_cached(
            "SELECT root_id, count(*), ifnull(sum(size), 0) FROM files WHERE missing = 0 GROUP BY root_id",
        ) {
            if let Ok(rows) = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))) {
                for (id, n, b) in rows.flatten() {
                    counts.insert(id, (n.max(0) as u64, b.max(0) as u64));
                }
            }
        }
        (s.roots.clone(), counts)
    });
    roots
        .into_iter()
        .map(|r| {
            let p = Path::new(&r.rel_path);
            let name = r
                .alias
                .clone()
                .filter(|a| !a.trim().is_empty())
                .or_else(|| p.file_name().map(|n| n.to_string_lossy().to_string()))
                .unwrap_or_else(|| r.rel_path.clone());
            let (files, bytes) = counts.get(&r.id).copied().unwrap_or((0, 0));
            TidyPlace { root_id: r.id, name, path: r.rel_path.clone(), files, bytes, available: p.is_dir() }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::isolated_store;
    use std::collections::BTreeMap;
    use std::sync::atomic::AtomicBool;

    #[test]
    fn numbered_names() {
        assert_eq!(numbered(Path::new("/a/IMG_1.jpg"), 2), PathBuf::from("/a/IMG_1 (2).jpg"));
        assert_eq!(numbered(Path::new("/a/README"), 3), PathBuf::from("/a/README (3)"));
        assert_eq!(numbered(Path::new("/a/.env"), 2), PathBuf::from("/a/.env (2)"));
    }

    #[test]
    fn hidden_and_unfinished() {
        for n in [".DS_Store", "Thumbs.db", "desktop.ini", "~$report.docx", "movie.mkv.crdownload", "a.part", "x.arkiv-part", ".arkiv-transfer.log"] {
            assert!(is_hidden_or_unfinished(n), "{}", n);
        }
        for n in ["IMG_0001.jpg", "report.docx", "partial-results.csv"] {
            assert!(!is_hidden_or_unfinished(n), "{}", n);
        }
    }

    #[test]
    fn rel_within_handles_other_spellings() {
        assert_eq!(rel_within(Path::new("/d/x"), Path::new("/d/x/a/b.txt")), Some(PathBuf::from("a/b.txt")));
        assert_eq!(rel_within(Path::new("/d/x"), Path::new("/d/xy/b.txt")), None);
    }

    fn snapshot(dir: &Path) -> BTreeMap<String, Vec<u8>> {
        walkdir::WalkDir::new(dir)
            .into_iter()
            .flatten()
            .filter(|e| e.file_type().is_file())
            .map(|e| (e.path().strip_prefix(dir).unwrap().to_string_lossy().to_string(), fs::read(e.path()).unwrap()))
            .collect()
    }

    /// 600 files in 7 folders, added to the catalog.
    fn big_folder(dir: &Path) -> (i64, BTreeMap<String, Vec<u8>>) {
        for i in 0..600 {
            let p = dir.join(format!("f{}", i % 7)).join(format!("note {:03}.txt", i));
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, format!("note number {}", i)).unwrap();
        }
        let root = crate::volume::add_new_root(dir.to_str().unwrap()).unwrap();
        crate::scan::scan_root_into_catalog(root.id, None, &AtomicBool::new(false), |_| {}).unwrap();
        (root.id, snapshot(dir))
    }

    fn catalog_matches_disk() {
        for r in with_store(|s| s.files.all()) {
            assert!(Path::new(&r.abs_path).is_file(), "catalog points at a missing file: {}", r.abs_path);
        }
    }

    #[test]
    fn a_crash_part_way_is_repaired_and_undo_still_works() {
        let t = tempfile::tempdir().unwrap();
        let _g = isolated_store(t.path());
        let dir = t.path().join("drive");
        let (root_id, before) = big_folder(&dir);
        assert!(recover_interrupted().is_none(), "nothing to repair");

        let plan = plan_tidy(&TidyRequest { root_id, ..Default::default() }).unwrap();
        assert_eq!(plan.moving_files, 600);
        TEST_STOP_AFTER.store(300, Ordering::SeqCst);
        TEST_CRASH.store(true, Ordering::SeqCst);
        let crashed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_tidy(&plan.plan_id, &mut |_| {})));
        TEST_STOP_AFTER.store(0, Ordering::SeqCst);
        TEST_CRASH.store(false, Ordering::SeqCst);
        assert!(crashed.is_err(), "the run crashed");
        assert!(!is_running());
        assert!(marker_path().exists(), "the crash left its marker");

        // The second chunk (files 257-512) was written down; 44 of them had
        // moved. One that had not was half-copied to another drive.
        let batch = with_store(|s| s.batches.last().unwrap().batch.clone());
        let pending: OpLogEntry = with_store(|s| {
            let rows: HashMap<i64, String> = s.files.all().into_iter().map(|r| (r.id, r.abs_path)).collect();
            s.op_log
                .iter()
                .find(|e| e.batch == batch && e.action == ACTION && rows[&e.file_id] == e.from_abs_path && Path::new(&e.from_abs_path).exists())
                .cloned()
                .unwrap()
        });
        fs::create_dir_all(Path::new(&pending.to_abs_path).parent().unwrap()).unwrap();
        fs::write(&pending.to_abs_path, b"note").unwrap();

        // Next start: repaired.
        let rec = recover_interrupted().expect("something to repair");
        assert_eq!((rec.kept, rec.dropped), (300, 212), "{:?}", rec.messages);
        assert!(!marker_path().exists());
        assert!(!Path::new(&pending.to_abs_path).exists(), "the unfinished copy is gone");
        catalog_matches_disk();
        let b = list_batches_for_test(&batch);
        assert_eq!(b.count, 300);
        let mut all = snapshot(&dir).into_values().collect::<Vec<_>>();
        let mut want = before.values().cloned().collect::<Vec<_>>();
        all.sort();
        want.sort();
        assert_eq!(all, want, "no file lost or doubled");
        assert!(recover_interrupted().is_none(), "repairing twice does nothing");

        // Undo puts all 300 back and removes the folders the tidy made.
        let undo = crate::organize::undo_operation_batch(&batch);
        assert_eq!((undo.ok, undo.failed), (300, 0), "{:?}", undo.messages);
        assert_eq!(snapshot(&dir), before);
        assert!(!dir.join(DEFAULT_FOLDER).exists());
        catalog_matches_disk();
    }

    fn list_batches_for_test(batch: &str) -> BatchInfo {
        crate::organize::list_operation_batches(0).into_iter().find(|b| b.batch == batch).unwrap()
    }

    #[test]
    fn stop_part_way_keeps_everything_consistent() {
        let t = tempfile::tempdir().unwrap();
        let _g = isolated_store(t.path());
        let dir = t.path().join("drive");
        let (root_id, before) = big_folder(&dir);
        let plan = plan_tidy(&TidyRequest { root_id, keep_folders: false, ..Default::default() }).unwrap();
        TEST_STOP_AFTER.store(300, Ordering::SeqCst);
        let rep = run_tidy(&plan.plan_id, &mut |_| {}).unwrap();
        TEST_STOP_AFTER.store(0, Ordering::SeqCst);
        assert!(rep.cancelled);
        assert_eq!(rep.moved, 300);
        assert!(!marker_path().exists());
        catalog_matches_disk();
        assert_eq!(list_batches_for_test(&rep.batch).count, 300);
        // Files left in a folder keep it; the tidy is undoable as usual.
        assert!(dir.join("f6").is_dir());
        let undo = crate::organize::undo_operation_batch(&rep.batch);
        assert_eq!(undo.ok, 300, "{:?}", undo.messages);
        assert_eq!(snapshot(&dir), before);
        assert!(!dir.join(DEFAULT_FOLDER).exists());
        catalog_matches_disk();
    }
}
