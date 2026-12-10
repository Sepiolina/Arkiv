//! Moving a lot of files from one drive to another, for example from a USB
//! SSD to a notebook's own SSD. Built for terabytes:
//!
//! - **Resumable.** Every copy that was written, flushed and checked is
//!   recorded in a small log in the destination ([`LOG`]). Running the same
//!   transfer again skips those files without reading them, so a transfer
//!   that was stopped, unplugged or interrupted by a crash picks up where it
//!   left off. Files that are already there but not in the log (copied with
//!   another tool, say) are compared byte for byte and counted as done when
//!   they match.
//! - **Checked.** Each copy is hashed (BLAKE3) while it is written and read
//!   back before it gets its real name; [`check_transfer`] re-reads every
//!   copy later and compares it to the recorded hash, before you wipe the
//!   original drive.
//! - **Never overwrites.** A different file with the same name at the
//!   destination is skipped or kept alongside ("name (2).ext").
//! - **Stoppable** ([`cancel`]) at any moment, removing the partial file, and
//!   keeps the computer from going to sleep while it runs.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::ArkivError;
use crate::relocate::{copy_verified, hash_file_until, resolved, skip_on_drive_copy};
use crate::walk::{is_within, path_key};

/// The transfer log kept in the destination folder (one JSON line per
/// verified copy).
pub const LOG: &str = ".arkiv-transfer.log";
/// Space kept free at the destination.
const HEADROOM: u64 = 256 * 1024 * 1024;
const MAX_LISTED: usize = 500;

static CANCEL: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);

/// Ask the running transfer or check to stop. Files copied so far stay
/// copied and are skipped next time.
pub fn cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

pub fn is_running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

struct RunGuard;
impl RunGuard {
    fn take() -> Result<Self, ArkivError> {
        if RUNNING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return Err(ArkivError::InvalidOperation("A transfer is already running.".into()));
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

// ==================== Options and plan ====================

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum OnConflict {
    /// Leave the file at the destination alone and don't copy this one.
    #[default]
    Skip,
    /// Copy this one next to it as "name (2).ext".
    KeepBoth,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferOptions {
    /// Folders or files to copy.
    pub sources: Vec<String>,
    /// Folder to copy into.
    pub dest: String,
    /// With a single source folder: put what is inside it straight into
    /// `dest`, instead of into `dest/<its name>`.
    #[serde(default)]
    pub contents_only: bool,
    #[serde(default)]
    pub on_conflict: OnConflict,
    /// Files copied at the same time; 0 picks the default (3). Use 1 for
    /// spinning hard disks.
    #[serde(default)]
    pub workers: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferPlan {
    pub files: usize,
    pub bytes: u64,
    /// Not there yet.
    pub new_files: usize,
    pub new_bytes: u64,
    /// Copied and checked by an earlier run (from the log).
    pub done_files: usize,
    pub done_bytes: u64,
    /// A file of the same name and size is there but not in the log; it is
    /// compared and counted as done when it matches.
    pub check_files: usize,
    pub check_bytes: u64,
    /// A different file of the same name is there.
    pub conflict_files: usize,
    pub conflict_bytes: u64,
    pub conflict_examples: Vec<String>,
    /// Files or folders that could not be read while listing.
    pub unreadable: Vec<(String, String)>,
    /// Bytes this run may write.
    pub needed: u64,
    /// Free space at the destination, when known.
    pub available: Option<u64>,
    pub enough_space: bool,
    /// Where each source ends up.
    pub targets: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    /// "copy" or "check".
    pub stage: String,
    pub files_done: usize,
    pub files_total: usize,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub failed: usize,
    /// The file being worked on.
    pub current: String,
    /// Recent speed (bytes per second), 0 until known.
    pub bytes_per_sec: u64,
    /// Estimated seconds left, when known.
    pub eta_secs: Option<u64>,
    pub elapsed_secs: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferReport {
    pub dest: String,
    pub copied_files: usize,
    pub copied_bytes: u64,
    /// Already at the destination (from an earlier run, or identical).
    pub already_files: usize,
    pub already_bytes: u64,
    /// Not copied because a different file has the name (OnConflict::Skip).
    pub skipped: Vec<String>,
    pub skipped_count: usize,
    /// Copied next to a different file of the same name.
    pub kept_both: usize,
    pub failed: Vec<(String, String)>,
    pub failed_count: usize,
    pub cancelled: bool,
    pub seconds: f64,
}

impl TransferReport {
    /// Every file is at the destination and checked.
    pub fn complete(&self) -> bool {
        !self.cancelled && self.failed_count == 0 && self.skipped_count == 0
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckReport {
    pub dest: String,
    pub checked: usize,
    pub bytes: u64,
    /// Copies that no longer match what was copied.
    pub mismatched: Vec<String>,
    /// Copies that are gone.
    pub missing: Vec<String>,
    pub unreadable: Vec<(String, String)>,
    pub cancelled: bool,
    pub seconds: f64,
}

// ==================== The log ====================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct LogEntry {
    /// Where the file belongs, relative to the destination, '/'-separated.
    rel: String,
    /// Where it actually went, when kept next to a different file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    at: Option<String>,
    size: u64,
    /// The original's modification time (ns since the epoch).
    mtime: i128,
    hash: String,
}

impl LogEntry {
    fn stored_at(&self) -> &str {
        self.at.as_deref().unwrap_or(&self.rel)
    }
}

fn read_log(dest: &Path) -> HashMap<String, LogEntry> {
    let mut out = HashMap::new();
    if let Ok(f) = File::open(dest.join(LOG)) {
        for line in BufReader::new(f).lines().map_while(Result::ok) {
            // A line cut short by a crash is simply ignored.
            if let Ok(e) = serde_json::from_str::<LogEntry>(&line) {
                out.insert(e.rel.clone(), e);
            }
        }
    }
    out
}

fn rel_string(rel: &Path) -> String {
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Open the log for appending. A crash can leave a half-written last line;
/// it is ended first, so the next entry isn't glued onto it (and lost).
fn open_log(dest: &Path) -> io::Result<File> {
    use std::io::{Read, Seek, SeekFrom};
    let path = dest.join(LOG);
    let mut f = OpenOptions::new().create(true).read(true).append(true).open(&path)?;
    let len = f.metadata()?.len();
    if len > 0 {
        let mut last = [0u8; 1];
        f.seek(SeekFrom::Start(len - 1))?;
        f.read_exact(&mut last)?;
        if last[0] != b'\n' {
            f.write_all(b"\n")?;
        }
    }
    Ok(f)
}

/// The path of a logged '/'-separated name under `dest`; refuses anything
/// that would leave it.
fn under(dest: &Path, rel: &str) -> Option<PathBuf> {
    let mut p = dest.to_path_buf();
    for part in rel.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains(['\\', ':']) && cfg!(windows) {
            return None;
        }
        p.push(part);
    }
    Some(p)
}

fn mtime_ns(md: &fs::Metadata) -> i128 {
    md.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0)
}

// ==================== Listing ====================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    New,
    Done,
    Check,
    Conflict,
}

struct Item {
    src: PathBuf,
    /// '/'-separated, relative to the destination.
    rel: String,
    size: u64,
    mtime: i128,
    state: State,
}

/// The name a source gets in the destination.
fn source_name(src: &Path) -> String {
    if let Some(n) = src.file_name() {
        return n.to_string_lossy().into_owned();
    }
    // A drive root: "E:\" → "Drive E".
    let s = src.to_string_lossy();
    match s.chars().next() {
        Some(c) if c.is_ascii_alphabetic() && s[1..].starts_with(':') => format!("Drive {}", c.to_ascii_uppercase()),
        _ => "Drive".to_string(),
    }
}

struct Listing {
    dest: PathBuf,
    items: Vec<Item>,
    unreadable: Vec<(String, String)>,
    targets: Vec<String>,
}

fn list(opts: &TransferOptions) -> Result<Listing, ArkivError> {
    let dest = PathBuf::from(opts.dest.trim());
    if opts.dest.trim().is_empty() {
        return Err(ArkivError::InvalidOperation("Pick where the files should go.".into()));
    }
    if opts.sources.is_empty() {
        return Err(ArkivError::InvalidOperation("Pick what to copy.".into()));
    }
    if opts.contents_only && opts.sources.len() != 1 {
        return Err(ArkivError::InvalidOperation("Copying just the contents works with one folder.".into()));
    }
    if let Ok(md) = fs::metadata(&dest) {
        if !md.is_dir() {
            return Err(ArkivError::InvalidOperation("The destination is a file, not a folder.".into()));
        }
    }
    let dk = path_key(&resolved(&dest));
    let mut roots: Vec<(PathBuf, String)> = Vec::new();
    let mut seen = HashMap::new();
    for s in &opts.sources {
        let src = PathBuf::from(s.trim());
        if fs::symlink_metadata(&src).is_err() {
            return Err(ArkivError::NotFound(format!("{} is not there (is the drive plugged in?)", src.display())));
        }
        let sk = path_key(&resolved(&src));
        if is_within(&dk, &sk) {
            return Err(ArkivError::InvalidOperation(format!(
                "The destination can't be inside what is being copied ({}).",
                src.display()
            )));
        }
        if is_within(&sk, &dk) {
            return Err(ArkivError::InvalidOperation(format!("{} is already inside the destination.", src.display())));
        }
        let prefix = if opts.contents_only && src.is_dir() { String::new() } else { source_name(&src) };
        if let Some(other) = seen.insert(prefix.to_lowercase(), src.clone()) {
            return Err(ArkivError::InvalidOperation(format!(
                "{} and {} would both go into a folder called \"{}\". Copy them one at a time.",
                other.display(),
                src.display(),
                prefix
            )));
        }
        roots.push((src, prefix));
    }

    let log = read_log(&dest);
    let mut items = Vec::new();
    let mut unreadable = Vec::new();
    let mut targets = Vec::new();
    for (src, prefix) in &roots {
        targets.push(if prefix.is_empty() { dest.display().to_string() } else { dest.join(prefix).display().to_string() });
        let walker = walkdir::WalkDir::new(src)
            .follow_links(false)
            .sort_by_file_name()
            .into_iter()
            .filter_entry(|e| e.depth() == 0 || !skip_on_drive_copy(&e.file_name().to_string_lossy()));
        for e in walker {
            let e = match e {
                Ok(e) => e,
                Err(err) => {
                    let p = err.path().map(|p| p.display().to_string()).unwrap_or_default();
                    unreadable.push((p, err.to_string()));
                    continue;
                }
            };
            if !e.file_type().is_file() {
                continue;
            }
            let md = match e.metadata() {
                Ok(m) => m,
                Err(err) => {
                    unreadable.push((e.path().display().to_string(), err.to_string()));
                    continue;
                }
            };
            let inner = e.path().strip_prefix(src).unwrap_or(Path::new(""));
            let inner = rel_string(inner);
            let rel = match (prefix.is_empty(), inner.is_empty()) {
                (true, _) => inner,
                (false, true) => prefix.clone(),
                (false, false) => format!("{prefix}/{inner}"),
            };
            if rel.is_empty() {
                continue;
            }
            items.push(Item { src: e.into_path(), rel, size: md.len(), mtime: mtime_ns(&md), state: State::New });
        }
    }
    for it in &mut items {
        it.state = classify(&dest, &log, it);
    }
    Ok(Listing { dest, items, unreadable, targets })
}

fn classify(dest: &Path, log: &HashMap<String, LogEntry>, it: &Item) -> State {
    if let Some(e) = log.get(&it.rel) {
        if e.size == it.size && e.mtime == it.mtime {
            if let Some(p) = under(dest, e.stored_at()) {
                if fs::metadata(&p).map(|m| m.is_file() && m.len() == it.size).unwrap_or(false) {
                    return State::Done;
                }
            }
        }
    }
    let Some(dst) = under(dest, &it.rel) else { return State::Conflict };
    match fs::symlink_metadata(&dst) {
        Err(_) => State::New,
        Ok(m) if m.is_file() && m.len() == it.size => State::Check,
        Ok(_) => State::Conflict,
    }
}

/// What a transfer would do, without copying anything.
pub fn plan_transfer(opts: &TransferOptions) -> Result<TransferPlan, ArkivError> {
    Ok(plan_from(&list(opts)?, opts))
}

fn plan_from(l: &Listing, opts: &TransferOptions) -> TransferPlan {
    let mut p = TransferPlan { targets: l.targets.clone(), unreadable: l.unreadable.clone(), ..Default::default() };
    for it in &l.items {
        p.files += 1;
        p.bytes += it.size;
        match it.state {
            State::New => {
                p.new_files += 1;
                p.new_bytes += it.size;
            }
            State::Done => {
                p.done_files += 1;
                p.done_bytes += it.size;
            }
            State::Check => {
                p.check_files += 1;
                p.check_bytes += it.size;
            }
            State::Conflict => {
                p.conflict_files += 1;
                p.conflict_bytes += it.size;
                if p.conflict_examples.len() < 20 {
                    p.conflict_examples.push(it.rel.clone());
                }
            }
        }
    }
    p.unreadable.truncate(MAX_LISTED);
    // Same-size files that turn out different are kept alongside (or skipped).
    p.needed = p.new_bytes
        + if opts.on_conflict == OnConflict::KeepBoth { p.conflict_bytes + p.check_bytes } else { 0 };
    let probe = l.dest.ancestors().find(|a| a.exists()).unwrap_or(&l.dest);
    p.available = fs2::available_space(probe).ok();
    p.enough_space = p.available.map(|a| a >= p.needed.saturating_add(HEADROOM)).unwrap_or(true);
    p
}

// ==================== Running ====================

#[derive(Default)]
struct Counters {
    files_done: AtomicUsize,
    bytes_done: AtomicU64,
    /// Bytes actually read or written this run (for the speed).
    bytes_moved: AtomicU64,
    failed: AtomicUsize,
    current: Mutex<String>,
    workers_left: AtomicUsize,
}

/// Run `work(item_index)` on `workers` threads over `n` items while this
/// thread reports progress every quarter second.
#[allow(clippy::too_many_arguments)]
fn drive(
    stage: &str,
    n: usize,
    files_before: usize,
    bytes_before: u64,
    bytes_total: u64,
    files_total: usize,
    workers: usize,
    c: &Counters,
    progress: &mut dyn FnMut(&TransferProgress),
    work: &(dyn Fn(usize) + Sync),
) {
    let started = Instant::now();
    c.files_done.store(files_before, Ordering::SeqCst);
    c.bytes_done.store(bytes_before, Ordering::SeqCst);
    let next = AtomicUsize::new(0);
    let workers = workers.clamp(1, 8).min(n.max(1));
    c.workers_left.store(workers, Ordering::SeqCst);
    let mut samples: VecDeque<(Instant, u64)> = VecDeque::new();
    let mut snapshot = |final_: bool| {
        let now = Instant::now();
        let moved = c.bytes_moved.load(Ordering::Relaxed);
        samples.push_back((now, moved));
        while samples.len() > 2 && now.duration_since(samples[0].0) > Duration::from_secs(15) {
            samples.pop_front();
        }
        let (t0, b0) = samples[0];
        let span = now.duration_since(t0).as_secs_f64();
        let rate = if span >= 1.0 { ((moved - b0) as f64 / span) as u64 } else { 0 };
        let done = c.bytes_done.load(Ordering::Relaxed);
        let left = bytes_total.saturating_sub(done);
        progress(&TransferProgress {
            stage: stage.to_string(),
            files_done: c.files_done.load(Ordering::Relaxed),
            files_total,
            bytes_done: done,
            bytes_total,
            failed: c.failed.load(Ordering::Relaxed),
            current: if final_ { String::new() } else { c.current.lock().map(|s| s.clone()).unwrap_or_default() },
            bytes_per_sec: rate,
            eta_secs: if final_ { Some(0) } else { left.checked_div(rate) },
            elapsed_secs: started.elapsed().as_secs(),
        });
    };
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| {
                loop {
                    if CANCEL.load(Ordering::Relaxed) {
                        break;
                    }
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    if i >= n {
                        break;
                    }
                    work(i);
                }
                c.workers_left.fetch_sub(1, Ordering::SeqCst);
            });
        }
        snapshot(false);
        while c.workers_left.load(Ordering::SeqCst) > 0 {
            std::thread::sleep(Duration::from_millis(250));
            snapshot(false);
        }
    });
    snapshot(true);
}

/// "name (2).ext" next to `p`, the first such name that is free.
fn alongside(p: &Path) -> PathBuf {
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..)
        .map(|i| p.with_file_name(format!("{stem} ({i}){ext}")))
        .find(|c| fs::symlink_metadata(c).is_err())
        .expect("some name is free")
}

/// Copy everything in `opts.sources` to `opts.dest`, checking each copy.
/// Resumes an earlier run into the same destination. Calls `progress`
/// about four times a second.
pub fn run_transfer(opts: &TransferOptions, progress: &mut dyn FnMut(&TransferProgress)) -> Result<TransferReport, ArkivError> {
    let _run = RunGuard::take()?;
    let started = Instant::now();
    let l = list(opts)?;
    let plan = plan_from(&l, opts);
    if !plan.enough_space {
        return Err(ArkivError::InvalidOperation(format!(
            "Not enough space at the destination: {} MB to copy, {} MB free.",
            plan.needed / 1_048_576 + 1,
            plan.available.unwrap_or(0) / 1_048_576
        )));
    }
    let dest = l.dest.clone();
    fs::create_dir_all(&dest)?;
    let _awake = KeepAwake::new();
    let log = Mutex::new(open_log(&dest)?);

    let mut report = TransferReport { dest: dest.display().to_string(), ..Default::default() };
    for it in l.items.iter().filter(|it| it.state == State::Done) {
        report.already_files += 1;
        report.already_bytes += it.size;
    }
    for (p, e) in &l.unreadable {
        report.failed.push((p.clone(), e.clone()));
    }
    report.failed_count = l.unreadable.len();
    let todo: Vec<&Item> = l.items.iter().filter(|it| it.state != State::Done).collect();
    let total_bytes: u64 = l.items.iter().map(|i| i.size).sum();

    let c = Counters::default();
    let out = Mutex::new(&mut report);
    let record = |it: &Item, at: Option<String>, hash: blake3::Hash| -> io::Result<()> {
        let entry = LogEntry { rel: it.rel.clone(), at, size: it.size, mtime: it.mtime, hash: hash.to_hex().to_string() };
        let mut f = log.lock().map_err(|_| io::Error::other("log lock"))?;
        writeln!(f, "{}", serde_json::to_string(&entry).map_err(io::Error::other)?)?;
        f.flush()
    };

    let work = |i: usize| {
        let it = todo[i];
        if let Ok(mut cur) = c.current.lock() {
            cur.clone_from(&it.rel);
        }
        let counted = std::cell::Cell::new(0u64);
        let count = |n: u64| {
            counted.set(counted.get() + n);
            c.bytes_done.fetch_add(n, Ordering::Relaxed);
            c.bytes_moved.fetch_add(n, Ordering::Relaxed);
        };
        let result = (|| -> io::Result<()> {
            let Some(dst) = under(&dest, &it.rel) else {
                return Err(io::Error::other("unusable name"));
            };
            let mut state = it.state;
            if state == State::Check {
                // Compare without counting twice towards the total.
                let a = hash_file_until(&it.src, &mut |n| count(n), &CANCEL)?;
                let b = hash_file_until(&dst, &mut |n| { c.bytes_moved.fetch_add(n, Ordering::Relaxed); }, &CANCEL)?;
                if a == b {
                    record(it, None, a)?;
                    let mut r = out.lock().map_err(|_| io::Error::other("lock"))?;
                    r.already_files += 1;
                    r.already_bytes += it.size;
                    return Ok(());
                }
                state = State::Conflict;
                c.bytes_done.fetch_sub(counted.replace(0), Ordering::Relaxed);
            }
            let (target, at) = if state == State::Conflict {
                match opts.on_conflict {
                    OnConflict::Skip => {
                        let mut r = out.lock().map_err(|_| io::Error::other("lock"))?;
                        r.skipped_count += 1;
                        if r.skipped.len() < MAX_LISTED {
                            r.skipped.push(it.rel.clone());
                        }
                        return Ok(());
                    }
                    OnConflict::KeepBoth => {
                        let t = alongside(&dst);
                        let rel = t.strip_prefix(&dest).map(rel_string).unwrap_or_default();
                        (t, Some(rel))
                    }
                }
            } else {
                (dst, None)
            };
            let (n, hash) = copy_verified(&it.src, &target, &mut |n| count(n), &CANCEL)?;
            // The original changed while it was copied: keep the copy, but don't log it as done.
            let md = fs::metadata(&it.src)?;
            if md.len() != it.size || mtime_ns(&md) != it.mtime {
                return Err(io::Error::other("the original changed while it was being copied; run again to copy it again"));
            }
            record(it, at.clone(), hash)?;
            let mut r = out.lock().map_err(|_| io::Error::other("lock"))?;
            r.copied_files += 1;
            r.copied_bytes += n;
            if at.is_some() {
                r.kept_both += 1;
            }
            Ok(())
        })();
        // Whatever happened, this file's share of the total is accounted for.
        c.bytes_done.fetch_add(it.size.saturating_sub(counted.get()), Ordering::Relaxed);
        c.files_done.fetch_add(1, Ordering::Relaxed);
        if let Err(e) = result {
            if e.kind() == io::ErrorKind::Interrupted && CANCEL.load(Ordering::Relaxed) {
                return;
            }
            c.failed.fetch_add(1, Ordering::Relaxed);
            if let Ok(mut r) = out.lock() {
                r.failed_count += 1;
                if r.failed.len() < MAX_LISTED {
                    r.failed.push((it.src.display().to_string(), e.to_string()));
                }
            }
        }
    };
    let workers = if opts.workers == 0 { 3 } else { opts.workers };
    drive(
        "copy",
        todo.len(),
        l.items.len() - todo.len(),
        total_bytes - todo.iter().map(|i| i.size).sum::<u64>(),
        total_bytes,
        l.items.len(),
        workers,
        &c,
        progress,
        &work,
    );
    if let Ok(f) = log.lock() {
        let _ = f.sync_all();
    }
    // Empty folders too.
    for s in &opts.sources {
        let src = Path::new(s.trim());
        if !src.is_dir() {
            continue;
        }
        let base = if opts.contents_only { dest.clone() } else { dest.join(source_name(src)) };
        for e in walkdir::WalkDir::new(src)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| e.depth() == 0 || !skip_on_drive_copy(&e.file_name().to_string_lossy()))
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_dir())
        {
            if let Ok(rel) = e.path().strip_prefix(src) {
                let _ = fs::create_dir_all(base.join(rel));
            }
        }
    }
    report.cancelled = CANCEL.load(Ordering::SeqCst);
    report.seconds = started.elapsed().as_secs_f64();
    Ok(report)
}

/// Re-read every copy recorded in `dest`'s transfer log and compare it to
/// the hash taken when it was copied.
pub fn check_transfer(dest: &Path, workers: usize, progress: &mut dyn FnMut(&TransferProgress)) -> Result<CheckReport, ArkivError> {
    let _run = RunGuard::take()?;
    let started = Instant::now();
    let log = read_log(dest);
    if log.is_empty() {
        return Err(ArkivError::InvalidOperation("Nothing was copied into this folder with Transfer yet.".into()));
    }
    let entries: Vec<&LogEntry> = {
        let mut v: Vec<_> = log.values().collect();
        v.sort_by(|a, b| a.rel.cmp(&b.rel));
        v
    };
    let total: u64 = entries.iter().map(|e| e.size).sum();
    let c = Counters::default();
    let report = Mutex::new(CheckReport { dest: dest.display().to_string(), ..Default::default() });
    let work = |i: usize| {
        let e = entries[i];
        if let Ok(mut cur) = c.current.lock() {
            cur.clone_from(&e.rel);
        }
        let mut counted = 0u64;
        let result = match under(dest, e.stored_at()) {
            None => Err(io::Error::other("unusable name")),
            Some(p) if fs::symlink_metadata(&p).is_err() => Err(io::Error::new(io::ErrorKind::NotFound, "missing")),
            Some(p) => hash_file_until(
                &p,
                &mut |n| {
                    counted += n;
                    c.bytes_done.fetch_add(n, Ordering::Relaxed);
                    c.bytes_moved.fetch_add(n, Ordering::Relaxed);
                },
                &CANCEL,
            ),
        };
        c.bytes_done.fetch_add(e.size.saturating_sub(counted), Ordering::Relaxed);
        c.files_done.fetch_add(1, Ordering::Relaxed);
        let Ok(mut r) = report.lock() else { return };
        match result {
            Ok(h) if h.to_hex().as_str() == e.hash && counted == e.size => {
                r.checked += 1;
                r.bytes += e.size;
            }
            Ok(_) => {
                c.failed.fetch_add(1, Ordering::Relaxed);
                r.mismatched.push(e.stored_at().to_string());
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                c.failed.fetch_add(1, Ordering::Relaxed);
                r.missing.push(e.stored_at().to_string());
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted && CANCEL.load(Ordering::Relaxed) => {}
            Err(err) => {
                c.failed.fetch_add(1, Ordering::Relaxed);
                r.unreadable.push((e.stored_at().to_string(), err.to_string()));
            }
        }
    };
    let workers = if workers == 0 { 2 } else { workers };
    drive("check", entries.len(), 0, 0, total, entries.len(), workers, &c, progress, &work);
    let mut r = report.into_inner().map_err(|_| ArkivError::Other("check failed".into()))?;
    r.mismatched.sort();
    r.missing.sort();
    r.mismatched.truncate(MAX_LISTED);
    r.missing.truncate(MAX_LISTED);
    r.unreadable.truncate(MAX_LISTED);
    r.cancelled = CANCEL.load(Ordering::SeqCst);
    r.seconds = started.elapsed().as_secs_f64();
    Ok(r)
}

// ==================== Where to copy from and to ====================

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferDrive {
    pub mount: String,
    pub label: String,
    pub total_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
    /// The operating system or the user's own folders live here: usually
    /// the place to copy *to*, not the drive to empty.
    pub system: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferPlaces {
    pub drives: Vec<TransferDrive>,
    /// The user's home folder, a sensible place to copy to.
    pub home: Option<String>,
}

/// The drives plugged in right now (without adding them to the catalog),
/// and the user's home folder.
pub fn transfer_places() -> TransferPlaces {
    let home = ["HOME", "USERPROFILE"].iter().find_map(std::env::var_os).map(PathBuf::from);
    let mut user_dirs: Vec<String> = ["HOME", "USERPROFILE", "SystemRoot"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|p| path_key(&resolved(Path::new(&p))))
        .collect();
    user_dirs.dedup();
    let drives = crate::volume::detect_system_drives()
        .into_iter()
        .filter_map(|d| {
            let mount = d.mount_path?;
            let mk = path_key(&resolved(Path::new(&mount)));
            let system = crate::volume::is_os_root(Path::new(&mount)) || user_dirs.iter().any(|u| is_within(u, &mk));
            Some(TransferDrive {
                label: d.label.unwrap_or_else(|| mount.clone()),
                mount,
                total_bytes: d.total_bytes,
                available_bytes: d.available_bytes,
                system,
            })
        })
        .collect();
    TransferPlaces { drives, home: home.map(|h| h.display().to_string()) }
}

// ==================== Keeping the computer awake ====================

/// Keeps the computer from sleeping (the screen may still turn off) while
/// it is alive.
pub struct KeepAwake {
    #[allow(dead_code)]
    child: Option<std::process::Child>,
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn SetThreadExecutionState(es_flags: u32) -> u32;
}

impl KeepAwake {
    pub fn new() -> Self {
        #[cfg(windows)]
        {
            const ES_CONTINUOUS: u32 = 0x8000_0000;
            const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
            // SAFETY: plain Win32 call with constant flags.
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
            }
            KeepAwake { child: None }
        }
        #[cfg(target_os = "macos")]
        {
            let child = std::process::Command::new("caffeinate")
                .args(["-i", "-w", &std::process::id().to_string()])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .ok();
            KeepAwake { child }
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            // `cat` ends (and with it the inhibitor) when its input closes:
            // when this guard is dropped, or if Arkiv dies.
            let child = std::process::Command::new("systemd-inhibit")
                .args(["--what=idle:sleep", "--who=Arkiv", "--why=Copying files", "--mode=block", "cat"])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .ok();
            KeepAwake { child }
        }
    }
}

impl Default for KeepAwake {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for KeepAwake {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            const ES_CONTINUOUS: u32 = 0x8000_0000;
            // SAFETY: as above.
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        }
        if let Some(mut c) = self.child.take() {
            drop(c.stdin.take());
            #[cfg(target_os = "macos")]
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(p: &Path, data: &[u8]) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, data).unwrap();
    }

    fn opts(src: &Path, dest: &Path) -> TransferOptions {
        TransferOptions {
            sources: vec![src.display().to_string()],
            dest: dest.display().to_string(),
            ..Default::default()
        }
    }

    /// Tests share the one-transfer-at-a-time flag.
    static SERIAL: Mutex<()> = Mutex::new(());

    #[test]
    fn copies_resumes_and_checks() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let t = tempfile::tempdir().unwrap();
        let src = t.path().join("SSD");
        let dest = t.path().join("PC");
        write(&src.join("a.txt"), b"alpha");
        write(&src.join("photos/b.jpg"), &vec![7u8; 3 * 1024 * 1024 + 5]);
        write(&src.join("photos/2024/c.raw"), b"gamma");
        fs::create_dir_all(src.join("empty")).unwrap();
        write(&src.join("System Volume Information/x"), b"os");

        let plan = plan_transfer(&opts(&src, &dest)).unwrap();
        assert_eq!((plan.files, plan.new_files, plan.done_files), (3, 3, 0));
        assert!(plan.targets[0].ends_with("SSD"));

        let mut last = TransferProgress::default();
        let r = run_transfer(&opts(&src, &dest), &mut |p| last = p.clone()).unwrap();
        assert_eq!(r.copied_files, 3);
        assert!(r.complete(), "{r:?}");
        assert_eq!(last.bytes_done, last.bytes_total);
        assert_eq!(fs::read(dest.join("SSD/photos/2024/c.raw")).unwrap(), b"gamma");
        assert!(dest.join("SSD/empty").is_dir());
        assert!(!dest.join("SSD/System Volume Information").exists());

        // Again: nothing to do.
        let plan = plan_transfer(&opts(&src, &dest)).unwrap();
        assert_eq!((plan.done_files, plan.new_files), (3, 0));
        let r = run_transfer(&opts(&src, &dest), &mut |_| {}).unwrap();
        assert_eq!((r.copied_files, r.already_files), (0, 3));

        // A new file on the drive: only it is copied.
        write(&src.join("new.txt"), b"new");
        let r = run_transfer(&opts(&src, &dest), &mut |_| {}).unwrap();
        assert_eq!((r.copied_files, r.already_files), (1, 3));

        let c = check_transfer(&dest, 0, &mut |_| {}).unwrap();
        assert_eq!(c.checked, 4);
        assert!(c.mismatched.is_empty() && c.missing.is_empty());

        // Damage one copy and remove another: the check notices.
        fs::write(dest.join("SSD/a.txt"), b"alphX").unwrap();
        fs::remove_file(dest.join("SSD/new.txt")).unwrap();
        let c = check_transfer(&dest, 0, &mut |_| {}).unwrap();
        assert_eq!(c.mismatched, vec!["SSD/a.txt".to_string()]);
        assert_eq!(c.missing, vec!["SSD/new.txt".to_string()]);
    }

    #[test]
    fn existing_files_are_compared_and_never_overwritten() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let t = tempfile::tempdir().unwrap();
        let src = t.path().join("SSD");
        let dest = t.path().join("PC");
        write(&src.join("same.txt"), b"same");
        write(&src.join("differs.txt"), b"drive");
        write(&src.join("samesize.txt"), b"AAAA");
        // Copied earlier with another tool.
        write(&dest.join("same.txt"), b"same");
        write(&dest.join("differs.txt"), b"the pc version");
        write(&dest.join("samesize.txt"), b"BBBB");
        let mut o = opts(&src, &dest);
        o.contents_only = true;

        let plan = plan_transfer(&o).unwrap();
        assert_eq!((plan.check_files, plan.conflict_files, plan.new_files), (2, 1, 0));

        let r = run_transfer(&o, &mut |_| {}).unwrap();
        assert_eq!(r.already_files, 1);
        assert_eq!(r.skipped_count, 2);
        assert!(!r.complete());
        assert_eq!(fs::read(dest.join("differs.txt")).unwrap(), b"the pc version");
        assert_eq!(fs::read(dest.join("samesize.txt")).unwrap(), b"BBBB");

        o.on_conflict = OnConflict::KeepBoth;
        let r = run_transfer(&o, &mut |_| {}).unwrap();
        assert_eq!((r.kept_both, r.already_files), (2, 1));
        assert_eq!(fs::read(dest.join("differs (2).txt")).unwrap(), b"drive");
        assert_eq!(fs::read(dest.join("samesize (2).txt")).unwrap(), b"AAAA");
        // And a third run doesn't make "(3)" copies.
        let r = run_transfer(&o, &mut |_| {}).unwrap();
        assert_eq!((r.copied_files, r.already_files), (0, 3));
        assert!(r.complete());
    }

    #[test]
    fn refuses_bad_destinations_and_name_clashes() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let t = tempfile::tempdir().unwrap();
        let src = t.path().join("SSD");
        write(&src.join("a"), b"a");
        assert!(plan_transfer(&opts(&src, &src.join("inside"))).is_err());
        assert!(plan_transfer(&opts(&src.join("a"), &src)).is_err());
        let other = t.path().join("x/SSD");
        write(&other.join("b"), b"b");
        let o = TransferOptions {
            sources: vec![src.display().to_string(), other.display().to_string()],
            dest: t.path().join("PC").display().to_string(),
            ..Default::default()
        };
        assert!(plan_transfer(&o).is_err());
        assert!(plan_transfer(&opts(&t.path().join("gone"), &t.path().join("PC"))).is_err());
    }

    #[test]
    fn single_files_and_cancel() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let t = tempfile::tempdir().unwrap();
        let f = t.path().join("movie.mkv");
        write(&f, &vec![1u8; 4 * 1024 * 1024]);
        let dest = t.path().join("PC");
        // Stopped as soon as it reports: nothing half-written is left.
        let r = run_transfer(&opts(&f, &dest), &mut |_| cancel()).unwrap();
        assert!(r.cancelled);
        assert!(!is_running());
        let r = run_transfer(&opts(&f, &dest), &mut |_| {}).unwrap();
        assert_eq!(r.copied_files + r.already_files, 1);
        assert_eq!(fs::metadata(dest.join("movie.mkv")).unwrap().len(), 4 * 1024 * 1024);
        let leftovers: Vec<_> = fs::read_dir(&dest)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(crate::relocate::PART_SUFFIX))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn places_mark_the_system_drive() {
        let p = transfer_places();
        assert!(p.home.is_some());
        // The drive the OS runs from is offered as a destination, not as a drive to empty.
        if let Some(root) = p.drives.iter().find(|d| crate::volume::is_os_root(Path::new(&d.mount))) {
            assert!(root.system);
        }
    }

    #[test]
    fn drive_roots_get_a_name() {
        #[cfg(windows)]
        assert_eq!(source_name(Path::new("E:\\")), "Drive E");
        assert_eq!(source_name(Path::new("/Volumes/WD Blue")), "WD Blue");
    }
}
