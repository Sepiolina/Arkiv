//! The Games page: a list of games and programs, each started with one click.
//!
//! The list and its pictures live in the catalog, so they go where Arkiv goes,
//! are encrypted when it is, and are there while the drive is not. An entry
//! remembers its drive, so it keeps working when a USB drive gets another
//! letter. Taking a game off the list never touches the game.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::find::fold;
use crate::store::{with_store, with_store_mut, Store};

const LIST: &str = "games";
/// Pictures: sharp at the size the page shows them.
const PICTURE: u32 = 640;
const MAX_PICTURE_FILE: u64 = 60 * 1024 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Saved {
    id: i64,
    name: String,
    /// Where it was last seen.
    path: String,
    /// The same place on its drive, for when the drive gets another letter.
    volume_id: Option<i64>,
    rel_path: Option<String>,
    /// Its row in the catalog, for when Arkiv itself moves the file.
    file_id: Option<i64>,
    args: String,
    favorite: bool,
    added: i64,
    last_played: Option<i64>,
    times_played: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GameState {
    Ready,
    /// Its drive isn't plugged in.
    Away,
    /// The drive is there, the file isn't.
    Missing,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub id: i64,
    pub name: String,
    pub path: String,
    pub args: String,
    pub favorite: bool,
    /// Epoch milliseconds.
    pub added: i64,
    pub last_played: Option<i64>,
    pub times_played: u32,
    pub state: GameState,
    /// Name of its drive, if Arkiv knows it.
    pub drive: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NewGame {
    pub path: String,
    /// Made from the path when left out.
    pub name: Option<String>,
}

/// What to change; everything left out stays as it is.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GameChange {
    pub name: Option<String>,
    pub path: Option<String>,
    pub args: Option<String>,
    pub favorite: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePicture {
    /// `data:` URL
    pub url: String,
    /// A picture that fills the card, not the program's icon.
    pub cover: bool,
}

/// A program found on the drives that is not on the list yet.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub path: String,
    pub name: String,
    /// Looks like a game rather than some other program.
    pub game: bool,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// ==================== The list ====================

fn get_meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0)).optional().ok().flatten()
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES (?1, ?2)", [key, value])
        .map(|_| ())
        .map_err(|e| format!("Couldn't save this: {e}"))
}

fn drop_meta(conn: &Connection, key: &str) {
    let _ = conn.execute("DELETE FROM meta WHERE key = ?1", [key]);
}

fn picture_key(id: i64) -> String {
    format!("game_picture_{id}")
}

fn read_list(s: &Store) -> Result<Vec<Saved>, String> {
    match get_meta(s.files.conn(), LIST) {
        None => Ok(Vec::new()),
        // Never start over with an empty list because one couldn't be read.
        Some(json) => serde_json::from_str(&json).map_err(|e| format!("The list of games can't be read: {e}")),
    }
}

fn write_list(s: &Store, list: &[Saved]) -> Result<(), String> {
    set_meta(s.files.conn(), LIST, &serde_json::to_string(list).map_err(|e| e.to_string())?)
}

/// Remember where `path` is: drive, place on it, and catalog row.
fn point_at(s: &Store, g: &mut Saved, path: &str) {
    g.path = path.to_string();
    let abs = Path::new(path);
    let vol = s.volume_for_path(abs);
    g.volume_id = vol.map(|d| d.id);
    g.rel_path = vol.map(|d| s.volume_relative(d, abs));
    g.file_id = s.files.ids_where("files.abs_path = ?1 LIMIT 1", &[&path]).first().copied();
}

/// Where the program is now. The first place that exists wins; if none does,
/// the most likely one is returned.
fn locate(s: &Store, g: &Saved) -> (PathBuf, GameState) {
    let drive = g.volume_id.and_then(|id| s.drive(id));
    let on_drive = drive.and_then(|d| Some(Path::new(d.mount_path.as_deref()?).join(g.rel_path.as_deref()?)));
    let saved = PathBuf::from(&g.path);
    let in_catalog = g.file_id.and_then(|id| s.files.get(id)).map(|f| PathBuf::from(f.abs_path));
    let beside_arkiv = same_place_on_arkivs_drive(&g.path);
    let likely = on_drive.clone().unwrap_or_else(|| saved.clone());
    for p in [on_drive, Some(saved), in_catalog, beside_arkiv].into_iter().flatten() {
        if p.exists() {
            return (p, GameState::Ready);
        }
    }
    let there = match drive.and_then(|d| d.mount_path.as_deref()) {
        Some(mount) => Path::new(mount).is_dir(),
        None => likely.ancestors().last().is_none_or(|root| root.exists()),
    };
    (likely, if there { GameState::Missing } else { GameState::Away })
}

/// Games on the same USB drive as a portable Arkiv: the drive's letter may be
/// another one today, but it is the letter Arkiv runs from.
fn same_place_on_arkivs_drive(path: &str) -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let home = crate::config::get_app_home_dir().to_string_lossy().to_string();
    let home = home.strip_prefix(r"\\?\").unwrap_or(&home);
    let (letter, rest) = (home.get(..2)?, path.get(2..)?);
    (letter.ends_with(':') && path.get(1..2) == Some(":")).then(|| PathBuf::from(format!("{letter}{rest}")))
}

fn as_game(s: &Store, g: &Saved) -> Game {
    let (path, state) = locate(s, g);
    Game {
        id: g.id,
        name: g.name.clone(),
        path: path.to_string_lossy().to_string(),
        args: g.args.clone(),
        favorite: g.favorite,
        added: g.added,
        last_played: g.last_played,
        times_played: g.times_played,
        state,
        drive: g.volume_id.and_then(|id| s.drive(id)).and_then(|d| d.label.clone().or_else(|| d.mount_path.clone())),
    }
}

pub fn list_games() -> Result<Vec<Game>, String> {
    with_store(|s| Ok(read_list(s)?.iter().map(|g| as_game(s, g)).collect()))
}

/// Put programs on the list. One that is on it already is left alone, and
/// returned as it is.
pub fn add_games(new: &[NewGame]) -> Result<Vec<Game>, String> {
    for n in new {
        check_program(Path::new(&n.path))?;
    }
    with_store_mut(|s| {
        let mut list = read_list(s)?;
        let mut out = Vec::new();
        for NewGame { path, name } in new {
            let key = crate::walk::path_key(Path::new(path));
            if let Some(g) = list.iter().find(|g| crate::walk::path_key(&locate(s, g).0) == key) {
                out.push(as_game(s, g));
                continue;
            }
            let added = now_ms();
            let mut g = Saved {
                // Never used twice, not even after one was taken off the list.
                id: list.iter().map(|g| g.id + 1).max().unwrap_or(0).max(added),
                name: name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| name_for(Path::new(path))),
                added,
                ..Default::default()
            };
            point_at(s, &mut g, path);
            out.push(as_game(s, &g));
            list.push(g);
        }
        write_list(s, &list)?;
        Ok(out)
    })
}

fn change<R>(id: i64, f: impl FnOnce(&Store, &mut Saved) -> Result<R, String>) -> Result<R, String> {
    with_store_mut(|s| {
        let mut list = read_list(s)?;
        let g = list.iter_mut().find(|g| g.id == id).ok_or("That game is not on the list any more.")?;
        let out = f(s, g)?;
        write_list(s, &list)?;
        Ok(out)
    })
}

pub fn update_game(id: i64, new: &GameChange) -> Result<Game, String> {
    if let Some(p) = &new.path {
        check_program(Path::new(p))?;
    }
    change(id, |s, g| {
        if let Some(name) = new.name.as_deref().map(str::trim) {
            if name.is_empty() {
                return Err("Give it a name.".into());
            }
            g.name = name.chars().take(200).collect();
        }
        if let Some(p) = &new.path {
            point_at(s, g, p);
        }
        if let Some(a) = &new.args {
            g.args = a.trim().to_string();
        }
        if let Some(f) = new.favorite {
            g.favorite = f;
        }
        Ok(as_game(s, g))
    })
}

/// Take a game off the list. The game itself stays where it is.
pub fn remove_game(id: i64) -> Result<(), String> {
    with_store_mut(|s| {
        let mut list = read_list(s)?;
        list.retain(|g| g.id != id);
        write_list(s, &list)?;
        drop_meta(s.files.conn(), &picture_key(id));
        Ok(())
    })
}

/// Where the program is, or why it can't be reached.
fn find_program(id: i64) -> Result<(Saved, PathBuf), String> {
    let (g, path, state, drive) = with_store(|s| {
        let g = read_list(s)?.into_iter().find(|g| g.id == id).ok_or("That game is not on the list any more.")?;
        let (path, state) = locate(s, &g);
        let drive = as_game(s, &g).drive;
        Ok::<_, String>((g, path, state, drive))
    })?;
    match state {
        GameState::Ready => Ok((g, path)),
        GameState::Away => Err(match drive {
            Some(d) => format!("{} is on the drive “{}”, which isn't plugged in.", g.name, d),
            None => format!("{} is on a drive that isn't plugged in.", g.name),
        }),
        GameState::Missing => Err(format!("{} isn't where it was: {}", g.name, path.display())),
    }
}

/// Start it, as a double click would.
pub fn play_game(id: i64) -> Result<Game, String> {
    let (g, path) = find_program(id)?;
    start::start(&path, &g.args)?;
    change(id, |s, g| {
        g.last_played = Some(now_ms());
        g.times_played = g.times_played.saturating_add(1);
        // It may have been found in a new place.
        if Path::new(&g.path) != path {
            let p = path.to_string_lossy().to_string();
            point_at(s, g, &p);
        }
        Ok(as_game(s, g))
    })
}

pub fn game_path(id: i64) -> Result<PathBuf, String> {
    find_program(id).map(|(_, p)| p)
}

// ==================== Pictures ====================

/// The picture the user chose, else one lying next to the game, else the
/// program's own icon.
pub fn game_picture(id: i64) -> Option<GamePicture> {
    if let Some(b64) = with_store(|s| get_meta(s.files.conn(), &picture_key(id))) {
        return Some(GamePicture { url: format!("data:image/jpeg;base64,{b64}"), cover: true });
    }
    let (_, path) = find_program(id).ok()?;
    if let Some(p) = picture_beside(&path) {
        let img = crate::thumbs::shrink(&p, PICTURE).ok()?;
        return Some(GamePicture { url: data_url("jpeg", &crate::thumbs::jpeg(&img).ok()?), cover: true });
    }
    let icon = crate::preview::program_icon(&path)?;
    let mut png = Vec::new();
    icon.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
    Some(GamePicture { url: data_url("png", &png), cover: false })
}

fn data_url(kind: &str, bytes: &[u8]) -> String {
    format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Use this picture, or go back to the usual one with None. A small copy is
/// kept, so the original may be moved or deleted.
pub fn set_game_picture(id: i64, picture: Option<&Path>) -> Result<(), String> {
    let b64 = match picture {
        None => None,
        Some(p) => {
            let not_a_picture = || format!("Arkiv can't use {} as a picture. Try a JPG or PNG.", p.display());
            if fs::metadata(p).map_err(|e| e.to_string())?.len() > MAX_PICTURE_FILE {
                return Err("That picture is too big.".into());
            }
            let img = crate::thumbs::shrink(p, PICTURE).map_err(|_| not_a_picture())?;
            let jpg = crate::thumbs::jpeg(&img).map_err(|_| not_a_picture())?;
            Some(base64::engine::general_purpose::STANDARD.encode(jpg))
        }
    };
    change(id, |s, _| match &b64 {
        Some(b) => set_meta(s.files.conn(), &picture_key(id), b),
        None => {
            drop_meta(s.files.conn(), &picture_key(id));
            Ok(())
        }
    })
}

/// Many games come with one.
fn picture_beside(program: &Path) -> Option<PathBuf> {
    let dir = program.parent()?;
    // In a folder full of other things a "cover.jpg" belongs to something else.
    if is_holder(&fold(&dir.file_name()?.to_string_lossy())) {
        return None;
    }
    ["cover", "folder", "poster", "boxart", "box"]
        .iter()
        .flat_map(|n| ["jpg", "png", "jpeg", "webp"].map(|e| dir.join(format!("{n}.{e}"))))
        .find(|p| fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() <= MAX_PICTURE_FILE))
}

// ==================== What can be started ====================

fn ext_of(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

fn check_program(path: &Path) -> Result<(), String> {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let meta = fs::metadata(path).map_err(|_| format!("Arkiv can't find {}.", path.display()))?;
    let ext = ext_of(path);
    let fine = if cfg!(windows) {
        meta.is_file() && matches!(ext.as_str(), "exe" | "lnk" | "url" | "bat" | "cmd" | "com")
    } else if cfg!(target_os = "macos") && ext == "app" {
        meta.is_dir()
    } else {
        meta.is_file() && (may_run(&meta) || matches!(ext.as_str(), "exe" | "desktop" | "appimage" | "sh"))
    };
    if fine {
        return Ok(());
    }
    Err(if meta.is_dir() {
        format!("{name} is a folder. Choose the program inside it.")
    } else if cfg!(windows) {
        format!("{name} is not a program. Choose the file that starts the game, usually one ending in .exe.")
    } else {
        format!("{name} is not a program. Choose the file that starts the game.")
    })
}

fn may_run(_meta: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        _meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    false
}

#[cfg(windows)]
mod start {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    /// Through the shell, as Explorer does: shortcuts work, and a program that
    /// needs administrator rights asks for them.
    pub fn start(path: &Path, args: &str) -> Result<(), String> {
        let (path, args) = (path.to_path_buf(), args.to_string());
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let code = std::thread::spawn(move || run(&path, &args)).join().map_err(|_| format!("{name} didn't start."))?;
        match code {
            Ok(()) => Ok(()),
            Err(1223) => Err(format!("{name} wasn't started: the permission question was answered with No.")),
            Err(2 | 3) => Err(format!("{name} didn't start: Windows can't find it, or something it needs.")),
            Err(5) => Err(format!("{name} didn't start: Windows doesn't allow it. Your virus scanner may be blocking it.")),
            Err(193 | 216) => Err(format!("{name} can't run on this version of Windows, or the file is damaged.")),
            Err(225 | 226) => Err(format!("{name} was blocked by your virus scanner.")),
            Err(n) => Err(format!("{name} didn't start: {}", std::io::Error::from_raw_os_error(n))),
        }
    }

    /// Err: a Windows error number.
    fn run(path: &Path, args: &str) -> Result<(), i32> {
        let wide = |s: &str| -> Vec<u16> { std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect() };
        let file = wide(&crate::preview::plain_windows_path(path));
        // A shortcut brings its own folder; a program expects to start in its own.
        let dir = match ext_of(path).as_str() {
            "lnk" | "url" => None,
            _ => path.parent().map(|d| wide(&crate::preview::plain_windows_path(d))),
        };
        let args = (!args.is_empty()).then(|| wide(args));
        let ptr = |v: &Option<Vec<u16>>| v.as_ref().map_or(PCWSTR::null(), |v| PCWSTR(v.as_ptr()));
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            // We say what went wrong ourselves; and this thread ends right after.
            fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
            lpFile: PCWSTR(file.as_ptr()),
            lpParameters: ptr(&args),
            lpDirectory: ptr(&dir),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        // SAFETY: the strings outlive the call; COM is started and stopped on this thread only.
        unsafe {
            let started = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok();
            // The low half of the HRESULT is the Windows error number.
            let res = ShellExecuteExW(&mut info).map_err(|e| e.code().0 & 0xFFFF);
            if started {
                CoUninitialize();
            }
            res
        }
    }
}

#[cfg(not(windows))]
mod start {
    use super::*;
    use std::process::{Command, Stdio};

    pub fn start(path: &Path, args: &str) -> Result<(), String> {
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let args = split_args(args);
        let ext = ext_of(path);
        let mut cmd = if cfg!(target_os = "macos") && ext == "app" {
            let mut c = Command::new("/usr/bin/open");
            c.arg(path);
            if !args.is_empty() {
                c.arg("--args").args(&args);
            }
            c
        } else if ext == "desktop" {
            let mut c = Command::new("gio");
            c.arg("launch").arg(path);
            c
        } else if ext == "exe" {
            let mut c = Command::new("wine");
            c.arg(path).args(&args);
            c
        } else {
            let mut c = Command::new(path);
            c.args(&args);
            c
        };
        if let Some(dir) = path.parent() {
            cmd.current_dir(dir);
        }
        // What an AppImage sets up for Arkiv itself would break other programs.
        if std::env::var_os("APPIMAGE").is_some() {
            for v in [
                "APPDIR", "APPIMAGE", "ARGV0", "OWD", "LD_LIBRARY_PATH", "GDK_PIXBUF_MODULE_FILE", "GTK_PATH",
                "GTK_EXE_PREFIX", "GTK_DATA_PREFIX", "GTK_IM_MODULE_FILE", "GIO_EXTRA_MODULES", "GSETTINGS_SCHEMA_DIR",
                "QT_PLUGIN_PATH", "PYTHONHOME", "PYTHONPATH", "PERLLIB",
            ] {
                cmd.env_remove(v);
            }
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        // Not part of Arkiv: closing one leaves the other running.
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        let mut child = cmd.spawn().map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound if ext == "exe" => {
                format!("{name} is a Windows program. To play it here, install Wine first.")
            }
            std::io::ErrorKind::PermissionDenied => {
                format!("{name} isn't allowed to run. Allow it in the file's properties (“run as a program”).")
            }
            _ => format!("{name} didn't start: {e}"),
        })?;
        // Someone has to notice when it ends, or it stays around as a dead entry.
        std::thread::spawn(move || child.wait());
        Ok(())
    }

    /// Words, with "quotes" around those that have spaces.
    pub(super) fn split_args(s: &str) -> Vec<String> {
        let (mut out, mut cur, mut quote, mut open) = (Vec::new(), String::new(), None, false);
        for c in s.chars() {
            match (quote, c) {
                (Some(q), c) if c == q => quote = None,
                (None, '"' | '\'') => {
                    quote = Some(c);
                    open = true;
                }
                (None, c) if c.is_whitespace() => {
                    if open || !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                    }
                    open = false;
                }
                (_, c) => cur.push(c),
            }
        }
        if open || !cur.is_empty() {
            out.push(cur);
        }
        out
    }
}

// ==================== Names ====================

fn squash(s: &str) -> String {
    fold(s).chars().filter(|c| c.is_alphanumeric()).collect()
}

/// Folders that hold many programs or anything at all; their name says nothing
/// about what is inside. Folded names.
fn is_holder(name: &str) -> bool {
    name.ends_with(':')
        || is_shelf(name)
        || matches!(
            name,
            "tools" | "downloads" | "desktop" | "documents" | "my documents" | "users"
                | "home" | "media" | "mnt" | "volumes" | "opt"
        )
}

/// Folders with one folder per program in them.
fn is_shelf(name: &str) -> bool {
    is_games_folder(name)
        || matches!(
            name,
            "program files" | "program files (x86)" | "programs" | "programme" | "apps" | "applications" | "software"
                | "portable" | "portableapps"
        )
}

fn is_games_folder(name: &str) -> bool {
    matches!(
        name,
        "games" | "game" | "my games" | "pc games" | "steamapps" | "common" | "steamlibrary" | "epic games" | "gog games"
            | "xboxgames" | "riot games" | "ea games" | "origin games" | "rockstar games" | "itch"
    )
}

/// Folders inside a program that say nothing about it either.
fn is_inner(name: &str) -> bool {
    let version = name.trim_start_matches("app-").trim_start_matches('v');
    matches!(
        name,
        "bin" | "bin32" | "bin64" | "binaries" | "win" | "win32" | "win64" | "windows" | "windowsnoeditor" | "wingdk" | "x64"
            | "x86" | "x86_64" | "release" | "retail" | "build" | "dist" | "app" | "client" | "system" | "current" | "content"
            | "exe" | "game" | "launcher"
    ) || (!version.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.'))
}

fn parts(path: &Path) -> Vec<String> {
    path.to_string_lossy().split(['/', '\\']).filter(|p| !p.is_empty() && *p != "?").map(String::from).collect()
}

/// The folder that carries the program's name, if any.
fn own_folder(path: &Path) -> Option<String> {
    let all = parts(path);
    for p in all[..all.len().saturating_sub(1)].iter().rev() {
        let f = fold(p);
        if is_inner(&f) {
            continue;
        }
        return (!is_holder(&f)).then(|| p.clone());
    }
    None
}

/// A name a person would use: "HollowKnight-Win64-Shipping.exe" is "Hollow Knight".
pub fn name_for(path: &Path) -> String {
    let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    // Shortcuts were named for people already.
    if matches!(ext_of(path).as_str(), "lnk" | "url" | "desktop" | "app") {
        let s = stem.trim();
        return s.strip_suffix(" - Shortcut").unwrap_or(s).trim().to_string();
    }
    let tidy = tidy_name(&stem);
    let folder = own_folder(path);
    let says_nothing = tidy.is_empty()
        || matches!(
            squash(&tidy).as_str(),
            "game" | "start" | "startgame" | "play" | "run" | "main" | "app" | "client" | "application" | "launch" | "launcher"
                | "gamelauncher" | "nw" | "program" | "default" | "bootstrap" | "bootstrapper"
        );
    match folder {
        // Usually the better written of the two.
        Some(f) if says_nothing || squash(&f) == squash(&tidy) || initials(&f) == squash(&tidy) => {
            if f.contains(' ') { f } else { Some(tidy_name(&f)).filter(|t| !t.is_empty()).unwrap_or(f) }
        }
        _ if tidy.is_empty() => stem,
        _ => tidy,
    }
}

/// "Baldurs Gate 3" is "bg3".
fn initials(s: &str) -> String {
    let words: Vec<String> = fold(s).split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect();
    if words.len() < 2 {
        return String::new();
    }
    words.iter().map(|w| if w.chars().all(|c| c.is_numeric()) { w.clone() } else { w.chars().take(1).collect() }).collect()
}

fn tidy_name(stem: &str) -> String {
    let spaced = stem.contains(' ');
    let mut s = String::new();
    let mut run = 0; // lowercase letters in a row
    let mut prev = ' ';
    for c in stem.chars() {
        let c = match c {
            '_' | '+' => ' ',
            '-' if !spaced => ' ',
            '.' if !prev.is_numeric() => ' ',
            c => c,
        };
        if !spaced && ((c.is_uppercase() && run >= 2) || (c.is_numeric() && run >= 2)) {
            s.push(' ');
        }
        run = if c.is_lowercase() { run + 1 } else { 0 };
        s.push(c);
        prev = c;
    }
    let mut words: Vec<&str> = s.split_whitespace().collect();
    while let Some(last) = words.last() {
        let l = fold(last);
        let noise = matches!(
            l.as_ref(),
            "shipping" | "win" | "win64" | "win32" | "windows" | "x64" | "x86" | "x86_64" | "64bit" | "32bit" | "64" | "32" | "launcher" | "dx11"
                | "dx12" | "vulkan" | "wingdk"
        );
        // "Win 64" was one word before it was taken apart.
        if !noise || (matches!(l.as_ref(), "64" | "32") && words.len() < 2) {
            break;
        }
        words.pop();
    }
    let all_small = !words.iter().any(|w| w.chars().any(char::is_uppercase));
    let word = |w: &&str| {
        let mut cs = w.chars();
        match cs.next() {
            Some(c) if all_small => c.to_uppercase().collect::<String>() + cs.as_str(),
            _ => w.to_string(),
        }
    };
    words.iter().map(word).collect::<Vec<_>>().join(" ")
}

// ==================== Finding games ====================

/// Files that only come with games.
const GAME_FILES: &[&str] = &[
    "unityplayer.dll", "gameassembly.dll", "steam_api.dll", "steam_api64.dll", "steam_appid.txt", "galaxy.dll", "galaxy64.dll",
    "eossdk-win64-shipping.dll", "eossdk-win32-shipping.dll", "bink2w64.dll", "binkw32.dll", "binkw64.dll", "fmod.dll", "fmodex.dll",
    "fmodex64.dll", "fmodstudio.dll", "physx3_x64.dll", "sdl2.dll", "xinput1_3.dll", "data.win", "game.rgss3a", "resources.pck",
    "nvngx_dlss.dll", "steamworks.net.dll", "d3dx9_43.dll",
];

/// Programs that come along with others and are never what one wants to start.
const HELPERS: &[&str] = &[
    "unins", "uninst", "setup", "install", "redist", "vcred", "dxweb", "crash", "report", "handler", "helper", "updat", "patcher",
    "service", "prereq", "touchup", "cleanup", "anticheat", "battleye", "beservice", "benchmark", "dotnet", "directx", "ffmpeg",
    "python", "subprocess", "cefprocess", "webhelper", "browser_", "diagnos", "activation", "register", "repair", "notification",
    "elevat", "server", "console", "config", "settings", "test", "debug", "7z", "unzip", "zfgame",
];

/// Folders with nothing to start for a person.
fn is_off_limits(name: &str) -> bool {
    (name.starts_with('.') && name.len() > 1)
        || name.starts_with('$')
        || matches!(
            name,
            "windows" | "windows.old" | "system32" | "syswow64" | "winsxs" | "appdata" | "programdata" | "windowsapps" | "common files"
                | "node_modules" | "site-packages" | "__pycache__" | "windows nt" | "windows kits" | "internet explorer"
                | "windows defender" | "windows mail" | "windows media player" | "windows photo viewer" | "dotnet" | "redist"
                | "_redist" | "_commonredist" | "commonredist" | "redistributables" | "__installer" | "_installer" | "directx"
                | "support" | "easyanticheat" | "battleye" | "system volume information" | "msbuild" | "reference assemblies"
                | "microsoft visual studio" | "steamworks shared" | "installer" | "temp" | "tmp"
        )
}

/// One file seen on a drive: a program, or a sign that there is a game.
struct Seen {
    path: String,
    size: u64,
}

/// Of all files seen, the one to start for each program.
fn choose(seen: &[Seen]) -> Vec<Found> {
    struct Group<'a> {
        name: Option<String>,
        game: bool,
        best: Option<(i64, &'a str)>,
    }
    let mut groups: HashMap<String, Group> = HashMap::new();
    for f in seen {
        let all = parts(Path::new(&f.path));
        let folded: Vec<String> = all.iter().map(|p| fold(p).into_owned()).collect();
        let Some((file, dirs)) = folded.split_last() else { continue };
        if dirs.iter().any(|d| is_off_limits(d)) {
            continue;
        }
        // On a shelf ("Games", "Program Files") each folder is one program, however
        // deep it goes. Elsewhere, the nearest folder with a name of its own.
        let shelf = dirs.iter().rposition(|d| is_shelf(d) && d != "game");
        let root = match shelf {
            Some(h) if h + 1 < dirs.len() => h + 1,
            // Right in "Games": a game of its own.
            Some(h) if is_games_folder(&dirs[h]) => dirs.len(),
            Some(_) => continue,
            // Loose in "Downloads" or "Desktop": an installer, most likely.
            None => match dirs.iter().rposition(|d| !is_inner(d)) {
                Some(i) if !is_holder(&dirs[i]) => i,
                _ => continue,
            },
        };
        let key = folded[..=root].join("/");
        let own = root < dirs.len();
        let g = groups.entry(key).or_insert_with(|| Group { name: own.then(|| all[root].clone()), game: false, best: None });
        g.game |= dirs[..root].iter().any(|d| is_games_folder(d)) || GAME_FILES.contains(&file.as_str());
        let Some(stem) = file.strip_suffix(".exe").or_else(|| file.strip_suffix(".appimage")).or_else(|| file.strip_suffix(".x86_64")) else {
            continue;
        };
        if HELPERS.iter().any(|h| stem.contains(h)) {
            continue;
        }
        let me = squash(&tidy_name(all[all.len() - 1].rsplit_once('.').map_or("", |s| s.0)));
        let mut score = (f.size as f64 / 1048576.0 + 1.0).log2().min(10.0) as i64 - 8 * (dirs.len().saturating_sub(root)) as i64;
        if let Some(n) = &g.name {
            let folder = squash(n);
            score += match () {
                _ if me == folder => 100,
                _ if me.len() > 2 && (folder.contains(&me) || me.contains(&folder)) => 60,
                _ if !me.is_empty() && initials(n) == me => 50,
                _ => 0,
            };
        }
        if stem.contains("launcher") {
            score -= 15;
        }
        if g.best.is_none_or(|(s, p)| (score, p) > (s, f.path.as_str())) {
            g.best = Some((score, &f.path));
        }
    }
    let mut out: Vec<Found> = groups
        .into_values()
        .filter_map(|g| {
            let path = g.best?.1.to_string();
            let name = match g.name {
                Some(n) if g.game && n.contains(' ') => n,
                _ => name_for(Path::new(&path)),
            };
            Some(Found { path, name, game: g.game })
        })
        .collect();
    out.sort_by(|a, b| b.game.cmp(&a.game).then_with(|| (fold(&a.name), &a.path).cmp(&(fold(&b.name), &b.path))));
    out
}

const MAX_FOUND: usize = 400;

/// Games and programs in the catalog and in the usual places of the drives that
/// are plugged in, without those on the list.
pub fn find_games() -> Result<Vec<Found>, String> {
    let have: HashSet<String> = list_games()?.iter().map(|g| crate::walk::path_key(Path::new(&g.path))).collect();
    let mut seen = in_catalog();
    for place in usual_places() {
        look_through(&place, &mut seen);
    }
    let mut known = HashSet::new();
    seen.retain(|f| known.insert(crate::walk::path_key(Path::new(&f.path))));
    let mut found = choose(&seen);
    if cfg!(target_os = "macos") {
        found.extend(mac_apps(&mac_places()));
    }
    // From the catalog: its drive may be away, or the file gone since.
    found.retain(|f| !have.contains(&crate::walk::path_key(Path::new(&f.path))) && Path::new(&f.path).exists());
    found.truncate(MAX_FOUND);
    Ok(found)
}

/// Windows programs are of use elsewhere only with Wine.
fn can_use_exe() -> bool {
    cfg!(windows)
        || std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join("wine").is_file()))
}

fn wanted(name: &str, exe: bool) -> bool {
    let n = name.to_ascii_lowercase();
    if cfg!(windows) || exe {
        if n.ends_with(".exe") || GAME_FILES.contains(&n.as_str()) {
            return true;
        }
    }
    cfg!(target_os = "linux") && (n.ends_with(".appimage") || n.ends_with(".x86_64"))
}

fn in_catalog() -> Vec<Seen> {
    let exe = can_use_exe();
    let names: Vec<String> = GAME_FILES.iter().map(|n| format!("'{n}'")).collect();
    let sql = format!(
        "SELECT name, abs_path, size FROM files WHERE missing = 0
         AND (lower(ifnull(ext, '')) IN ('exe', 'appimage', 'x86_64') OR lower(name) IN ({}))",
        names.join(",")
    );
    let mut out = Vec::new();
    with_store(|s| {
        let res = s.files.conn().prepare_cached(&sql).and_then(|mut st| {
            let mut q = st.query([])?;
            while let Some(r) = q.next()? {
                if wanted(r.get_ref(0)?.as_str().unwrap_or(""), exe) {
                    out.push(Seen { path: r.get(1)?, size: r.get::<_, i64>(2)?.max(0) as u64 });
                }
            }
            Ok(())
        });
        if let Err(e) = res {
            eprintln!("[arkiv] looking for games failed: {e}");
        }
    });
    out
}

/// Where stores and people put games.
fn usual_places() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if cfg!(windows) {
        for d in crate::volume::detect_system_drives() {
            let Some(root) = d.mount_path.map(PathBuf::from) else { continue };
            for p in [
                "Program Files (x86)/Steam/steamapps/common", "Program Files/Steam/steamapps/common", "Steam/steamapps/common",
                "SteamLibrary/steamapps/common", "Program Files/Epic Games", "Epic Games", "GOG Games", "XboxGames", "Games",
                "Program Files (x86)/GOG Galaxy/Games", "Riot Games", "Program Files/EA Games",
            ] {
                out.push(root.join(p));
            }
        }
    } else if cfg!(target_os = "linux") {
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            for p in [".local/share/Steam/steamapps/common", "Games", "Applications"] {
                out.push(home.join(p));
            }
        }
    }
    out.retain(|p| p.is_dir());
    out
}

/// Programs in each folder of `place`. Games can have a million files, but the
/// one to start is never far down.
fn look_through(place: &Path, out: &mut Vec<Seen>) {
    let exe = can_use_exe();
    for game in fs::read_dir(place).into_iter().flatten().flatten().take(1000) {
        let walk = walkdir::WalkDir::new(game.path()).max_depth(5).into_iter().filter_entry(|e| {
            !(e.file_type().is_dir() && is_off_limits(&fold(&e.file_name().to_string_lossy())))
        });
        for e in walk.take(5000).flatten() {
            if e.file_type().is_file() && wanted(&e.file_name().to_string_lossy(), exe) {
                let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                out.push(Seen { path: e.path().to_string_lossy().to_string(), size });
            }
        }
    }
}

fn mac_places() -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from("/Applications")];
    if let Some(h) = std::env::var_os("HOME") {
        v.push(Path::new(&h).join("Applications"));
        v.push(Path::new(&h).join("Library/Application Support/Steam/steamapps/common"));
    }
    v
}

/// Mac programs are folders ending in ".app"; they say themselves whether they are a game.
fn mac_apps(places: &[PathBuf]) -> Vec<Found> {
    let mut out = Vec::new();
    for place in places {
        let steam = place.to_string_lossy().contains("steamapps");
        let mut walk = walkdir::WalkDir::new(place).max_depth(2).into_iter();
        while let Some(e) = walk.next() {
            let Ok(e) = e else { continue };
            if !e.file_type().is_dir() || ext_of(e.path()) != "app" {
                continue;
            }
            walk.skip_current_dir();
            let info = fs::read(e.path().join("Contents/Info.plist")).unwrap_or_default();
            let says_game = info.windows(5).any(|w| w == b"games") && info.windows(12).any(|w| w == b"app-category");
            out.push(Found { path: e.path().to_string_lossy().to_string(), name: name_for(e.path()), game: steam || says_game });
        }
    }
    out.sort_by(|a, b| b.game.cmp(&a.game).then_with(|| fold(&a.name).cmp(&fold(&b.name))));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::isolated_store;
    use crate::volume::DriveInfo;
    use tempfile::tempdir;

    #[test]
    fn names_a_person_would_use() {
        for (path, want) in [
            (r"C:\Games\Hollow Knight\hollow_knight.exe", "Hollow Knight"),
            (r"D:\SteamLibrary\steamapps\common\ELDEN RING\Game\eldenring.exe", "ELDEN RING"),
            (r"D:\Games\Baldurs Gate 3\bin\bg3.exe", "Baldurs Gate 3"),
            (r"D:\Games\Celeste\Game.exe", "Celeste"),
            (r"D:\Stuff\HollowKnight\Binaries\Win64\HollowKnight-Win64-Shipping.exe", "Hollow Knight"),
            (r"C:\Program Files\paint.net\paintdotnet.exe", "Paintdotnet"),
            (r"C:\Games\Portal2.exe", "Portal 2"),
            (r"C:\Games\game.exe", "Game"),
            (r"C:\Users\Me\Desktop\Half-Life 2 - Shortcut.lnk", "Half-Life 2"),
            (r"C:\Users\Me\Desktop\Stardew Valley.url", "Stardew Valley"),
            ("/home/me/Games/super-tux-kart.x86_64", "Super Tux Kart"),
            (r"C:\Games\x64.exe", "x64"),
        ] {
            // Backslashes only separate folders on Windows.
            let p = if cfg!(windows) { path.to_string() } else { path.replace('\\', "/") };
            assert_eq!(name_for(Path::new(&p)), want, "{path}");
        }
    }

    #[test]
    fn finds_the_file_that_starts_each_game() {
        let seen: Vec<Seen> = [
            ("D:/Games/Hollow Knight/hollow_knight.exe", 1),
            ("D:/Games/Hollow Knight/UnityCrashHandler64.exe", 9),
            ("D:/Games/Hollow Knight/UnityPlayer.dll", 30),
            ("D:/Games/Witcher 3/bin/x64/witcher3.exe", 50),
            ("D:/Games/Witcher 3/unins000.exe", 3),
            ("D:/Games/Witcher 3/_redist/vcredist_x64.exe", 20),
            ("D:/Games/Tiny.exe", 2),
            ("E:/Old PC/Quake/quake.exe", 2),
            ("E:/Old PC/Quake/SDL2.dll", 1),
            ("C:/Program Files/Foo Editor/foo.exe", 8),
            ("C:/Program Files/Foo Editor/foo-updater.exe", 80),
            ("C:/Users/me/Downloads/thing-setup.exe", 8),
            ("C:/Users/me/Downloads/chrome.exe", 8),
            ("C:/Windows/System32/notepad.exe", 1),
            ("C:/Users/me/AppData/Local/x/x.exe", 1),
            ("D:/Games/Only Tools/setup.exe", 1),
        ]
        .iter()
        .map(|(p, mb)| Seen { path: p.to_string(), size: mb * 1048576 })
        .collect();
        let got: Vec<(String, String, bool)> = choose(&seen).into_iter().map(|f| (f.name, f.path, f.game)).collect();
        let want = [
            ("Hollow Knight", "D:/Games/Hollow Knight/hollow_knight.exe", true),
            ("Quake", "E:/Old PC/Quake/quake.exe", true),
            ("Tiny", "D:/Games/Tiny.exe", true),
            ("Witcher 3", "D:/Games/Witcher 3/bin/x64/witcher3.exe", true),
            ("Foo", "C:/Program Files/Foo Editor/foo.exe", false),
        ];
        assert_eq!(got, want.map(|(n, p, g)| (n.to_string(), p.to_string(), g)));
    }

    /// A program for the system the tests run on that leaves a note when started.
    fn program(dir: &Path, name: &str) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let p = dir.join(format!("{name}{}", if cfg!(windows) { ".cmd" } else { ".sh" }));
        #[cfg(windows)]
        fs::write(&p, "@echo %1 %2> started.tmp\r\n@move started.tmp started.txt >nul\r\n@exit\r\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::write(&p, "#!/bin/sh\necho \"$1 $2\" > started.tmp && mv started.tmp started.txt\n").unwrap();
            fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    }

    fn note(dir: &Path) -> String {
        for _ in 0..400 {
            if let Ok(s) = fs::read_to_string(dir.join("started.txt")) {
                return s.trim().to_string();
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        panic!("the program never ran");
    }

    fn add(paths: &[String]) -> Result<Vec<Game>, String> {
        let new: Vec<NewGame> = paths.iter().map(|p| NewGame { path: p.clone(), name: None }).collect();
        add_games(&new)
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    #[test]
    fn a_game_starts_in_its_own_folder_and_is_remembered() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let dir = t.path().join("Games").join("Big Fun");
        let p = program(&dir, "bigfun");
        let g = add(&[s(&p)]).unwrap().remove(0);
        assert_eq!((g.name.as_str(), g.state, g.times_played), ("Big Fun", GameState::Ready, 0));
        assert_eq!(add(&[s(&p)]).unwrap()[0].id, g.id, "not twice");
        assert_eq!(list_games().unwrap().len(), 1);

        update_game(g.id, &GameChange { args: Some(" -window  two ".into()), favorite: Some(true), ..Default::default() }).unwrap();
        let played = play_game(g.id).unwrap();
        assert_eq!(note(&dir), "-window two");
        assert!(played.last_played.is_some() && played.times_played == 1 && played.favorite);

        crate::store::reload_store();
        assert_eq!(list_games().unwrap()[0].times_played, 1);

        assert!(update_game(g.id, &GameChange { name: Some("  ".into()), ..Default::default() }).is_err());
        assert_eq!(list_games().unwrap()[0].name, "Big Fun");

        remove_game(g.id).unwrap();
        assert!(list_games().unwrap().is_empty() && p.exists(), "only off the list");
        let named = add_games(&[NewGame { path: s(&p), name: Some("Fun!".into()) }]).unwrap().remove(0);
        assert_eq!(named.name, "Fun!");
        remove_game(named.id).unwrap();
        assert!(play_game(g.id).is_err());
    }

    #[test]
    fn only_programs_can_be_added() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let txt = t.path().join("notes.txt");
        fs::write(&txt, "hi").unwrap();
        for bad in [s(&txt), s(t.path()), s(&t.path().join("gone.exe"))] {
            assert!(add(&[bad]).is_err());
        }
        assert!(list_games().unwrap().is_empty());
    }

    #[test]
    fn a_game_follows_its_drive() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let (e, f) = (t.path().join("E"), t.path().join("F"));
        let p = program(&e.join("Games").join("Quake"), "quake");
        with_store_mut(|st| {
            st.drives.push(DriveInfo { id: 5, label: Some("My stick".into()), mount_path: Some(s(&e)), ..Default::default() })
        });
        let id = add(&[s(&p)]).unwrap()[0].id;
        assert_eq!(list_games().unwrap()[0].drive.as_deref(), Some("My stick"));

        fs::rename(&e, &f).unwrap();
        assert_eq!(list_games().unwrap()[0].state, GameState::Away);
        assert!(play_game(id).unwrap_err().contains("My stick"));

        with_store_mut(|st| st.drives[0].mount_path = Some(s(&f)));
        assert_eq!(list_games().unwrap()[0].state, GameState::Ready);
        play_game(id).unwrap();
        note(&f.join("Games").join("Quake"));
        assert!(list_games().unwrap()[0].path.starts_with(&s(&f)));

        fs::remove_dir_all(f.join("Games").join("Quake")).unwrap();
        assert_eq!(list_games().unwrap()[0].state, GameState::Missing);
        let elsewhere = program(&f.join("New"), "quake");
        let g = update_game(id, &GameChange { path: Some(s(&elsewhere)), ..Default::default() }).unwrap();
        assert_eq!(g.state, GameState::Ready);
    }

    #[test]
    fn pictures_are_kept_with_the_catalog() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        let dir = t.path().join("Games").join("Quake");
        let id = add(&[s(&program(&dir, "quake"))]).unwrap()[0].id;
        if !cfg!(any(windows, target_os = "macos")) {
            assert_eq!(game_picture(id), None);
        }
        let paint = |p: &Path, c: [u8; 3]| image::RgbImage::from_pixel(900, 1200, image::Rgb(c)).save(p).unwrap();
        paint(&dir.join("cover.png"), [0, 200, 0]);
        let beside = game_picture(id).unwrap();
        assert!(beside.cover);

        let mine = t.path().join("mine.png");
        paint(&mine, [200, 0, 0]);
        set_game_picture(id, Some(&mine)).unwrap();
        fs::remove_file(&mine).unwrap();
        crate::store::reload_store();
        let chosen = game_picture(id).unwrap();
        assert!(chosen.cover && chosen != beside);

        set_game_picture(id, None).unwrap();
        assert_eq!(game_picture(id).unwrap(), beside);
        fs::write(t.path().join("no.jpg"), "not a picture").unwrap();
        assert!(set_game_picture(id, Some(&t.path().join("no.jpg"))).is_err());

        // Nothing is left behind.
        set_game_picture(id, Some(&dir.join("cover.png"))).unwrap();
        remove_game(id).unwrap();
        assert_eq!(with_store(|st| get_meta(st.files.conn(), &picture_key(id))), None);
    }

    #[test]
    fn a_list_that_cannot_be_read_is_not_thrown_away() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|st| set_meta(st.files.conn(), LIST, "{broken")).unwrap();
        let p = program(&t.path().join("Quake"), "quake");
        assert!(list_games().is_err() && add(&[s(&p)]).is_err());
        assert_eq!(with_store(|st| get_meta(st.files.conn(), LIST)).as_deref(), Some("{broken"));
    }

    #[test]
    fn mac_apps_say_whether_they_are_games() {
        let t = tempdir().unwrap();
        for (name, info) in [("Chess", "public.app-category.board-games"), ("Notes", "public.app-category.productivity")] {
            let c = t.path().join(format!("{name}.app/Contents/Inner.app"));
            fs::create_dir_all(&c).unwrap();
            fs::write(c.parent().unwrap().join("Info.plist"), info).unwrap();
        }
        let got: Vec<_> = mac_apps(&[t.path().to_path_buf()]).into_iter().map(|f| (f.name, f.game)).collect();
        assert_eq!(got, [("Chess".to_string(), true), ("Notes".to_string(), false)]);
    }

    #[cfg(unix)]
    #[test]
    fn options_with_spaces_stay_together() {
        assert_eq!(start::split_args(r#" -a "two words" 'x y'z "" "#), ["-a", "two words", "x yz", ""]);
        assert!(start::split_args("  ").is_empty());
    }
}
