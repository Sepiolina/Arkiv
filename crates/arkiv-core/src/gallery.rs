//! The gallery: pictures and videos of the catalog, newest first.
//!
//! "Newest" goes by when a photo was taken, not by when its file was last
//! written: that changes with every copy or edit. Arkiv finds it inside the
//! photo (EXIF), else in the file name (`IMG_20240512_…`, `Screenshot
//! 2025-01-10`), else takes the file's own date. Reading it needs a look into
//! every file once; what was found is remembered in the table `gallery` of the
//! catalog. Files that weren't read yet are shown by name or file date.
//!
//! All times are "clock on the wall" times: a photo taken at noon in Tokyo
//! belongs to that noon, wherever it is looked at.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::find::Query;
use crate::query::{decorate, online_volumes, FileRow};
use crate::store::{with_store, with_store_mut};
use crate::system_files::SystemFiles;

/// Extra table, made when first needed. Versions of Arkiv without a gallery
/// never look at it, so the catalog stays usable for them.
const TABLE: &str = "CREATE TABLE IF NOT EXISTS gallery(
    file_id INTEGER PRIMARY KEY, size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL,
    taken INTEGER, width INTEGER, height INTEGER, moving INTEGER NOT NULL DEFAULT 0)";

/// Pictures an older catalog still lists as "other".
const ALSO_PICTURES: &str = "('apng','jfif','cr3','orf','rw2','raf')";

/// Which files the gallery is about.
fn is_media() -> String {
    format!("files.missing = 0 AND (files.kind IN ('image','video') OR lower(ifnull(files.ext, '')) IN {ALSO_PICTURES})")
}

/// Joins what was read about a file, as long as the file is still the same.
const READ: &str = "LEFT JOIN gallery g ON g.file_id = files.id AND g.size = files.size AND g.mtime_ns = files.mtime_ns";

/// Pictures up to this size each way are icons, not photos.
const ICON: u32 = 96;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Show {
    #[default]
    All,
    Photos,
    /// GIFs and other pictures that move.
    Animated,
    Videos,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GalleryFilter {
    pub show: Show,
    /// Same rules as the search page.
    pub text: String,
    /// Only what is directly in this folder.
    pub folder: Option<Place>,
    /// Also icons and the pictures of programs.
    pub with_app_files: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub volume_id: i64,
    pub path: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Month {
    pub year: i32,
    /// 1 to 12
    pub month: u32,
    pub count: u32,
}

/// Everything the page needs to lay itself out, without the files themselves.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryIndex {
    /// Newest first.
    pub ids: Vec<i64>,
    /// How `ids` falls apart into months, in the same order.
    pub months: Vec<Month>,
    pub photos: u32,
    pub animated: u32,
    pub videos: u32,
    /// Icons and pictures of programs that were left out.
    pub left_out: u32,
    /// Files that can be read now but weren't yet, see [`read_some`].
    pub unread: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryFile {
    #[serde(flatten)]
    pub file: FileRow,
    /// Wall clock time, in seconds as if it were UTC.
    pub taken: i64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub moving: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryFolder {
    pub volume_id: i64,
    pub path: String,
    pub name: String,
    pub drive: Option<String>,
    pub count: u32,
    /// Its newest pictures, for the cover.
    pub cover: Vec<i64>,
    pub newest: i64,
}

/// The file's own date as wall clock time.
const FILE_TIME: &str = "CAST(strftime('%s', files.mtime_ns / 1000000000, 'unixepoch', 'localtime') AS INTEGER)";

struct Item {
    id: i64,
    taken: i64,
    volume_id: i64,
    parent: String,
}

/// Days since 1970 to year, month, day (Howard Hinnant's algorithm).
fn civil(days: i64) -> (i32, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    ((yoe + era * 400 + i64::from(m <= 2)) as i32, m, d)
}

fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = i64::from(y) - i64::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = (i64::from(m) + 9) % 12;
    let doy = (153 * mp + 2) / 5 + i64::from(d) - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// Wall clock seconds, or None for a day that doesn't exist or can't be right.
fn wall(y: i32, m: u32, d: u32, h: u32, min: u32, s: u32) -> Option<i64> {
    if !(1..=12).contains(&m) || d == 0 || h > 23 || min > 59 || s > 60 || y < 1900 {
        return None;
    }
    let days = days_from_civil(y, m, d);
    if civil(days) != (y, m, d) {
        return None;
    }
    let t = days * 86_400 + i64::from(h) * 3600 + i64::from(min) * 60 + i64::from(s.min(59));
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    // Cameras with a wrong clock exist; photos from the day after tomorrow don't.
    (t < now + 2 * 86_400).then_some(t)
}

/// A date that phones, chat apps and screenshot tools put in file names.
fn date_in_name(name: &str) -> Option<i64> {
    if name.bytes().filter(u8::is_ascii_digit).count() < 8 {
        return None;
    }
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(
            r"(?:^|[^0-9])((?:19|20)[0-9]{2})([-_.]?)([01][0-9])([-_.]?)([0-3][0-9])(?:(?:[-_ T.]| at |, )?([0-2][0-9])[-_.:h]?([0-5][0-9])[-_.:m]?([0-5][0-9])|[^0-9]|$)",
        )
        .expect("a valid pattern")
    });
    let c = re.captures(name)?;
    if c[2] != c[4] {
        return None; // 2024-0512 is no date
    }
    let n = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<u32>().ok());
    let (y, m, d) = (n(1)? as i32, n(3)?, n(5)?);
    wall(y, m, d, n(6).unwrap_or(0), n(7).unwrap_or(0), n(8).unwrap_or(0)).or_else(|| wall(y, m, d, 0, 0, 0))
}

fn make_table(conn: &Connection) {
    if let Err(e) = conn.execute_batch(TABLE) {
        eprintln!("[arkiv] gallery table: {e}");
    }
}

/// Every file that belongs in the gallery with these settings, newest first.
fn collect(filter: &GalleryFilter) -> (Vec<Item>, GalleryIndex) {
    let online = online_volumes();
    let query = Query::parse(&filter.text);
    let any_text = filter.text.trim().is_empty();
    with_store_mut(|s| make_table(s.files.conn()));
    with_store(|s| {
        let conn = s.files.conn();
        let mut judge = (!filter.with_app_files).then(|| SystemFiles::for_whole_catalog(conn));
        let mut out = GalleryIndex::default();
        let mut items = Vec::new();
        let sql = format!(
            "SELECT files.id, files.volume_id, files.parent_path, files.name, files.ext, files.kind, files.abs_path, \
             files.rel_path, g.file_id IS NOT NULL, g.moving, g.width, g.height, coalesce(g.taken, {FILE_TIME}) \
             FROM files {READ} WHERE {}{}",
            is_media(),
            if filter.folder.is_some() { " AND files.volume_id = ?1 AND files.parent_path = ?2" } else { "" }
        );
        let mut run = || -> rusqlite::Result<()> {
            let mut st = conn.prepare_cached(&sql)?;
            let mut rows = match &filter.folder {
                Some(f) => st.query(params![f.volume_id, f.path])?,
                None => st.query([])?,
            };
            while let Some(r) = rows.next()? {
                let volume_id: i64 = r.get(1)?;
                let text = |i: usize| r.get_ref(i).ok().and_then(|v| v.as_str_or_null().ok().flatten()).unwrap_or("");
                let (parent, name, ext, abs) = (text(2), text(3), text(4), text(6));
                if !any_text && !query.matches(name, text(7)) {
                    continue;
                }
                let read: bool = r.get(8)?;
                let (w, h): (Option<u32>, Option<u32>) = (r.get(10)?, r.get(11)?);
                if let Some(judge) = judge.as_mut() {
                    let icon = ext.eq_ignore_ascii_case("ico") || matches!((w, h), (Some(w), Some(h)) if w <= ICON && h <= ICON);
                    if icon || judge.is_system_file(conn, volume_id, parent, name, Some(ext), abs) {
                        out.left_out += 1;
                        continue;
                    }
                }
                if !read && online.get(&volume_id).copied().unwrap_or(false) {
                    out.unread += 1;
                }
                let video = text(5) == "video";
                let moving = r.get::<_, Option<bool>>(9)?.unwrap_or(false) || (!read && moves_by_name(ext));
                let show = match (video, moving) {
                    (true, _) => {
                        out.videos += 1;
                        Show::Videos
                    }
                    (_, true) => {
                        out.animated += 1;
                        Show::Animated
                    }
                    _ => {
                        out.photos += 1;
                        Show::Photos
                    }
                };
                if filter.show != Show::All && filter.show != show {
                    continue;
                }
                let mut taken: i64 = r.get::<_, Option<i64>>(12)?.unwrap_or(0);
                if !read {
                    taken = date_in_name(name).unwrap_or(taken);
                }
                items.push(Item { id: r.get(0)?, taken, volume_id, parent: parent.to_string() });
            }
            Ok(())
        };
        if let Err(e) = run() {
            eprintln!("[arkiv] gallery failed: {e}");
        }
        items.sort_unstable_by(|a, b| b.taken.cmp(&a.taken).then(b.id.cmp(&a.id)));
        (items, out)
    })
}

fn moves_by_name(ext: &str) -> bool {
    ext.eq_ignore_ascii_case("gif") || ext.eq_ignore_ascii_case("apng")
}

pub fn gallery_index(filter: &GalleryFilter) -> GalleryIndex {
    let (items, mut out) = collect(filter);
    out.ids.reserve(items.len());
    for it in &items {
        out.ids.push(it.id);
        let (year, month, _) = civil(it.taken.div_euclid(86_400));
        match out.months.last_mut() {
            Some(m) if (m.year, m.month) == (year, month) => m.count += 1,
            _ => out.months.push(Month { year, month, count: 1 }),
        }
    }
    out
}

/// The folders these files are in, the one with the newest file first.
pub fn gallery_folders(filter: &GalleryFilter) -> Vec<GalleryFolder> {
    const COVER: usize = 4;
    let (items, _) = collect(filter);
    let drives: HashMap<i64, Option<String>> =
        with_store(|s| s.drives.iter().map(|d| (d.id, d.label.clone())).collect());
    let mut at: HashMap<(i64, String), usize> = HashMap::new();
    let mut out: Vec<GalleryFolder> = Vec::new();
    for it in items {
        let i = *at.entry((it.volume_id, it.parent)).or_insert_with_key(|(volume_id, path)| {
            let drive = drives.get(volume_id).cloned().flatten();
            let name = path.rsplit('/').next().filter(|n| !n.is_empty()).map(str::to_string);
            out.push(GalleryFolder {
                volume_id: *volume_id,
                name: name.or_else(|| drive.clone()).unwrap_or_else(|| "Drive".into()),
                path: path.clone(),
                drive,
                count: 0,
                cover: Vec::new(),
                newest: it.taken,
            });
            out.len() - 1
        });
        out[i].count += 1;
        if out[i].cover.len() < COVER {
            out[i].cover.push(it.id);
        }
    }
    out
}

/// The files themselves, in the order asked for. Ids that are gone are left out.
pub fn gallery_files(ids: &[i64]) -> Vec<GalleryFile> {
    let online = online_volumes();
    with_store_mut(|s| make_table(s.files.conn()));
    with_store(|s| {
        let conn = s.files.conn();
        ids.iter()
            .take(1000)
            .filter_map(|id| {
                let file = decorate(s.files.get(*id)?, &online);
                let sql = format!(
                    "SELECT g.file_id IS NOT NULL, g.moving, g.width, g.height, coalesce(g.taken, {FILE_TIME}) FROM files {READ} WHERE files.id = ?1"
                );
                type Seen = (bool, Option<bool>, Option<u32>, Option<u32>, Option<i64>);
                let seen: Seen = conn
                    .prepare_cached(&sql)
                    .and_then(|mut st| st.query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))))
                    .ok()?;
                let (read, moving, width, height, taken) = seen;
                let named = if read { None } else { date_in_name(&file.name) };
                let moving = if read { moving == Some(true) } else { moves_by_name(file.ext.as_deref().unwrap_or("")) };
                Some(GalleryFile { taken: named.or(taken).unwrap_or(0), width, height, moving, file })
            })
            .collect()
    })
}

// ==================== Looking into the files ====================

#[derive(Debug, Clone, Default, PartialEq)]
struct Seen {
    taken: Option<i64>,
    width: Option<u32>,
    height: Option<u32>,
    moving: bool,
}

/// Larger ones of these would have to be read whole to find the date.
const MAX_WHOLE: u64 = 64 * 1024 * 1024;

fn look_at(path: &Path, name: &str, video: bool) -> Seen {
    let mut out = Seen { taken: date_in_name(name), ..Default::default() };
    let Ok(meta) = fs::metadata(path) else { return out };
    if video || !meta.is_file() || crate::preview::only_in_cloud(&meta) {
        return out;
    }
    // A broken file must not end the whole round.
    let inside = std::panic::catch_unwind(|| {
        let taken = if meta.len() <= MAX_WHOLE || !is_tiff_like(path) { exif_date(path) } else { None };
        (taken, crate::thumbs::picture_size(path), moves(path))
    });
    if let Ok((taken, size, moving)) = inside {
        out.taken = taken.or(out.taken);
        (out.width, out.height) = (size.map(|s| s.0), size.map(|s| s.1));
        out.moving = moving.unwrap_or(false);
    }
    out
}

fn is_tiff_like(path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    matches!(ext.as_str(), "tif" | "tiff" | "dng" | "nef" | "arw" | "cr2" | "orf" | "rw2")
}

fn exif_date(path: &Path) -> Option<i64> {
    use exif::{In, Tag, Value};
    let mut reader = BufReader::new(File::open(path).ok()?);
    let found = exif::Reader::new().read_from_container(&mut reader).ok()?;
    [Tag::DateTimeOriginal, Tag::DateTimeDigitized].iter().find_map(|tag| {
        let Value::Ascii(v) = &found.get_field(*tag, In::PRIMARY)?.value else { return None };
        let d = exif::DateTime::from_ascii(v.first()?).ok()?;
        wall(i32::from(d.year), d.month.into(), d.day.into(), d.hour.into(), d.minute.into(), d.second.into())
    })
}

/// Whether a picture has more than one frame, from the first part of the file.
fn moves(path: &Path) -> Option<bool> {
    let mut f = BufReader::new(File::open(path).ok()?);
    let mut head = [0u8; 13];
    f.read_exact(&mut head).ok()?;
    if &head[..8] == b"\x89PNG\r\n\x1a\n" {
        f.seek(SeekFrom::Start(8)).ok()?;
        // The "this moves" part has to come before the picture itself.
        for _ in 0..200 {
            let mut chunk = [0u8; 8];
            f.read_exact(&mut chunk).ok()?;
            let len = u32::from_be_bytes(chunk[..4].try_into().ok()?);
            match &chunk[4..] {
                b"acTL" => {
                    let mut frames = [0u8; 4];
                    f.read_exact(&mut frames).ok()?;
                    return Some(u32::from_be_bytes(frames) > 1);
                }
                b"IDAT" | b"IEND" => return Some(false),
                _ => f.seek_relative(i64::from(len) + 4).ok()?,
            }
        }
        return Some(false);
    }
    if &head[..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        let mut rest = [0u8; 8]; // the rest of "VP8X", its length, the flags
        f.read_exact(&mut rest).ok()?;
        return Some(&rest[..3] == b"P8X" && head[12] == b'V' && rest[7] & 0x02 != 0);
    }
    if &head[..4] == b"GIF8" {
        let table = |flags: u8| if flags & 0x80 != 0 { 3i64 << ((flags & 7) + 1) } else { 0 };
        f.seek_relative(table(head[10])).ok()?;
        let mut frames = 0;
        loop {
            let mut kind = [0u8; 1];
            f.read_exact(&mut kind).ok()?;
            match kind[0] {
                0x2C => {
                    frames += 1;
                    if frames > 1 {
                        return Some(true);
                    }
                    let mut desc = [0u8; 9];
                    f.read_exact(&mut desc).ok()?;
                    f.seek_relative(table(desc[8]) + 1).ok()?;
                }
                0x21 => f.seek_relative(1).ok()?,
                _ => return Some(false),
            }
            // Blocks of up to 255 bytes, ended by an empty one.
            loop {
                let mut len = [0u8; 1];
                f.read_exact(&mut len).ok()?;
                if len[0] == 0 {
                    break;
                }
                f.seek_relative(i64::from(len[0])).ok()?;
            }
        }
    }
    let mut brand = [0u8; 12];
    brand.copy_from_slice(&head[..12]);
    Some(&brand[4..12] == b"ftypavis")
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadReport {
    pub read: u32,
    /// Nothing is left to read for now.
    pub done: bool,
}

/// Look into the next files that weren't read yet, newest first, for about
/// `budget`. Called again and again while the gallery is open.
pub fn read_some(budget: Duration) -> ReadReport {
    const BATCH: usize = 3000;
    let online: Vec<String> = online_volumes().into_iter().filter(|(_, on)| *on).map(|(id, _)| id.to_string()).collect();
    with_store_mut(|s| make_table(s.files.conn()));
    type Todo = (i64, i64, i64, String, String, bool);
    let todo: Vec<Todo> = with_store(|s| {
        let sql = format!(
            "SELECT files.id, files.size, files.mtime_ns, files.abs_path, files.name, ifnull(files.kind, '') = 'video' FROM files {READ} \
             WHERE {} AND g.file_id IS NULL AND files.volume_id IN ({}) ORDER BY files.mtime_ns DESC LIMIT {BATCH}",
            is_media(),
            online.join(",")
        );
        let conn = s.files.conn();
        conn.prepare(&sql)
            .and_then(|mut st| {
                let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?;
                rows.collect()
            })
            .unwrap_or_else(|e| {
                eprintln!("[arkiv] gallery: {e}");
                Vec::new()
            })
    });
    let end = Instant::now() + budget;
    let next = AtomicUsize::new(0);
    let seen: Mutex<Vec<(usize, Seen)>> = Mutex::new(Vec::with_capacity(todo.len()));
    // A few at once helps SSDs; more would only make a hard disk jump about.
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism().map_or(2, |n| n.get().clamp(1, 4)) {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                // At least one, so a slow drive still gets somewhere.
                if i >= todo.len() || (i > 0 && Instant::now() >= end) {
                    return;
                }
                let found = look_at(Path::new(&todo[i].3), &todo[i].4, todo[i].5);
                seen.lock().unwrap_or_else(|e| e.into_inner()).push((i, found));
            });
        }
    });
    let seen = seen.into_inner().unwrap_or_else(|e| e.into_inner());
    let done = todo.len() < BATCH && seen.len() == todo.len();
    let saved = with_store_mut(|s| -> rusqlite::Result<()> {
        let conn = s.files.conn();
        let mut st = conn.prepare_cached(
            "INSERT OR REPLACE INTO gallery(file_id, size, mtime_ns, taken, width, height, moving) \
             VALUES (?1, ?2, ?3, coalesce(?4, CAST(strftime('%s', ?3 / 1000000000, 'unixepoch', 'localtime') AS INTEGER)), ?5, ?6, ?7)",
        )?;
        for (i, x) in &seen {
            let t = &todo[*i];
            st.execute(params![t.0, t.1, t.2, x.taken, x.width, x.height, x.moving])?;
        }
        if done {
            conn.execute("DELETE FROM gallery WHERE file_id NOT IN (SELECT id FROM files)", [])?;
        }
        Ok(())
    });
    if let Err(e) = saved {
        // Say "done": trying the same files again and again helps nobody.
        eprintln!("[arkiv] couldn't remember what is in the gallery: {e}");
        return ReadReport { read: 0, done: true };
    }
    ReadReport { read: seen.len() as u32, done }
}

// ==================== The files as they are ====================

/// What the viewer may be given as it is: files a web view can draw or play.
pub fn media_type(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "png" | "apng" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        _ => return None,
    })
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Served {
    pub status: u16,
    pub mime: &'static str,
    /// `Content-Range`, for part of a file.
    pub range: Option<String>,
    pub body: Vec<u8>,
}

/// Longest piece of a video handed out at once; players ask for the next one.
const PIECE: u64 = 2 * 1024 * 1024;
/// Largest file handed out whole.
const WHOLE: u64 = 256 * 1024 * 1024;

fn refuse(status: u16) -> Served {
    Served { status, mime: "text/plain", ..Default::default() }
}

/// First and last byte asked for by a `Range` header.
fn parse_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    if spec.contains(',') || len == 0 {
        return None;
    }
    let (from, to) = spec.split_once('-')?;
    let (from, to) = (from.trim(), to.trim());
    let (a, b) = if from.is_empty() {
        let last: u64 = to.parse().ok()?;
        (len.saturating_sub(last.max(1)), len - 1)
    } else {
        (from.parse().ok()?, if to.is_empty() { len - 1 } else { to.parse::<u64>().ok()?.min(len - 1) })
    };
    (a <= b && a < len).then_some((a, b))
}

/// A picture or video of the catalog, by its id only: no path ever comes from
/// the page, and nothing but pictures and videos is handed out.
pub fn serve(file_id: i64, range: Option<&str>) -> Served {
    let Some(file) = with_store(|s| s.files.get(file_id)) else { return refuse(404) };
    let path = PathBuf::from(&file.abs_path);
    let Some(mime) = media_type(&path) else { return refuse(404) };
    let Ok(meta) = fs::metadata(&path) else { return refuse(404) };
    if !meta.is_file() || crate::preview::only_in_cloud(&meta) {
        return refuse(404);
    }
    let len = meta.len();
    let read = |from: u64, count: u64| -> std::io::Result<Vec<u8>> {
        let mut f = File::open(&path)?;
        f.seek(SeekFrom::Start(from))?;
        let mut body = Vec::with_capacity(count as usize);
        f.take(count).read_to_end(&mut body)?;
        Ok(body)
    };
    if let Some(header) = range {
        let Some((a, b)) = parse_range(header, len) else {
            return Served { range: Some(format!("bytes */{len}")), ..refuse(416) };
        };
        let b = b.min(a + PIECE - 1);
        return match read(a, b - a + 1) {
            Ok(body) if !body.is_empty() => {
                let last = a + body.len() as u64 - 1;
                Served { status: 206, mime, range: Some(format!("bytes {a}-{last}/{len}")), body }
            }
            _ => refuse(404),
        };
    }
    if len > WHOLE {
        return refuse(413);
    }
    match read(0, len) {
        Ok(body) => Served { status: 200, mime, range: None, body },
        Err(_) => refuse(404),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scan::scan_root_into_catalog;
    use crate::store::test_support::isolated_store;
    use crate::volume::add_new_root;
    use image::{Rgb, RgbImage};
    use std::io::Write;
    use std::sync::atomic::AtomicBool;

    /// An everyday folder. The usual temporary ones are hidden, and on Windows
    /// inside AppData: pictures in there are left out.
    fn folder() -> tempfile::TempDir {
        let target = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).unwrap().join("target");
        fs::create_dir_all(&target).unwrap();
        tempfile::Builder::new().prefix("gallery").tempdir_in(target).unwrap()
    }

    fn at(t: i64) -> (i32, u32, u32, i64) {
        let (y, m, d) = civil(t.div_euclid(86_400));
        (y, m, d, t.rem_euclid(86_400))
    }

    #[test]
    fn dates_go_there_and_back() {
        for (y, m, d) in [(1970, 1, 1), (1969, 12, 31), (2000, 2, 29), (2024, 2, 29), (2026, 12, 31), (1900, 3, 1)] {
            assert_eq!(civil(days_from_civil(y, m, d)), (y, m, d));
        }
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2000, 1, 1), 10_957);
        assert!(wall(2023, 2, 29, 0, 0, 0).is_none() && wall(2023, 13, 1, 0, 0, 0).is_none());
        assert!(wall(2999, 1, 1, 0, 0, 0).is_none(), "from the future");
    }

    #[test]
    fn dates_in_names_are_understood() {
        let noon = 12 * 3600 + 34 * 60 + 56;
        for (name, want) in [
            ("IMG_20240512_123456.jpg", Some((2024, 5, 12, noon))),
            ("PXL_20240512_123456789.jpg", Some((2024, 5, 12, noon))),
            ("20240512123456.jpg", Some((2024, 5, 12, noon))),
            ("Screenshot 2024-05-12 at 12.34.56.png", Some((2024, 5, 12, noon))),
            ("Screenshot_2024-05-12-12-34-56.png", Some((2024, 5, 12, noon))),
            ("signal-2024-05-12-123456.jpg", Some((2024, 5, 12, noon))),
            ("IMG-20240512-WA0001.jpg", Some((2024, 5, 12, 0))),
            ("2024.05.12 Beach.jpg", Some((2024, 5, 12, 0))),
            ("20240512.jpg", Some((2024, 5, 12, 0))),
            ("IMG_1234.jpg", None),
            ("20241399.jpg", None),
            ("2024-0512.jpg", None),
            ("order 120240512.jpg", None),
            ("1920x1080.png", None),
            ("holiday 2024.jpg", None),
        ] {
            assert_eq!(date_in_name(name).map(at), want, "{name}");
        }
    }

    fn png(path: &Path, w: u32, h: u32) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        RgbImage::from_pixel(w, h, Rgb([9, 90, 200])).save_with_format(path, image::ImageFormat::Png).unwrap();
    }

    /// The same picture, with the part that says "this has `frames` frames".
    fn moving_png(path: &Path, frames: u32) {
        png(path, 200, 200);
        let bytes = fs::read(path).unwrap();
        let mut out = bytes[..33].to_vec(); // signature and IHDR
        out.extend(8u32.to_be_bytes());
        out.extend(b"acTL");
        out.extend(frames.to_be_bytes());
        out.extend([0; 8]); // plays, checksum (not looked at)
        out.extend(&bytes[33..]);
        fs::write(path, out).unwrap();
    }

    fn gif(path: &Path, frames: usize) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut enc = image::codecs::gif::GifEncoder::new(File::create(path).unwrap());
        for i in 0..frames {
            let img = image::RgbaImage::from_pixel(200, 200, image::Rgba([i as u8 * 40, 0, 0, 255]));
            enc.encode_frame(image::Frame::new(img)).unwrap();
        }
    }

    /// A JPEG that says when it was taken.
    fn photo(path: &Path, taken: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut jpg = Vec::new();
        image::DynamicImage::ImageRgb8(RgbImage::from_pixel(300, 200, Rgb([200, 90, 9])))
            .write_to(&mut std::io::Cursor::new(&mut jpg), image::ImageFormat::Jpeg)
            .unwrap();
        let mut exif = b"Exif\0\0II*\0\x08\0\0\0".to_vec();
        exif.extend(b"\x01\0\x69\x87\x04\0\x01\0\0\0\x1a\0\0\0\0\0\0\0"); // one entry: details are at 26
        exif.extend(b"\x01\0\x03\x90\x02\0\x14\0\0\0\x2c\0\0\0\0\0\0\0"); // DateTimeOriginal at 44
        exif.extend(taken.as_bytes());
        exif.push(0);
        let mut out = jpg[..2].to_vec();
        out.extend([0xFF, 0xE1]);
        out.extend(((exif.len() + 2) as u16).to_be_bytes());
        out.extend(exif);
        out.extend(&jpg[2..]);
        fs::write(path, out).unwrap();
    }

    fn scanned(dir: &Path) {
        let root = add_new_root(dir.to_str().unwrap()).unwrap();
        scan_root_into_catalog(root.id, None, &AtomicBool::new(false), |_| {}).unwrap();
    }

    fn read_all() -> u32 {
        let mut n = 0;
        loop {
            let r = read_some(Duration::from_secs(5));
            n += r.read;
            if r.done {
                return n;
            }
        }
    }

    fn names(index: &GalleryIndex) -> Vec<String> {
        gallery_files(&index.ids).into_iter().map(|f| f.file.name).collect()
    }

    #[test]
    fn what_moves_is_recognised() {
        let t = folder();
        let p = |n: &str| t.path().join(n);
        png(&p("still.png"), 50, 50);
        moving_png(&p("moving.png"), 3);
        moving_png(&p("one.png"), 1);
        gif(&p("still.gif"), 1);
        gif(&p("moving.gif"), 3);
        fs::write(p("moving.webp"), b"RIFF\x20\0\0\0WEBPVP8X\x0a\0\0\0\x02\0\0\0").unwrap();
        fs::write(p("still.webp"), b"RIFF\x20\0\0\0WEBPVP8X\x0a\0\0\0\x10\0\0\0").unwrap();
        fs::write(p("plain.webp"), b"RIFF\x20\0\0\0WEBPVP8 \x0a\0\0\0\x02\0\0\0").unwrap();
        for (name, want) in [
            ("still.png", Some(false)),
            ("moving.png", Some(true)),
            ("one.png", Some(false)),
            ("still.gif", Some(false)),
            ("moving.gif", Some(true)),
            ("moving.webp", Some(true)),
            ("still.webp", Some(false)),
            ("plain.webp", Some(false)),
        ] {
            assert_eq!(moves(&p(name)), want, "{name}");
        }
        // Cut short anywhere: no crash, no endless loop.
        for name in ["moving.png", "moving.gif", "moving.webp"] {
            let bytes = fs::read(p(name)).unwrap();
            for cut in 0..bytes.len().min(120) {
                fs::write(p("cut"), &bytes[..cut]).unwrap();
                let _ = moves(&p("cut"));
            }
        }
    }

    #[test]
    fn photos_come_by_the_day_they_were_taken() {
        let t = folder();
        let _s = isolated_store(t.path());
        let dir = t.path().join("Pictures");
        photo(&dir.join("Trip/old.jpg"), "2019:07:04 10:00:00");
        photo(&dir.join("Trip/older.jpg"), "2019:07:03 10:00:00");
        photo(&dir.join("broken clock.jpg"), "0000:00:00 00:00:00");
        png(&dir.join("Screenshot 2021-03-05 at 08.00.00.png"), 400, 300);
        moving_png(&dir.join("fun.png"), 4);
        fs::write(dir.join("clip.webm"), b"not really").unwrap();
        fs::write(dir.join("song.mp3"), b"no picture").unwrap();
        scanned(&dir);

        let before = gallery_index(&GalleryFilter::default());
        assert_eq!((before.ids.len(), before.unread), (6, 6));
        assert_eq!(names(&before).last().unwrap(), "Screenshot 2021-03-05 at 08.00.00.png", "the name is enough for a start");

        assert_eq!(read_all(), 6);
        assert_eq!(read_all(), 0, "once is enough");
        let all = gallery_index(&GalleryFilter::default());
        assert_eq!((all.photos, all.animated, all.videos, all.unread), (4, 1, 1, 0));
        let order = names(&all);
        assert_eq!(order[3..], ["Screenshot 2021-03-05 at 08.00.00.png", "old.jpg", "older.jpg"]);
        assert_eq!(all.months.last().unwrap(), &Month { year: 2019, month: 7, count: 2 });
        assert_eq!(all.months.iter().map(|m| m.count as usize).sum::<usize>(), all.ids.len());

        let only = |show| names(&gallery_index(&GalleryFilter { show, ..Default::default() }));
        assert_eq!(only(Show::Animated), ["fun.png"]);
        assert_eq!(only(Show::Videos), ["clip.webm"]);
        assert_eq!(only(Show::Photos).len(), 4);
        let text = GalleryFilter { text: "trip old".into(), ..Default::default() };
        assert_eq!(names(&gallery_index(&text)), ["old.jpg", "older.jpg"]);

        let f = &gallery_files(&all.ids[4..5])[0];
        assert_eq!((f.width, f.height, f.moving), (Some(300), Some(200), false));
        assert_eq!(at(f.taken), (2019, 7, 4, 36_000));

        let folders = gallery_folders(&GalleryFilter::default());
        assert_eq!(folders.iter().map(|f| (f.name.as_str(), f.count)).collect::<Vec<_>>(), [("Pictures", 4), ("Trip", 2)]);
        let trip = Place { volume_id: folders[1].volume_id, path: folders[1].path.clone() };
        assert_eq!(names(&gallery_index(&GalleryFilter { folder: Some(trip), ..Default::default() })), ["old.jpg", "older.jpg"]);
    }

    #[test]
    fn a_changed_file_is_read_again() {
        let t = folder();
        let _s = isolated_store(t.path());
        let dir = t.path().join("Pictures");
        photo(&dir.join("a.jpg"), "2019:07:04 10:00:00");
        scanned(&dir);
        read_all();
        photo(&dir.join("a.jpg"), "2015:01:02 10:00:00");
        fs::OpenOptions::new().append(true).open(dir.join("a.jpg")).unwrap().write_all(b"more").unwrap();
        scanned(&dir);
        assert_eq!(gallery_index(&GalleryFilter::default()).unread, 1);
        assert_eq!(read_all(), 1);
        assert_eq!(gallery_index(&GalleryFilter::default()).months, [Month { year: 2015, month: 1, count: 1 }]);
    }

    #[test]
    fn icons_and_program_pictures_stay_out_unless_asked() {
        let t = folder();
        let _s = isolated_store(t.path());
        let dir = t.path().join("Stuff");
        png(&dir.join("Holiday/beach.png"), 800, 600);
        png(&dir.join("Holiday/tiny.png"), 32, 32);
        png(&dir.join("steamapps/common/Racer/logo.png"), 800, 600);
        scanned(&dir);
        read_all();
        let own = gallery_index(&GalleryFilter::default());
        assert_eq!((names(&own), own.left_out), (vec!["beach.png".to_string()], 2));
        let all = gallery_index(&GalleryFilter { with_app_files: true, ..Default::default() });
        assert_eq!((all.ids.len(), all.left_out), (3, 0));
    }

    #[test]
    fn only_pictures_and_videos_are_handed_out() {
        let t = folder();
        let _s = isolated_store(t.path());
        let dir = t.path().join("d");
        png(&dir.join("a.png"), 100, 100);
        fs::write(dir.join("clip.webm"), (0..=255u8).cycle().take(5_000_000).collect::<Vec<_>>()).unwrap();
        fs::write(dir.join("secret.txt"), b"secret").unwrap();
        scanned(&dir);
        let id = |name: &str| crate::query::get_catalog_files().into_iter().find(|f| f.name == name).unwrap().id;

        let whole = serve(id("a.png"), None);
        assert_eq!((whole.status, whole.mime, &whole.body), (200, "image/png", &fs::read(dir.join("a.png")).unwrap()));
        assert_eq!(serve(id("secret.txt"), None).status, 404);
        assert_eq!(serve(-1, None).status, 404);

        let clip = id("clip.webm");
        let first = serve(clip, Some("bytes=0-"));
        assert_eq!((first.status, first.body.len() as u64), (206, PIECE));
        assert_eq!(first.range.as_deref(), Some("bytes 0-2097151/5000000"));
        let end = serve(clip, Some("bytes=4999998-9999999"));
        assert_eq!((end.range.as_deref(), end.body.len()), (Some("bytes 4999998-4999999/5000000"), 2));
        assert_eq!(serve(clip, Some("bytes=-10")).range.as_deref(), Some("bytes 4999990-4999999/5000000"));
        for bad in ["bytes=5000000-", "bytes=9-3", "bytes=a-b", "bytes=0-1,5-6", "lines=1-2"] {
            assert_eq!(serve(clip, Some(bad)).status, 416, "{bad}");
        }
        fs::remove_file(dir.join("a.png")).unwrap();
        assert_eq!(serve(id("a.png"), None).status, 404);
    }
}
