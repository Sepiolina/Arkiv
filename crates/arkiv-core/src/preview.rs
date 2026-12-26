//! What a file looks like: small pictures for lists, and a large look at one file.
//!
//! Pictures Arkiv can read are drawn by Arkiv. For the rest (videos, PDFs, phone
//! photos, Office files) it asks the system, which already knows how: Explorer's
//! thumbnails on Windows, Quick Look on a Mac, the usual tools on Linux. Nothing
//! here is ever an error to the user: no preview means the app shows an icon.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine;
use image::{DynamicImage, GenericImageView, ImageFormat};
use serde::Serialize;

use crate::thumbs::{self, is_supported_image};

/// Small pictures: sharp on high-density screens at the sizes lists use.
const THUMB: u32 = 320;
/// The large look.
const LARGE: u32 = 1600;
const MAX_DECODE_BYTES: u64 = 200 * 1024 * 1024;
/// Files up to this size are shown as they are, animation included.
const MAX_AS_IS: u64 = 6 * 1024 * 1024;
const MAX_AS_IS_PIXELS: u64 = 40_000_000;
const MAX_SVG: u64 = 1024 * 1024;
const TEXT_BYTES: u64 = 24 * 1024;
/// A thumbnail tool that takes longer is given up on.
const SYSTEM_WAIT: Duration = Duration::from_secs(8);

/// A large look at one file. Everything is optional; empty means "nothing to show".
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    /// `data:` URL
    pub image: Option<String>,
    /// Size of the original picture, the way up it is shown.
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// The beginning of a text file.
    pub text: Option<String>,
    /// There is more text than shown.
    pub text_cut: bool,
}

fn ext_of(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

/// Files the system can often draw. Asking for one it can't costs little.
fn system_may_draw(ext: &str) -> bool {
    match ext {
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "m4v" | "wmv" | "mpg" | "mpeg" | "flv" | "3gp" | "mts" | "m2ts"
        | "pdf" | "heic" | "heif" | "avif" => true,
        "psd" | "ai" | "cr2" | "cr3" | "nef" | "arw" | "dng" | "orf" | "rw2" | "raf" | "docx" | "pptx" | "xlsx"
        | "epub" => cfg!(any(windows, target_os = "macos")),
        // Album covers
        "mp3" | "flac" | "m4a" | "wma" => cfg!(windows),
        _ => false,
    }
}

/// Whether it is worth asking for a small picture of a file with this name.
pub fn may_have_thumb(name: &str) -> bool {
    let p = Path::new(name);
    let ext = ext_of(p);
    is_supported_image(p) || ext == "svg" || system_may_draw(&ext)
}

fn is_text(ext: &str) -> bool {
    matches!(
        ext,
        "txt" | "md" | "markdown" | "log" | "csv" | "tsv" | "json" | "xml" | "yaml" | "yml" | "toml" | "ini" | "cfg"
            | "conf" | "srt" | "vtt" | "html" | "htm" | "css" | "js" | "jsx" | "ts" | "tsx" | "py" | "rs" | "go" | "java"
            | "kt" | "c" | "h" | "cpp" | "hpp" | "cs" | "rb" | "php" | "swift" | "sh" | "bat" | "ps1" | "sql" | "lua"
            | "r" | "tex" | "nfo" | "url" | "ics" | "vcf"
    )
}

/// The file's content is in the cloud (OneDrive and the like). Reading it would
/// download it, which nobody asked for by looking at a list.
pub(crate) fn only_in_cloud(_meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const OFFLINE: u32 = 0x1000;
        const RECALL_ON_OPEN: u32 = 0x4_0000;
        const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
        _meta.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
    }
    #[cfg(not(windows))]
    false
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn svg_url(path: &Path, meta: &fs::Metadata) -> Option<String> {
    if meta.len() > MAX_SVG || only_in_cloud(meta) {
        return None;
    }
    Some(data_url("image/svg+xml", &fs::read(path).ok()?))
}

fn mtime_ns(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0)
}

fn cache_file(cache: &Path, path: &Path, size: u64, mtime_ns: i64) -> PathBuf {
    let name = path.to_string_lossy().replace('\\', "/");
    let key = blake3::hash(format!("{name}|{size}|{mtime_ns}").as_bytes()).to_hex().to_string();
    thumbs::cache_path(cache, &key[..32], THUMB)
}

pub fn cache_dir() -> PathBuf {
    crate::config::determine_data_dir().join("thumbs")
}

/// Where Arkiv keeps the small picture of this file, if it made one.
pub(crate) fn kept_picture(path: &Path, size: u64, mtime_ns: i64) -> Option<PathBuf> {
    Some(cache_file(&cache_dir(), path, size, mtime_ns)).filter(|p| p.is_file())
}

/// Same, for a file that is still there.
pub(crate) fn kept_picture_of(path: &Path, meta: &fs::Metadata) -> Option<PathBuf> {
    kept_picture(path, meta.len(), mtime_ns(meta))
}

fn read_kept(target: &Path) -> Option<String> {
    let bytes = fs::read(target).ok().filter(|b| !b.is_empty())?;
    Some(data_url("image/jpeg", &bytes))
}

/// A small picture of the file as a `data:` URL, kept in `cache` for next time.
/// `known` (size and time from the catalog) finds a kept one while the drive is
/// away.
pub fn thumb_url(path: &Path, cache: Option<&Path>, known: Option<(u64, i64)>) -> Option<String> {
    let Ok(meta) = fs::metadata(path) else {
        let (size, mtime) = known?;
        return read_kept(&cache_file(cache?, path, size, mtime));
    };
    let ext = ext_of(path);
    if !meta.is_file() || !may_have_thumb(&path.to_string_lossy()) {
        return None;
    }
    if ext == "svg" {
        return svg_url(path, &meta);
    }
    let target = cache.map(|c| cache_file(c, path, meta.len(), mtime_ns(&meta)));
    if let Some(url) = target.as_deref().and_then(read_kept) {
        return Some(url);
    }
    let own = is_supported_image(path) && meta.len() <= MAX_DECODE_BYTES && !only_in_cloud(&meta);
    let small = if own { thumbs::shrink(path, THUMB).ok() } else { None };
    let small = small.or_else(|| system_picture(path, THUMB))?;
    let bytes = thumbs::jpeg(&small).ok()?;
    if let Some(target) = target {
        // Not being able to keep it is no reason not to show it.
        let _ = fs::create_dir_all(cache?).and_then(|_| thumbs::keep(&bytes, &target));
    }
    Some(data_url("image/jpeg", &bytes))
}

/// A large look at the file.
pub fn preview(path: &Path) -> FilePreview {
    let mut out = FilePreview::default();
    let Ok(meta) = fs::metadata(path) else { return out };
    if !meta.is_file() {
        return out;
    }
    let ext = ext_of(path);
    let here = !only_in_cloud(&meta);
    if ext == "svg" {
        out.image = svg_url(path, &meta);
        return out;
    }
    if is_text(&ext) {
        if here {
            if let Some((text, cut)) = read_text(path) {
                out.text = Some(text);
                out.text_cut = cut || meta.len() > TEXT_BYTES;
            }
        }
        return out;
    }
    if is_supported_image(path) && here && meta.len() <= MAX_DECODE_BYTES {
        if let Some((w, h, format)) = thumbs::picture_size(path) {
            out.width = Some(w);
            out.height = Some(h);
            let mime = match format {
                ImageFormat::Png => Some("image/png"),
                ImageFormat::Jpeg => Some("image/jpeg"),
                ImageFormat::Gif => Some("image/gif"),
                ImageFormat::WebP => Some("image/webp"),
                ImageFormat::Bmp => Some("image/bmp"),
                _ => None,
            };
            if let Some(mime) = mime {
                if meta.len() <= MAX_AS_IS && u64::from(w) * u64::from(h) <= MAX_AS_IS_PIXELS {
                    if let Ok(bytes) = fs::read(path) {
                        out.image = Some(data_url(mime, &bytes));
                        return out;
                    }
                }
            }
        }
        if let Ok(img) = thumbs::shrink(path, LARGE) {
            out.image = encode_large(&img);
        }
    }
    if out.image.is_none() && (system_may_draw(&ext) || is_supported_image(path)) {
        out.image = system_picture(path, 1024).and_then(|img| encode_large(&img));
    }
    out
}

fn encode_large(img: &DynamicImage) -> Option<String> {
    Some(data_url("image/jpeg", &thumbs::jpeg(img).ok()?))
}

/// The start of a text file, or None when it isn't text after all.
fn read_text(path: &Path) -> Option<(String, bool)> {
    let mut buf = Vec::new();
    fs::File::open(path).ok()?.take(TEXT_BYTES).read_to_end(&mut buf).ok()?;
    let full = buf.len() as u64 == TEXT_BYTES;
    let utf16 = |bytes: &[u8], le: bool| {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) })
            .collect();
        String::from_utf16_lossy(&units)
    };
    let mut text = match buf.as_slice() {
        [0xFF, 0xFE, rest @ ..] => utf16(rest, true),
        [0xFE, 0xFF, rest @ ..] => utf16(rest, false),
        _ if buf.contains(&0) => return None,
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        all => String::from_utf8_lossy(all).into_owned(),
    };
    if full {
        // The last character may have been cut in half.
        while text.ends_with('\u{FFFD}') {
            text.pop();
        }
    }
    (!text.trim().is_empty()).then_some((text, full))
}

/// The system's own picture of a file, at most `size` pixels each way.
fn system_picture(path: &Path, size: u32) -> Option<DynamicImage> {
    if !system_may_draw(&ext_of(path)) && !is_supported_image(path) {
        return None;
    }
    let img = system::picture(path, size)?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    Some(if w > size || h > size { img.thumbnail(size, size) } else { img })
}

/// The icon of a program, as large as the system has it. Clear parts stay clear.
pub(crate) fn program_icon(path: &Path) -> Option<DynamicImage> {
    let img = system::icon(path, 256)?;
    // Old programs have a small icon in the corner of a large empty square.
    let rgba = img.to_rgba8();
    let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
    for (x, y, p) in rgba.enumerate_pixels() {
        if p[3] > 8 {
            (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
        }
    }
    (x0 <= x1).then(|| img.crop_imm(x0, y0, x1 - x0 + 1, y1 - y0 + 1))
}

/// The shell takes neither "/" nor the "\\\\?\\" form.
#[cfg(windows)]
pub(crate) fn plain_windows_path(path: &Path) -> String {
    let plain = path.to_string_lossy().replace('/', "\\");
    match plain.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => plain.strip_prefix(r"\\?\").unwrap_or(&plain).to_string(),
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS, HBITMAP,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY,
        SIIGBF_THUMBNAILONLY,
    };

    /// Same picture Explorer shows. On its own thread: the shell wants one, and a
    /// thumbnail add-on that hangs must not hold up Arkiv.
    pub fn picture(path: &Path, size: u32) -> Option<DynamicImage> {
        // "Thumbnail only": without one we show our own icon, not Explorer's.
        ask(path, size, SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK, false)
    }

    pub fn icon(path: &Path, size: u32) -> Option<DynamicImage> {
        ask(path, size, SIIGBF_ICONONLY, true)
    }

    fn ask(path: &Path, size: u32, what: SIIGBF, see_through: bool) -> Option<DynamicImage> {
        let path = path.to_path_buf();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("thumbnail".into())
            .spawn(move || {
                // SAFETY: COM is started and stopped on this thread only.
                let img = unsafe {
                    let started = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok();
                    let img = from_shell(&path, size, what, see_through);
                    if started {
                        CoUninitialize();
                    }
                    img
                };
                let _ = tx.send(img);
            })
            .ok()?;
        rx.recv_timeout(SYSTEM_WAIT).ok().flatten()
    }

    unsafe fn from_shell(path: &Path, size: u32, what: SIIGBF, see_through: bool) -> Option<DynamicImage> {
        let plain = plain_windows_path(path);
        let wide: Vec<u16> = std::ffi::OsStr::new(&plain).encode_wide().chain(Some(0)).collect();
        let factory: IShellItemImageFactory = SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).ok()?;
        let side = size as i32;
        let bitmap = factory.GetImage(SIZE { cx: side, cy: side }, what).ok()?;
        let img = read_bitmap(bitmap, see_through);
        let _ = DeleteObject(bitmap.into());
        img
    }

    unsafe fn read_bitmap(bitmap: HBITMAP, see_through: bool) -> Option<DynamicImage> {
        let mut info = BITMAP::default();
        let got = GetObjectW(bitmap.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut info as *mut _ as *mut _));
        let (w, h) = (info.bmWidth, info.bmHeight.abs());
        if got == 0 || w <= 0 || h <= 0 || w > 8192 || h > 8192 {
            return None;
        }
        let mut header = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // top row first
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut px = vec![0u8; w as usize * h as usize * 4];
        let dc = GetDC(None);
        let lines = GetDIBits(dc, bitmap, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut header, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        if lines == 0 {
            return None;
        }
        // Colors come multiplied by their opacity; all-zero opacity means "not used".
        let opaque = info.bmBitsPixel != 32 || px.chunks_exact(4).all(|p| p[3] == 0);
        if see_through {
            for p in px.chunks_exact_mut(4) {
                let a = if opaque { 255 } else { p[3] };
                let full = |c: u8| if a == 0 { 0 } else { (u32::from(c) * 255 / u32::from(a)).min(255) as u8 };
                (p[0], p[1], p[2], p[3]) = (full(p[2]), full(p[1]), full(p[0]), a);
            }
            return image::RgbaImage::from_raw(w as u32, h as u32, px).map(DynamicImage::ImageRgba8);
        }
        let mut rgb = Vec::with_capacity(px.len() / 4 * 3);
        for p in px.chunks_exact(4) {
            let white = if opaque { 0 } else { 255 - p[3] };
            rgb.extend([p[2].saturating_add(white), p[1].saturating_add(white), p[0].saturating_add(white)]);
        }
        image::RgbImage::from_raw(w as u32, h as u32, rgb).map(DynamicImage::ImageRgb8)
    }
}

#[cfg(not(windows))]
mod system {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::Instant;

    pub fn picture(path: &Path, size: u32) -> Option<DynamicImage> {
        let dir = ScratchDir::new()?;
        for mut cmd in tools(path, size, &dir.0) {
            if run(&mut cmd) {
                let made = fs::read_dir(&dir.0).ok()?.flatten().map(|e| e.path()).find_map(|p| thumbs::open_upright(&p).ok());
                if made.is_some() {
                    return made;
                }
            }
        }
        None
    }

    pub fn icon(_path: &Path, _size: u32) -> Option<DynamicImage> {
        #[cfg(target_os = "macos")]
        return picture(_path, _size);
        #[cfg(not(target_os = "macos"))]
        None
    }

    #[cfg(target_os = "macos")]
    fn tools(path: &Path, size: u32, dir: &Path) -> Vec<Command> {
        let mut c = Command::new("/usr/bin/qlmanage");
        c.args(["-t", "-s", &size.to_string(), "-o"]).arg(dir).arg(path);
        vec![c]
    }

    #[cfg(not(target_os = "macos"))]
    fn tools(path: &Path, size: u32, dir: &Path) -> Vec<Command> {
        let s = size.to_string();
        let ext = ext_of(path);
        if ext == "pdf" {
            let mut c = Command::new("pdftoppm");
            c.args(["-png", "-singlefile", "-f", "1", "-l", "1", "-scale-to", &s]).arg(path).arg(dir.join("page"));
            return vec![c];
        }
        if matches!(ext.as_str(), "heic" | "heif" | "avif") {
            let mut c = Command::new("heif-thumbnailer");
            c.args(["-s", &s]).arg(path).arg(dir.join("t.png"));
            return vec![c];
        }
        if is_supported_image(path) {
            return vec![];
        }
        let mut a = Command::new("ffmpegthumbnailer");
        a.arg("-i").arg(path).arg("-o").arg(dir.join("t.png")).args(["-s", &s]);
        let mut b = Command::new("ffmpeg");
        b.args(["-v", "error", "-ss", "1", "-i"])
            .arg(path)
            .args(["-frames:v", "1", "-vf", &format!("scale='min({s},iw)':-2")])
            .arg(dir.join("f.png"));
        vec![a, b]
    }

    fn run(cmd: &mut Command) -> bool {
        let Ok(mut child) = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else {
            return false;
        };
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) if started.elapsed() < SYSTEM_WAIT => std::thread::sleep(Duration::from_millis(15)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
            }
        }
    }

    /// A folder of our own in the system's temp folder, gone again afterwards.
    struct ScratchDir(PathBuf);
    impl ScratchDir {
        fn new() -> Option<Self> {
            let dir = std::env::temp_dir().join(format!("arkiv-look-{:016x}", rand::random::<u64>()));
            let mut b = fs::DirBuilder::new();
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
            b.create(&dir).ok()?;
            Some(Self(dir))
        }
    }
    impl Drop for ScratchDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use image::{Rgb, RgbImage, Rgba, RgbaImage};
    use tempfile::tempdir;

    fn decode(url: &str) -> DynamicImage {
        let b64 = url.split_once("base64,").unwrap().1;
        image::load_from_memory(&base64::engine::general_purpose::STANDARD.decode(b64).unwrap()).unwrap()
    }

    /// A JPEG that says "turn me": left half red, right half blue, stored sideways.
    fn turned_jpeg(path: &Path, orientation: u8) {
        let img = RgbImage::from_fn(80, 40, |x, _| if x < 40 { Rgb([255, 0, 0]) } else { Rgb([0, 0, 255]) });
        let mut jpg = Vec::new();
        DynamicImage::ImageRgb8(img).write_to(&mut Cursor::new(&mut jpg), ImageFormat::Jpeg).unwrap();
        let mut exif = b"Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
        exif.extend([orientation, 0, 0, 0, 0, 0, 0, 0]);
        let mut out = jpg[..2].to_vec();
        out.extend([0xFF, 0xE1]);
        out.extend(((exif.len() + 2) as u16).to_be_bytes());
        out.extend(exif);
        out.extend(&jpg[2..]);
        fs::write(path, out).unwrap();
    }

    #[test]
    fn phone_photos_stand_the_right_way_up() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("phone.jpg");
        turned_jpeg(&p, 6); // turn a quarter to the right
        let t = decode(&thumb_url(&p, Some(&dir.path().join("c")), None).unwrap()).to_rgb8();
        assert_eq!(t.dimensions(), (40, 80));
        assert!(t.get_pixel(20, 10)[0] > 200, "red is on top");
        assert!(t.get_pixel(20, 70)[2] > 200, "blue is below");
        let look = preview(&p);
        assert_eq!((look.width, look.height), (Some(40), Some(80)));
    }

    #[test]
    fn thumbs_are_kept_and_follow_changes() {
        let dir = tempdir().unwrap();
        let (p, cache) = (dir.path().join("a.png"), dir.path().join("c"));
        RgbImage::from_pixel(900, 300, Rgb([10, 200, 10])).save(&p).unwrap();
        let first = thumb_url(&p, Some(&cache), None).unwrap();
        assert_eq!(decode(&first).dimensions(), (320, 107));
        assert_eq!(fs::read_dir(&cache).unwrap().count(), 1, "no half-written leftovers");
        assert_eq!(thumb_url(&p, Some(&cache), None).unwrap(), first);
        RgbImage::from_pixel(300, 900, Rgb([200, 10, 10])).save(&p).unwrap();
        assert_eq!(decode(&thumb_url(&p, Some(&cache), None).unwrap()).dimensions(), (107, 320));
    }

    #[test]
    fn pictures_are_remembered_while_the_drive_is_away() {
        let dir = tempdir().unwrap();
        let (p, cache) = (dir.path().join("a.png"), dir.path().join("c"));
        RgbImage::from_pixel(90, 30, Rgb([10, 200, 10])).save(&p).unwrap();
        let meta = fs::metadata(&p).unwrap();
        let known = Some((meta.len(), mtime_ns(&meta)));
        let seen = thumb_url(&p, Some(&cache), known);
        assert!(seen.is_some());
        fs::remove_file(&p).unwrap();
        assert_eq!(thumb_url(&p, Some(&cache), known), seen);
        assert_eq!(thumb_url(&p, Some(&cache), Some((meta.len() + 1, 0))), None, "a different file");
        assert_eq!(thumb_url(&p, None, known), None);
    }

    #[test]
    fn nothing_is_written_without_a_cache() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("a.png");
        RgbImage::from_pixel(90, 30, Rgb([10, 200, 10])).save(&p).unwrap();
        assert!(thumb_url(&p, None, None).is_some());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn small_pictures_are_not_blown_up_and_clear_parts_are_white() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("logo.png");
        RgbaImage::from_pixel(20, 10, Rgba([0, 0, 0, 0])).save(&p).unwrap();
        let t = decode(&thumb_url(&p, Some(&dir.path().join("c")), None).unwrap()).to_rgb8();
        assert_eq!(t.dimensions(), (20, 10));
        assert!(t.get_pixel(5, 5)[0] > 250);
    }

    #[test]
    fn large_look_keeps_small_files_as_they_are_and_shrinks_big_ones() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("a.png");
        RgbImage::from_pixel(500, 400, Rgb([1, 2, 3])).save(&p).unwrap();
        let look = preview(&p);
        assert!(look.image.unwrap().starts_with("data:image/png"));
        assert_eq!((look.width, look.height), (Some(500), Some(400)));

        let big = dir.path().join("big.bmp");
        RgbImage::from_pixel(2400, 1200, Rgb([9, 9, 9])).save(&big).unwrap(); // 8.6 MB
        let look = preview(&big);
        assert_eq!(decode(&look.image.unwrap()).dimensions(), (1600, 800));
        assert_eq!((look.width, look.height), (Some(2400), Some(1200)));
    }

    #[test]
    fn text_shows_its_beginning() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("notes.txt");
        fs::write(&p, "Hello\nthere").unwrap();
        assert_eq!(preview(&p), FilePreview { text: Some("Hello\nthere".into()), ..Default::default() });

        fs::write(&p, "é".repeat(TEXT_BYTES as usize)).unwrap();
        let look = preview(&p);
        assert!(look.text_cut);
        assert!(!look.text.unwrap().contains('\u{FFFD}'));

        let mut utf16 = vec![0xFF, 0xFE];
        utf16.extend("Hæ".encode_utf16().flat_map(u16::to_le_bytes));
        fs::write(&p, utf16).unwrap();
        assert_eq!(preview(&p).text.as_deref(), Some("Hæ"));

        fs::write(&p, b"not\0text").unwrap();
        assert_eq!(preview(&p), FilePreview::default());
    }

    #[test]
    fn broken_missing_and_unknown_files_have_no_preview() {
        let dir = tempdir().unwrap();
        let cache = dir.path().join("c");
        for name in ["broken.jpg", "broken.mp4", "broken.pdf", "game.exe"] {
            let p = dir.path().join(name);
            fs::write(&p, b"this is not what it says").unwrap();
            assert_eq!(thumb_url(&p, Some(&cache), None), None, "{name}");
            assert_eq!(preview(&p).image, None, "{name}");
        }
        assert_eq!(thumb_url(&dir.path().join("gone.jpg"), Some(&cache), Some((5, 5))), None);
        assert_eq!(preview(&dir.path().join("gone.jpg")), FilePreview::default());
        assert!(may_have_thumb("Trip.MP4") && may_have_thumb("a.pdf") && may_have_thumb("x.jpg"));
        assert!(!may_have_thumb("game.exe") && !may_have_thumb("noext"));
    }

    /// Every Windows has these two.
    #[cfg(windows)]
    #[test]
    fn windows_gives_program_icons_with_clear_corners() {
        let dir = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap());
        for p in [dir.join("explorer.exe"), dir.join("System32").join("cmd.exe")] {
            let img = program_icon(&p).expect("an icon").to_rgba8();
            assert!(img.width() >= 16 && img.height() >= 16, "{:?}", img.dimensions());
            assert!(img.pixels().any(|p| p[3] == 255), "something to see");
        }
    }

    /// Proves the way to Explorer's thumbnails works, with a file we can make ourselves.
    #[cfg(windows)]
    #[test]
    fn windows_draws_pictures_for_us() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("blue sky.png");
        RgbImage::from_pixel(600, 300, Rgb([0, 0, 255])).save(&p).unwrap();
        let img = system_picture(&p, 200).expect("Explorer has a thumbnail").to_rgb8();
        assert!(img.width() <= 200 && img.width() >= 100, "{:?}", img.dimensions());
        assert_eq!(img.width(), img.height() * 2);
        let px = img.get_pixel(img.width() / 2, img.height() / 2);
        assert!(px[2] > 230 && px[0] < 30, "{px:?}");
    }
}
