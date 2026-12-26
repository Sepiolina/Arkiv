//! Which catalog files belong to the computer or to a program rather than to
//! the person: Windows and its DLLs, installed programs, app data, the insides
//! of code projects. Cleaning those up saves little and can break things, so
//! the Clean up page leaves them out unless asked.
//!
//! Installers (`setup.exe`, `.msi`, `.dmg`) in ordinary folders are *not*
//! system files: old downloads are exactly what people want to clean up.

use crate::query::FileRow;
use crate::tidy::{is_hidden_or_unfinished, is_package_dir, is_project_marker, PROJECT_NAMES};
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet};

/// File types that are only ever parts of programs or the system.
const SYSTEM_EXTS: &[&str] = &[
    "dll", "sys", "drv", "ocx", "cpl", "mui", "efi", "vxd", "inf", "cat", "winmd", "nls", "pnf", "etl", "evtx",
    "manifest", "pdb", "so", "ko", "dylib", "kext", "pyc", "pyo", "pyd",
];

/// Top folders of a Windows drive, also when that drive is plugged into
/// another computer.
const WINDOWS_TOP: &[&str] = &["windows", "windows.old", "$windows.~bt", "$windows.~ws", "$winreagent", "perflogs", "msocache"];

/// Top folders of a macOS or Linux system (only right below `/`).
const UNIX_TOP: &[&str] = &[
    "system", "library", "applications", "usr", "bin", "sbin", "lib", "lib32", "lib64", "etc", "opt", "boot", "proc",
    "sys", "dev", "run", "snap",
];

/// Folder names that mean "program or system" wherever they are.
const ANYWHERE: &[&str] = &[
    "system32", "syswow64", "winsxs", "program files", "program files (x86)", "programdata", "windowsapps", "appdata",
    "$recycle.bin", "system volume information", "node_modules", "site-packages", "__pycache__", "steamapps",
];

/// Everyday folders that never count as "a program", even with a few program
/// files lying around in them.
const EVERYDAY: &[&str] = &["downloads", "desktop", "documents", "pictures", "music", "videos", "movies"];

fn is_system_name(name: &str, ext: Option<&str>) -> bool {
    let ext = ext.unwrap_or("").to_lowercase();
    SYSTEM_EXTS.contains(&ext.as_str())
        // libfoo.so.1.2
        || name.to_lowercase().contains(".so.")
        || is_hidden_or_unfinished(name)
}

/// Judge a folder by its path alone. `abs` is where it is on this computer,
/// `rel` its path on its drive.
fn is_system_path(abs: &str, rel: &str) -> bool {
    let abs = abs.replace('\\', "/").to_lowercase();
    let rel = rel.replace('\\', "/").to_lowercase();
    let from_root = abs.starts_with('/') && !abs.starts_with("//");
    let parts: Vec<&str> = abs.split('/').filter(|p| !p.is_empty() && *p != "?").collect();
    let on_drive = match parts.first() {
        Some(p) if p.ends_with(':') => &parts[1..],
        _ => &parts[..],
    };

    let first = on_drive.first().copied().unwrap_or("");
    let rel_first = rel.split('/').find(|p| !p.is_empty()).unwrap_or("");
    if WINDOWS_TOP.contains(&first) || WINDOWS_TOP.contains(&rel_first) {
        return true;
    }
    if from_root {
        // macOS keeps temporary files in /var/folders; the rest of /var is the system's.
        let second = on_drive.get(1).copied().unwrap_or("");
        if UNIX_TOP.contains(&first) || (first == "var" && second != "folders") {
            return true;
        }
        // macOS app data: /Users/<name>/Library
        if first == "users" && on_drive.get(2) == Some(&"library") {
            return true;
        }
    }
    parts.iter().any(|p| (p.starts_with('.') && p.len() > 1) || ANYWHERE.contains(p) || is_package_dir(p))
}

/// `a/b/c`, `a/b`, `a` (never the drive itself).
fn with_parents(rel: &str) -> impl Iterator<Item = &str> {
    let mut cur = Some(rel.trim_matches('/')).filter(|r| !r.is_empty());
    std::iter::from_fn(move || {
        let now = cur?;
        cur = now.rfind('/').map(|i| &now[..i]);
        Some(now)
    })
}

/// Can this folder be a program's or project's own folder at all?
fn may_be_program(rel: &str) -> bool {
    let lower = rel.to_lowercase();
    let mut names = lower.rsplit('/');
    let name = names.next().unwrap_or("");
    let is_home = names.next().is_some_and(|p| p == "users" || p == "home") && names.next().is_none();
    !name.is_empty() && !is_home && !EVERYDAY.contains(&name)
}

#[derive(Default)]
struct Traces {
    exe: bool,
    dlls: u32,
    project: bool,
}

impl Traces {
    fn add(&mut self, name: &str, ext: &str) {
        self.exe |= ext == "exe";
        self.dlls += u32::from(ext == "dll");
        self.project |= is_project_marker(name);
    }

    /// A program file next to its libraries, or a code project.
    fn is_program(&self) -> bool {
        self.project || (self.exe && self.dlls >= 2)
    }
}

type FolderKey = (i64, String);

/// Tells system and app files from the person's own. Remembers every folder it
/// has judged, so use one for many files.
pub struct SystemFiles {
    /// Folders known to hold a program or project (or known not to).
    programs: HashMap<FolderKey, bool>,
    /// All program folders are in `programs`: a missing one is not a program.
    complete: bool,
    /// Verdict per folder, parents included.
    folders: HashMap<FolderKey, bool>,
}

fn traces_where() -> String {
    let names: Vec<String> = PROJECT_NAMES.iter().map(|n| format!("'{}'", n)).collect();
    format!(
        "(lower(ifnull(ext, '')) IN ('exe','dll','sln','csproj','vcxproj') OR lower(name) IN ({}))",
        names.join(",")
    )
}

impl SystemFiles {
    /// Knows every program folder up front (one pass over the catalog). For
    /// judging many files.
    pub fn for_whole_catalog(conn: &Connection) -> Self {
        let mut traces: HashMap<FolderKey, Traces> = HashMap::new();
        let run = |traces: &mut HashMap<FolderKey, Traces>| -> rusqlite::Result<()> {
            let sql = format!("SELECT volume_id, parent_path, name, lower(ifnull(ext, '')) FROM files WHERE missing = 0 AND {}", traces_where());
            let mut st = conn.prepare_cached(&sql)?;
            let mut q = st.query([])?;
            while let Some(r) = q.next()? {
                traces
                    .entry((r.get(0)?, r.get(1)?))
                    .or_default()
                    .add(&r.get::<_, String>(2)?, &r.get::<_, String>(3)?);
            }
            Ok(())
        };
        if let Err(e) = run(&mut traces) {
            eprintln!("[arkiv] looking for program folders failed: {}", e);
        }
        let programs = traces.into_iter().filter(|(_, t)| t.is_program()).map(|(k, _)| (k, true)).collect();
        SystemFiles { programs, complete: true, folders: HashMap::new() }
    }

    /// Looks at folders as they come up. For judging a few files.
    pub fn on_demand() -> Self {
        SystemFiles { programs: HashMap::new(), complete: false, folders: HashMap::new() }
    }

    fn holds_program(&mut self, conn: &Connection, volume: i64, rel: &str) -> bool {
        if !may_be_program(rel) {
            return false;
        }
        let key = (volume, rel.to_string());
        if let Some(v) = self.programs.get(&key) {
            return *v;
        }
        if self.complete {
            return false;
        }
        let run = || -> rusqlite::Result<bool> {
            let sql = format!(
                "SELECT name, lower(ifnull(ext, '')) FROM files WHERE volume_id = ?1 AND parent_path = ?2 AND missing = 0 AND {}",
                traces_where()
            );
            let mut t = Traces::default();
            let mut st = conn.prepare_cached(&sql)?;
            let mut q = st.query(params![volume, rel])?;
            while let Some(r) = q.next()? {
                t.add(&r.get::<_, String>(0)?, &r.get::<_, String>(1)?);
            }
            Ok(t.is_program())
        };
        let v = run().unwrap_or(false);
        self.programs.insert(key, v);
        v
    }

    pub fn is_system(&mut self, conn: &Connection, row: &FileRow) -> bool {
        self.is_system_file(conn, row.volume_id, &row.parent_path, &row.name, row.ext.as_deref(), &row.abs_path)
    }

    /// Same, without needing a whole row.
    pub fn is_system_file(&mut self, conn: &Connection, volume: i64, parent: &str, name: &str, ext: Option<&str>, abs: &str) -> bool {
        if is_system_name(name, ext) {
            return true;
        }
        let key = (volume, parent.to_string());
        if let Some(v) = self.folders.get(&key) {
            return *v;
        }
        let abs = abs.trim_end_matches(name);
        let v = is_system_path(abs, parent) || with_parents(parent).any(|p| self.holds_program(conn, volume, p));
        self.folders.insert(key, v);
        v
    }

    /// Ids of the system files among `rows`.
    pub fn ids_among<'a>(&mut self, conn: &Connection, rows: impl IntoIterator<Item = &'a FileRow>) -> HashSet<i64> {
        rows.into_iter().filter(|r| self.is_system(conn, r)).map(|r| r.id).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{test_support::isolated_store, with_store, with_store_mut};

    #[test]
    fn folders_of_the_system_and_programs_are_recognised() {
        for (abs, rel) in [
            ("C:\\Windows\\Fonts\\", "Windows/Fonts"),
            ("C:\\Program Files (x86)\\App\\", "Program Files (x86)/App"),
            ("C:\\Users\\me\\AppData\\Local\\App\\", "Users/me/AppData/Local/App"),
            ("E:\\Old laptop\\Windows\\System32\\", "Old laptop/Windows/System32"),
            ("/media/me/USB/Windows/Web/", "Windows/Web"),
            ("/System/Library/Fonts/", "System/Library/Fonts"),
            ("/Applications/App/", "Applications/App"),
            ("/Users/me/Library/Caches/", "Users/me/Library/Caches"),
            ("/Users/me/Pictures/Photos Library.photoslibrary/originals/", "Pictures/Photos Library.photoslibrary/originals"),
            ("/usr/share/icons/", "usr/share/icons"),
            ("/var/lib/", "var/lib"),
            ("/home/me/.cache/x/", "home/me/.cache/x"),
            ("/home/me/code/node_modules/a/", "home/me/code/node_modules/a"),
        ] {
            assert!(is_system_path(abs, rel), "{}", abs);
        }
        for (abs, rel) in [
            ("C:\\Users\\me\\Pictures\\", "Users/me/Pictures"),
            ("D:\\Photos\\Windows of Paris\\", "Photos/Windows of Paris"),
            ("D:\\", ""),
            ("\\\\?\\D:\\Photos\\", "Photos"),
            ("/home/me/Documents/Library/", "home/me/Documents/Library"),
            ("/Volumes/USB/Applications/", "Applications"),
            ("/Volumes/USB/Library/Books/", "Library/Books"),
            ("/media/me/USB/Recovery/", "Recovery"),
            ("/var/folders/xy/T/", "var/folders/xy/T"),
            ("/", ""),
        ] {
            assert!(!is_system_path(abs, rel), "{}", abs);
        }
    }

    fn file(id: i64, rel: &str) -> FileRow {
        let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        FileRow {
            id,
            volume_id: 1,
            rel_path: rel.into(),
            parent_path: parent.into(),
            name: name.into(),
            ext: name.rsplit_once('.').map(|(_, e)| e.to_lowercase()),
            size: 10,
            abs_path: format!("D:\\{}", rel.replace('/', "\\")),
            ..Default::default()
        }
    }

    #[test]
    fn program_folders_are_found_both_ways() {
        let t = tempfile::tempdir().unwrap();
        let _g = isolated_store(t.path());
        let system = [
            "Tools/Paint/paint.exe",
            "Tools/Paint/a.dll",
            "Tools/Paint/b.dll",
            "Tools/Paint/pictures/sample.jpg",
            "Work/site/package.json",
            "Work/site/img/logo.png",
            "Downloads/stray1.dll",
            "Downloads/stray2.dll",
            "Photos/Thumbs.db",
            "Photos/libx.so.1",
        ];
        let own = [
            "Downloads/setup.exe",
            "Downloads/film.mp4",
            "Tools/notes.txt",
            "Work/plan.docx",
            "Photos/beach.jpg",
            "package.json",
            "top.jpg",
        ];
        with_store_mut(|s| {
            for (i, rel) in system.iter().chain(&own).enumerate() {
                s.files.push(file(i as i64 + 1, rel));
            }
        });
        with_store(|s| {
            let rows = s.files.all();
            for mut judge in [SystemFiles::for_whole_catalog(s.files.conn()), SystemFiles::on_demand()] {
                for r in &rows {
                    let want = system.contains(&r.rel_path.as_str());
                    assert_eq!(judge.is_system(s.files.conn(), r), want, "{}", r.rel_path);
                }
            }
        });
    }
}
