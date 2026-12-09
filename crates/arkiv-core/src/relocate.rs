//! Moving Arkiv and a drive's contents around, so a drive Arkiv runs from
//! can be emptied and wiped:
//!
//! 1. [`copy_arkiv_to`]: copy Arkiv (the program and its catalog) to a
//!    folder on this computer, as a portable copy, and switch to it
//!    ([`launch_copy`]).
//! 2. [`copy_files_verified`]: copy the drive's files to this computer,
//!    checking every copy byte for byte (BLAKE3) against the original.
//! 3. [`wipe_drive`]: shred everything on the drive, and optionally
//!    overwrite its free space.
//! 4. [`copy_arkiv_to`] the drive again, switch to that copy, and let it
//!    remove the copy on this computer ([`remove_old_copy`]).
//!
//! Every copy of Arkiv carries a manifest (`arkiv-copy.json`) that lists
//! exactly what was copied, so removing an old copy never touches anything
//! else in its folder.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::{RngCore, SeedableRng};
use serde::{Deserialize, Serialize};

use crate::error::ArkivError;
use crate::shred::{self, ShredMethod, ShredReport};
use crate::walk::{canonical, is_within, path_key};

pub const MANIFEST: &str = "arkiv-copy.json";
const BUF: usize = 1 << 20;
/// Suffix of a copy in progress (`.name.arkiv-part`); never copied itself.
pub const PART_SUFFIX: &str = ".arkiv-part";

// ==================== Verified copy ====================

/// Like `canonical`, but also for paths that don't exist yet: resolves the
/// deepest existing ancestor (symlinks such as macOS `/var` → `/private/var`
/// included) and appends the rest.
pub(crate) fn resolved(p: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut cur = p;
    loop {
        if let Ok(c) = cur.canonicalize() {
            let mut out = crate::walk::simplify_path(c);
            for part in rest.iter().rev() {
                out.push(part);
            }
            return out;
        }
        match (cur.parent(), cur.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_os_string());
                cur = parent;
            }
            _ => return canonical(p),
        }
    }
}

pub(crate) fn hash_file(p: &Path) -> io::Result<blake3::Hash> {
    hash_file_until(p, &mut |_| {}, &AtomicBool::new(false))
}

/// Hash a file, reporting bytes read and stopping when `stop` is set.
pub(crate) fn hash_file_until(p: &Path, progress: &mut dyn FnMut(u64), stop: &AtomicBool) -> io::Result<blake3::Hash> {
    let mut r = BufReader::with_capacity(BUF, File::open(p)?);
    let mut h = blake3::Hasher::new();
    let mut buf = vec![0u8; BUF];
    loop {
        if stop.load(Ordering::Relaxed) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "stopped"));
        }
        let n = r.read(&mut buf)?;
        if n == 0 {
            return Ok(h.finalize());
        }
        h.update(&buf[..n]);
        progress(n as u64);
    }
}

/// Copy one file, flush it to disk, read it back and compare. Keeps the
/// modification time. A partial copy is removed on any failure.
pub fn copy_file_verified(src: &Path, dst: &Path, progress: &mut dyn FnMut(u64)) -> io::Result<u64> {
    static NEVER: AtomicBool = AtomicBool::new(false);
    copy_verified(src, dst, progress, &NEVER).map(|(n, _)| n)
}

/// [`copy_file_verified`] that stops (removing the partial copy) as soon as
/// `stop` is set, and also returns the content hash.
pub(crate) fn copy_verified(
    src: &Path,
    dst: &Path,
    progress: &mut dyn FnMut(u64),
    stop: &AtomicBool,
) -> io::Result<(u64, blake3::Hash)> {
    if fs::symlink_metadata(dst).is_ok() {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "a file with that name already exists"));
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    let part = dst.with_file_name(format!(
        ".{}{}",
        dst.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        PART_SUFFIX
    ));
    let result = (|| -> io::Result<(u64, blake3::Hash)> {
        let md = fs::metadata(src)?;
        let mut r = BufReader::with_capacity(BUF, File::open(src)?);
        let mut w = BufWriter::with_capacity(BUF, File::create(&part)?);
        let mut h = blake3::Hasher::new();
        let mut buf = vec![0u8; BUF];
        let mut total = 0u64;
        loop {
            if stop.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "stopped"));
            }
            let n = r.read(&mut buf)?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
            w.write_all(&buf[..n])?;
            total += n as u64;
            progress(n as u64);
        }
        let f = w.into_inner().map_err(|e| e.into_error())?;
        if let Ok(m) = md.modified() {
            let _ = f.set_modified(m);
        }
        f.sync_all()?;
        drop(f);
        let hash = h.finalize();
        if hash_file(&part)? != hash {
            return Err(io::Error::other("the copy does not match the original"));
        }
        fs::rename(&part, dst)?;
        Ok((total, hash))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&part);
    }
    result
}

/// Names never copied off a drive: the OS's own bookkeeping, Arkiv's drive
/// identity file (copying it would make the copy look like the drive) and
/// Arkiv's trash.
pub(crate) fn skip_on_drive_copy(name: &str) -> bool {
    name.eq_ignore_ascii_case("System Volume Information")
        || name.eq_ignore_ascii_case("$RECYCLE.BIN")
        || name == ".Trashes"
        || name == ".Spotlight-V100"
        || name == ".fseventsd"
        || name == ".TemporaryItems"
        || name == "lost+found"
        || name == ".arkiv_trash"
        || name == crate::volume::VOLUME_MARKER
        || name == crate::transfer::LOG
        || name.ends_with(PART_SUFFIX)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CopyPlan {
    pub files: usize,
    pub bytes: u64,
    /// Free space at the destination, when known.
    pub available: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CopyReport {
    pub files: usize,
    pub bytes: u64,
    pub failed: Vec<(String, String)>,
    /// Where the files went.
    pub dest: String,
}

fn files_under(src: &Path) -> Vec<PathBuf> {
    walkdir::WalkDir::new(src)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !skip_on_drive_copy(&e.file_name().to_string_lossy()))
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .map(|e| e.into_path())
        .collect()
}

pub fn plan_copy(src: &Path, dest: &Path) -> CopyPlan {
    let files = files_under(src);
    let bytes = files.iter().filter_map(|f| fs::metadata(f).ok()).map(|m| m.len()).sum();
    let probe = dest.ancestors().find(|a| a.exists()).unwrap_or(dest);
    CopyPlan { files: files.len(), bytes, available: fs2::available_space(probe).ok() }
}

/// Copy everything under `src` (a drive or folder) into `dest`, keeping the
/// folder structure, verifying each file. `dest` must be empty or new and
/// must not be inside `src`. `progress(bytes_done, bytes_total, name)`.
pub fn copy_files_verified(src: &Path, dest: &Path, progress: &mut dyn FnMut(u64, u64, &str)) -> Result<CopyReport, ArkivError> {
    let sk = path_key(&resolved(src));
    let dk = path_key(&resolved(dest));
    if is_within(&dk, &sk) {
        return Err(ArkivError::InvalidOperation("The destination can't be inside what is being copied.".into()));
    }
    if dest.exists() && fs::read_dir(dest)?.next().is_some() {
        return Err(ArkivError::InvalidOperation("Pick an empty folder (or a new one) for the copy.".into()));
    }
    let plan = plan_copy(src, dest);
    if let Some(avail) = plan.available {
        if avail < plan.bytes + 64 * 1024 * 1024 {
            return Err(ArkivError::InvalidOperation(format!(
                "Not enough space: {} MB needed, {} MB free.",
                plan.bytes / 1_048_576 + 1,
                avail / 1_048_576
            )));
        }
    }
    fs::create_dir_all(dest)?;
    let mut report = CopyReport { dest: dest.display().to_string(), ..Default::default() };
    let mut done = 0u64;
    for f in files_under(src) {
        let Ok(rel) = f.strip_prefix(src) else { continue };
        let name = rel.to_string_lossy().into_owned();
        progress(done, plan.bytes, &name);
        match copy_file_verified(&f, &dest.join(rel), &mut |n| done += n) {
            Ok(n) => {
                report.files += 1;
                report.bytes += n;
            }
            Err(e) => report.failed.push((f.display().to_string(), e.to_string())),
        }
    }
    // Empty folders too.
    for e in walkdir::WalkDir::new(src)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !skip_on_drive_copy(&e.file_name().to_string_lossy()))
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_dir())
    {
        if let Ok(rel) = e.path().strip_prefix(src) {
            let _ = fs::create_dir_all(dest.join(rel));
        }
    }
    progress(plan.bytes, plan.bytes, "");
    Ok(report)
}

// ==================== Copies of Arkiv ====================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub created: i64,
    /// Program entry (file, `.app` bundle or `.AppImage`) relative to the
    /// copy's folder.
    pub program: String,
    /// Everything Arkiv put in the folder, relative to it.
    pub items: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArkivLocation {
    /// The folder Arkiv runs from.
    pub home: String,
    pub program: String,
    pub data_dir: String,
    pub portable: bool,
    /// Size of program + data.
    pub bytes: u64,
    /// This Arkiv is a copy made by Arkiv (so it can be removed later).
    pub is_copy: bool,
}

/// The running program: the executable, or the `.app` bundle / AppImage
/// that contains it.
pub fn current_program() -> PathBuf {
    if let Some(ai) = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()) {
        return PathBuf::from(ai);
    }
    let exe = std::env::current_exe().unwrap_or_default();
    // .../Arkiv.app/Contents/MacOS/arkiv
    if let Some(app) = exe.ancestors().nth(3) {
        if app.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")) {
            return app.to_path_buf();
        }
    }
    exe
}

fn size_of(p: &Path) -> u64 {
    walkdir::WalkDir::new(p)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum()
}

pub fn arkiv_location() -> ArkivLocation {
    let program = current_program();
    let data = crate::config::determine_data_dir();
    ArkivLocation {
        home: crate::config::get_app_home_dir().display().to_string(),
        program: program.display().to_string(),
        data_dir: data.display().to_string(),
        portable: crate::config::get_storage_info().is_portable,
        bytes: size_of(&program) + size_of(&data),
        is_copy: crate::config::get_app_home_dir().join(MANIFEST).is_file(),
    }
}

fn copy_tree(src: &Path, dst: &Path, done: &mut u64, total: u64, progress: &mut dyn FnMut(u64, u64, &str)) -> io::Result<()> {
    let md = fs::symlink_metadata(src)?;
    if md.is_file() {
        progress(*done, total, &src.file_name().unwrap_or_default().to_string_lossy());
        copy_file_verified(src, dst, &mut |n| *done += n)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dst, fs::Permissions::from_mode(md.permissions().mode()))?;
        }
        return Ok(());
    }
    if md.file_type().is_symlink() {
        // Bundles (macOS frameworks) use relative symlinks; keep them as links.
        #[cfg(unix)]
        {
            let target = fs::read_link(src)?;
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent)?;
            }
            std::os::unix::fs::symlink(target, dst)?;
        }
        return Ok(());
    }
    fs::create_dir_all(dst)?;
    for e in fs::read_dir(src)? {
        let e = e?;
        copy_tree(&e.path(), &dst.join(e.file_name()), done, total, progress)?;
    }
    Ok(())
}

/// Copy `program` and the catalog folder `data` into `dest` as a portable
/// Arkiv. Testable core of [`copy_arkiv_to`].
pub fn copy_arkiv_from(
    program: &Path,
    data: &Path,
    dest: &Path,
    progress: &mut dyn FnMut(u64, u64, &str),
) -> Result<Manifest, ArkivError> {
    let dk = path_key(&resolved(dest));
    if is_within(&dk, &path_key(&resolved(data))) {
        return Err(ArkivError::InvalidOperation("The copy can't go inside Arkiv's own data folder.".into()));
    }
    let prog_name = program
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| ArkivError::Other("Can't find Arkiv's program file.".into()))?;
    for clash in [prog_name.as_str(), "data", "portable.txt", MANIFEST] {
        if dest.join(clash).exists() {
            return Err(ArkivError::InvalidOperation(format!(
                "{} already has “{clash}”. Pick an empty folder (or a new one) for the copy of Arkiv.",
                dest.display()
            )));
        }
    }
    let total = size_of(program) + size_of(data);
    if let Ok(avail) = fs2::available_space(dest.ancestors().find(|a| a.exists()).unwrap_or(dest)) {
        if avail < total + 32 * 1024 * 1024 {
            return Err(ArkivError::InvalidOperation(format!(
                "Not enough space for the copy of Arkiv: {} MB needed, {} MB free.",
                total / 1_048_576 + 1,
                avail / 1_048_576
            )));
        }
    }
    fs::create_dir_all(dest)?;
    let mut done = 0u64;
    let result = (|| -> Result<(), ArkivError> {
        copy_tree(program, &dest.join(&prog_name), &mut done, total, progress)?;
        // The catalog must not change while its file is copied.
        crate::store::with_quiesced_catalog(|| copy_tree(data, &dest.join("data"), &mut done, total, progress))?;
        Ok(())
    })();
    if let Err(e) = result {
        // Leave nothing half-copied behind.
        let _ = fs::remove_dir_all(dest.join("data"));
        let p = dest.join(&prog_name);
        let _ = if p.is_dir() { fs::remove_dir_all(&p) } else { fs::remove_file(&p) };
        return Err(e);
    }

    // The copy keeps its catalog next to itself.
    fs::write(dest.join("portable.txt"), "arkiv-portable\n")?;
    let cfg_path = dest.join("data").join("arkiv_config.json");
    let mut cfg: crate::config::Config =
        fs::read(&cfg_path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    cfg.portable = true;
    cfg.data_dir = "data".into();
    cfg.custom_home_dir = None;
    fs::write(&cfg_path, serde_json::to_vec_pretty(&cfg).map_err(|e| ArkivError::Other(e.to_string()))?)?;

    let manifest = Manifest {
        created: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0),
        program: prog_name.clone(),
        items: vec![prog_name, "data".into(), "portable.txt".into(), MANIFEST.into()],
    };
    fs::write(dest.join(MANIFEST), serde_json::to_vec_pretty(&manifest).map_err(|e| ArkivError::Other(e.to_string()))?)?;
    progress(total, total, "");
    Ok(manifest)
}

/// Copy the running Arkiv (program + catalog) into `dest` as a portable copy.
pub fn copy_arkiv_to(dest: &Path, progress: &mut dyn FnMut(u64, u64, &str)) -> Result<Manifest, ArkivError> {
    let home = crate::config::get_app_home_dir();
    if path_key(&resolved(dest)) == path_key(&resolved(&home)) {
        return Err(ArkivError::InvalidOperation("That is where Arkiv already runs from.".into()));
    }
    copy_arkiv_from(&current_program(), &crate::config::determine_data_dir(), dest, progress)
}

fn read_manifest(home: &Path) -> Result<Manifest, ArkivError> {
    let b = fs::read(home.join(MANIFEST))
        .map_err(|_| ArkivError::InvalidOperation(format!("{} is not a copy of Arkiv made by Arkiv.", home.display())))?;
    serde_json::from_slice(&b).map_err(|_| ArkivError::Other("The copy's manifest is damaged.".into()))
}

/// Start the copy of Arkiv in `home`. The caller then quits this one.
/// With `remove_old`, the new copy removes this copy once it has quit.
pub fn launch_copy(home: &Path, remove_old: Option<&Path>) -> Result<(), ArkivError> {
    let m = read_manifest(home)?;
    let program = home.join(&m.program);
    let mut args: Vec<String> = Vec::new();
    if let Some(old) = remove_old {
        args.push("--remove-old-copy".into());
        args.push(old.display().to_string());
    }
    let spawned = if program.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")) {
        let mut c = std::process::Command::new("open");
        c.arg("-n").arg(&program);
        if !args.is_empty() {
            c.arg("--args").args(&args);
        }
        c.spawn()
    } else {
        std::process::Command::new(&program).args(&args).current_dir(home).spawn()
    };
    spawned.map(|_| ()).map_err(|e| ArkivError::Other(format!("Couldn't start the copy of Arkiv: {e}")))
}

/// Remove a copy of Arkiv that this one was copied from (step 4). Only the
/// items in its manifest are removed (the catalog is shredded); its folder
/// goes too if that leaves it empty. Waits for the old process to quit.
pub fn remove_old_copy(old_home: &Path) -> Result<(), ArkivError> {
    let here = crate::config::get_app_home_dir();
    let ok = path_key(&canonical(old_home));
    let hk = path_key(&canonical(&here));
    if ok == hk || is_within(&hk, &ok) || is_within(&ok, &hk) {
        return Err(ArkivError::InvalidOperation("Refusing to remove the copy that is running.".into()));
    }
    let m = read_manifest(old_home)?;
    for item in &m.items {
        if item.contains(['/', '\\']) || item == ".." || item.is_empty() {
            continue;
        }
        let p = old_home.join(item);
        // The old program may still be closing; retry for a while.
        for attempt in 0..30 {
            let r = if item == "data" {
                let rep = shred::shred_paths(&[p.clone()], ShredMethod::Quick, &mut |_, _, _| {});
                if p.exists() { Err(io::Error::other(format!("{:?}", rep.failed))) } else { Ok(()) }
            } else if p.is_dir() {
                fs::remove_dir_all(&p)
            } else if p.exists() || fs::symlink_metadata(&p).is_ok() {
                fs::remove_file(&p)
            } else {
                Ok(())
            };
            if r.is_ok() {
                break;
            }
            if attempt == 29 {
                return Err(ArkivError::Other(format!("Couldn't remove {}: {:?}", p.display(), r.err())));
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    }
    let _ = fs::remove_dir(old_home);
    Ok(())
}

// ==================== Wiping a drive ====================

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WipeReport {
    pub shred: ShredReport,
    /// Bytes of free space overwritten.
    pub free_space_overwritten: u64,
    pub catalog_entries_removed: usize,
}

/// Why `mount` can't be wiped right now.
pub fn wipe_refusal(mount: &Path) -> Option<String> {
    let mk = path_key(&canonical(mount));
    if crate::volume::is_os_root(mount) {
        return Some("This is the drive your operating system runs from.".into());
    }
    let is_drive = crate::volume::detect_system_drives()
        .iter()
        .filter_map(|d| d.mount_path.as_ref())
        .any(|m| path_key(&canonical(Path::new(m))) == mk);
    if !is_drive {
        return Some("Only whole drives (USB sticks, SSDs) can be wiped here. For a folder, use Clean up › Safe delete.".into());
    }
    for var in ["HOME", "USERPROFILE", "SystemRoot"] {
        if let Some(p) = std::env::var_os(var) {
            if is_within(&path_key(&canonical(Path::new(&p))), &mk) {
                return Some("Your user or system folders are on this drive.".into());
            }
        }
    }
    let home = path_key(&canonical(&crate::config::get_app_home_dir()));
    let data = path_key(&canonical(&crate::config::determine_data_dir()));
    if is_within(&home, &mk) || is_within(&data, &mk) {
        return Some("Arkiv is running from this drive. Copy Arkiv to this computer and switch to that copy first (step 1).".into());
    }
    None
}

/// Overwrite free space under `dir` with random data (in files of at most
/// 1 GiB, for FAT32), then delete those files. `limit` caps it (tests).
fn fill_free_space(dir: &Path, limit: Option<u64>, progress: &mut dyn FnMut(u64, u64, &str)) -> io::Result<u64> {
    let total = limit.unwrap_or_else(|| fs2::available_space(dir).unwrap_or(0));
    let mut rng = rand::rngs::StdRng::from_rng(rand::rngs::OsRng).map_err(io::Error::other)?;
    let mut buf = vec![0u8; 4 * BUF];
    let mut written = 0u64;
    let mut parts = Vec::new();
    'outer: loop {
        let p = dir.join(format!(".arkiv-wipe-{}", parts.len()));
        let mut f = OpenOptions::new().write(true).create_new(true).open(&p)?;
        parts.push(p);
        let mut in_file = 0u64;
        while in_file < (1 << 30) {
            if limit.is_some_and(|l| written >= l) {
                let _ = f.sync_all();
                break 'outer;
            }
            rng.fill_bytes(&mut buf);
            let n = limit.map(|l| (l - written).min(buf.len() as u64) as usize).unwrap_or(buf.len());
            match f.write_all(&buf[..n]) {
                Ok(()) => {
                    written += n as u64;
                    in_file += n as u64;
                    progress(written.min(total), total, "free space");
                }
                Err(_) => {
                    // Disk full: done. Try smaller writes to fill the tail.
                    let mut small = 4096;
                    while small >= 512 {
                        if f.write_all(&buf[..small]).is_ok() {
                            written += small as u64;
                        } else {
                            small /= 2;
                        }
                    }
                    let _ = f.sync_all();
                    break 'outer;
                }
            }
        }
        f.sync_all()?;
    }
    for p in parts {
        let _ = fs::remove_file(p);
    }
    Ok(written)
}

/// Testable core of [`wipe_drive`]: shred everything in `root` (keeping
/// `root` itself), then optionally overwrite the free space.
pub fn wipe_contents(
    root: &Path,
    method: ShredMethod,
    free_space: bool,
    free_space_limit: Option<u64>,
    progress: &mut dyn FnMut(&str, u64, u64, &str),
) -> Result<WipeReport, ArkivError> {
    let items: Vec<PathBuf> = fs::read_dir(root)?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        // The OS keeps these locked; there is nothing of yours in them.
        .filter(|p| !p.file_name().is_some_and(|n| n.eq_ignore_ascii_case("System Volume Information")))
        .collect();
    let mut report = WipeReport {
        shred: shred::shred_paths(&items, method, &mut |d, t, n| progress("shred", d, t, n)),
        ..Default::default()
    };
    if free_space {
        report.free_space_overwritten = fill_free_space(root, free_space_limit, &mut |d, t, n| progress("free", d, t, n))?;
    }
    Ok(report)
}

/// Step 3: shred every file and folder on the drive at `mount`, then
/// optionally overwrite its free space, and drop its files from the catalog.
pub fn wipe_drive(
    mount: &Path,
    method: ShredMethod,
    free_space: bool,
    progress: &mut dyn FnMut(&str, u64, u64, &str),
) -> Result<WipeReport, ArkivError> {
    if let Some(why) = wipe_refusal(mount) {
        return Err(ArkivError::InvalidOperation(why));
    }
    let mut report = wipe_contents(mount, method, free_space, None, progress)?;
    if !crate::store::catalog_status().locked {
        report.catalog_entries_removed = shred::forget_missing_under(&[canonical(mount)]);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn noop() -> impl FnMut(u64, u64, &str) {
        |_, _, _| {}
    }

    #[test]
    fn verified_copy_keeps_structure_and_skips_drive_bookkeeping() {
        let t = tempdir().unwrap();
        let src = t.path().join("SSD");
        fs::create_dir_all(src.join("Photos/2024")).unwrap();
        fs::create_dir_all(src.join("Empty")).unwrap();
        fs::create_dir_all(src.join(".arkiv_trash/b1")).unwrap();
        fs::write(src.join("Photos/2024/a.jpg"), vec![7u8; 3 * BUF + 1]).unwrap();
        fs::write(src.join("notes.txt"), b"hi").unwrap();
        fs::write(src.join(crate::volume::VOLUME_MARKER), b"{}").unwrap();
        fs::write(src.join(".arkiv_trash/b1/old.txt"), b"x").unwrap();

        let dest = t.path().join("PC/SSD backup");
        let plan = plan_copy(&src, &dest);
        assert_eq!(plan.files, 2);
        let mut last = (0, 0);
        let r = copy_files_verified(&src, &dest, &mut |d, tot, _| last = (d, tot)).unwrap();
        assert_eq!(r.files, 2, "{:?}", r.failed);
        assert_eq!(last.0, last.1);
        assert_eq!(fs::read(dest.join("Photos/2024/a.jpg")).unwrap(), vec![7u8; 3 * BUF + 1]);
        assert!(dest.join("Empty").is_dir());
        assert!(!dest.join(crate::volume::VOLUME_MARKER).exists());
        assert!(!dest.join(".arkiv_trash").exists());
        assert_eq!(
            fs::metadata(src.join("notes.txt")).unwrap().modified().unwrap(),
            fs::metadata(dest.join("notes.txt")).unwrap().modified().unwrap()
        );
        // Not into a folder that already has things, nor into the source.
        assert!(copy_files_verified(&src, &dest, &mut noop()).is_err());
        assert!(copy_files_verified(&src, &src.join("inside"), &mut noop()).is_err());
    }

    #[test]
    fn arkiv_copy_is_portable_and_removable_by_manifest() {
        let t = tempdir().unwrap();
        let prog = t.path().join("SSD/arkiv.exe");
        let data = t.path().join("SSD/data");
        fs::create_dir_all(&data).unwrap();
        fs::write(&prog, b"program").unwrap();
        fs::write(data.join("catalog.db"), b"db").unwrap();
        fs::write(
            data.join("arkiv_config.json"),
            serde_json::to_vec(&crate::config::Config { custom_home_dir: Some("/elsewhere".into()), ..Default::default() }).unwrap(),
        )
        .unwrap();

        let pc = t.path().join("PC/Arkiv");
        let m = copy_arkiv_from(&prog, &data, &pc, &mut noop()).unwrap();
        assert_eq!(m.program, "arkiv.exe");
        assert_eq!(fs::read(pc.join("arkiv.exe")).unwrap(), b"program");
        assert_eq!(fs::read(pc.join("data/catalog.db")).unwrap(), b"db");
        assert!(pc.join("portable.txt").exists());
        let cfg: crate::config::Config = serde_json::from_slice(&fs::read(pc.join("data/arkiv_config.json")).unwrap()).unwrap();
        assert!(cfg.portable && cfg.custom_home_dir.is_none() && cfg.data_dir == "data");
        // A second copy into the same folder is refused.
        assert!(copy_arkiv_from(&prog, &data, &pc, &mut noop()).is_err());

        // Something of the user's next to the copy survives its removal.
        fs::write(pc.join("my-notes.txt"), b"mine").unwrap();
        remove_old_copy(&pc).unwrap();
        assert!(!pc.join("arkiv.exe").exists() && !pc.join("data").exists() && !pc.join(MANIFEST).exists());
        assert_eq!(fs::read(pc.join("my-notes.txt")).unwrap(), b"mine");
        // Without a manifest nothing is removed.
        assert!(remove_old_copy(&t.path().join("SSD")).is_err());
        assert!(prog.exists());
    }

    #[test]
    fn wiping_empties_the_drive_and_overwrites_free_space() {
        let t = tempdir().unwrap();
        let root = t.path().join("SSD");
        fs::create_dir_all(root.join("a/b")).unwrap();
        fs::write(root.join("a/b/x.bin"), vec![1u8; 1000]).unwrap();
        fs::write(root.join("y.txt"), b"y").unwrap();
        let r = wipe_contents(&root, ShredMethod::Quick, true, Some(5 * BUF as u64 + 3), &mut |_, _, _, _| {}).unwrap();
        assert_eq!(r.shred.files, 2);
        assert_eq!(r.free_space_overwritten, 5 * BUF as u64 + 3);
        assert!(root.is_dir());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0, "empty, and the fill files are gone");
    }

    #[cfg(unix)]
    #[test]
    fn not_yet_existing_paths_resolve_through_symlinks() {
        let t = tempdir().unwrap();
        let real = t.path().join("real");
        fs::create_dir_all(&real).unwrap();
        let link = t.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        // "link/new/x" doesn't exist; it must still be seen as inside "real".
        let a = path_key(&resolved(&link.join("new/x")));
        let b = path_key(&resolved(&real));
        assert!(is_within(&a, &b), "{a} not within {b}");
        let r = copy_files_verified(&real, &link.join("inside"), &mut noop());
        assert!(r.is_err());
    }

    #[test]
    fn refuses_to_wipe_what_is_not_a_drive_or_runs_arkiv() {
        assert!(wipe_refusal(Path::new("/")).is_some());
        let t = tempdir().unwrap();
        assert!(wipe_refusal(t.path()).unwrap().contains("whole drives"));
    }
}
