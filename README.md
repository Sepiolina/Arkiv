# Arkiv — Portable File Catalog & Deduplication

Arkiv is a fast, cross-platform file cataloging, integrity verification, and deduplication tool. Built with **Tauri v2**, **Rust**, **React 19**, **TypeScript**, and **Tailwind CSS**, Arkiv provides an offline-first desktop experience with BLAKE3 content hashing, directory diffing, and tag categorization.

---

## Features

- **Cryptographic File Verification**: Fast BLAKE3 hashing (roughly 3× the throughput of the older SHA-256 default) with persistent catalog caching to skip re-hashing unmodified files.
- **Deduplication Engine**: Identifies identical files across directories and external drives, grouping by hash and file size.
- **Directory Comparison**: Side-by-side diff between two directory trees (unique to A, unique to B, identical, or modified).
- **Tag & Category Management**: Hierarchical tagging system with custom colors, batch tagging, and category safety guards.
- **Safe File Operations**: Organize (by tag / kind / date / extension / size, or your own rule chains: name patterns, types, sizes, dates and tags mapped to folder templates like `Photos/{year}/{month}`), move, rename, batch rename and a safe trash. Every operation is recorded as a batch that can be undone from Settings › History.
- **Search that forgives**: Words in any order, best match first, matches marked, and close matches when you mistype. **Ctrl+K** finds files, folders, games and pages from anywhere.
- **Gallery**: All your photos, GIFs and videos in one place, sorted by the day they were taken.
- **Games**: Put your games and programs on one page and start them with one click.
- **Organize a drive**: Sort a whole drive into a few big folders (by type, by date, by tag, or your own groups) in three steps. You see every folder before anything moves, nothing is overwritten, programs and projects stay whole, and one click puts it all back.
- **Transfer**: Copy terabytes between drives, resumably, with every copy checked, nothing overwritten, and the time left shown.
- **Encrypted Archives**: `.arkiv` archives (tar → zstd → AES-256-GCM, Argon2id key derivation) with tamper and truncation detection.
- **Persistent, Encrypted Catalog**: Volumes, folders, the file index, tags and history live in a SQLite database. The file index is queried in place rather than loaded into memory (a 300,000-file catalog opens in milliseconds and uses about 40 MB), and every change is committed in its own transaction the moment it is made. You can encrypt the whole catalog at rest with a passphrase (SQLCipher, AES-256) in Settings › Storage. An encrypted catalog stays locked until you enter the passphrase at startup.
- **Dual Runtime Support**:
  - **Desktop App (Tauri v2)**: Direct native OS file system access with high-speed Rust backend.
  - **Browser Mode**: Full fallback support using the HTML5 File System Access API (`window.showDirectoryPicker`).

---

## Project Structure

```
├── crates/
│   ├── arkiv-core/          # Core engine: catalog store, scanning, hashing, duplicates,
│   │                        # tags, organize/trash/undo, archives, verification
│   └── arkiv-cli/           # Standalone command-line scanning utility
├── src/                     # React frontend (Vite + Tailwind CSS)
│   ├── components/          # UI components (FileGrid, TagManager, Modals, etc.)
│   ├── pages/               # Views (Browse, Search, Gallery, Games, Duplicates, Compare, Settings, …)
│   └── api.ts               # Unified API bridge (Tauri IPC + Browser FS fallback)
├── src-tauri/               # Tauri v2 desktop application bundle & native commands
│   ├── Cargo.toml           # Tauri Rust package & workspace manifest
│   ├── tauri.conf.json      # Tauri app configuration (window size, bundle settings)
│   ├── capabilities/        # Tauri v2 permission set for the main window
│   └── src/                 # Tauri command layer (thin wrapper over arkiv-core)
├── Cargo.toml               # Root Cargo workspace manifest (+ release profile)
├── package.json             # NPM dependencies, scripts, and build tasks
└── vite.config.ts           # Vite bundler configuration
```

---

## Prerequisites (Windows)

To build the native Windows `.exe` application:

1. **Node.js**: Version 18 or higher ([nodejs.org](https://nodejs.org/)).
2. **Rust & Cargo**: Installed via [rustup.rs](https://rustup.rs/) (stable channel, `x86_64-pc-windows-msvc`).
3. **Microsoft C++ Build Tools**:
   - Download the [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/).
   - In the installer, check **Desktop development with C++** and ensure the **MSVC v143** compiler and **Windows 10/11 SDK** are selected.
4. **WebView2 Runtime**: Pre-installed on Windows 10/11 (or downloadable from Microsoft).
5. **Perl** (for the encrypted catalog): the SQLCipher/OpenSSL build compiles OpenSSL from source and needs Perl on `PATH` (e.g. [Strawberry Perl](https://strawberryperl.com/)). Linux and macOS already have it. If the OpenSSL build also asks for **NASM** on your machine, install it from [nasm.us](https://www.nasm.us/). The first build takes a few minutes longer because of this; later builds are cached.

---

## How to Build as `.exe`

### Automated Release Script (Recommended)

Run the Windows release script to check prerequisites, verify tests and manifest versions, build the desktop `.exe`, installers, and `arkiv-cli.exe`, package a ready-to-run portable `.zip` (with `portable.txt`), and write checksums into `release/v<version>/`:

```powershell
# Full release (lint + tests + standalone .exe + NSIS setup .exe + MSI + portable .zip + CLI)
npm run release:exe

# Or call the script directly with options:
.\scripts\release-exe.ps1 -Bundles nsis           # Standalone .exe + NSIS setup .exe + portable .zip
.\scripts\release-exe.ps1 -Bundles none           # Standalone .exe + portable .zip only (faster)
.\scripts\release-exe.ps1 -Version 0.3.0          # Bump all manifests + Cargo.lock, then build release
.\scripts\release-exe.ps1 -SkipTests -SkipCli     # Fast desktop-only rebuild
```

### 1. Build the Desktop GUI App (`Arkiv.exe` & Installer)

From the project root directory in PowerShell or CMD:

```powershell
# 1. Install frontend dependencies and Tauri CLI
npm install

# 2. Build the production application
npm run tauri:build
```

#### Output Binaries:
After compilation completes, your binaries will be generated in:
- **Standalone Executable**:
  ```
  target/release/arkiv.exe
  ```
- **Windows Installer (`.exe` setup wizard)**:
  ```
  target/release/bundle/nsis/Arkiv_1.1.0_x64-setup.exe
  ```
- **Windows MSI Package**:
  ```
  target/release/bundle/msi/Arkiv_1.1.0_x64_en-US.msi
  ```

---

### 2. Build the Standalone CLI Executable (`arkiv-cli.exe`)

If you want the headless command-line utility for scripts, automation, or scheduled integrity audits:

```powershell
# From the project root:
cargo build --release -p arkiv-cli
```

#### Output Binary:
```
target/release/arkiv-cli.exe
```

#### CLI Usage Examples:
```powershell
# Scan a directory and show a summary report
.\target\release\arkiv-cli.exe scan "D:\MyBackup"

# Scan with custom cache file and generate image thumbnails
.\target\release\arkiv-cli.exe scan "D:\Photos" --cache "D:\Photos\.cache.json" --thumbs

# Output raw JSON for scripting
.\target\release\arkiv-cli.exe scan "D:\Documents" --json
```

---

> Because `src-tauri` is a member of the root Cargo workspace, all build output goes to the
> workspace-level `target/` folder (not `src-tauri/target/`).

---

## Secure folders (encrypted) & Offline TOTP (2FA)

**Secure folders** (key `8`) keep private files and offline 2FA authenticator secrets encrypted, on your computer or on the USB stick or SSD next to Arkiv.

- **New**: choose a location, a password (or generate a strong 5-word passphrase with one click) and optionally a key file, then add files or whole folders. Each file is encrypted, read back and checked before it is stored. You can also remove the unencrypted originals.
- **Unlock** to browse, find, preview (decrypted in memory only), rename, move, delete, or save decrypted copies.
- **Offline 2-step verification (RFC 6238 TOTP)**: protect both your encrypted **Catalog** (*Settings › Storage › Catalog encryption*) and individual **Secure folders** (*More actions › Set up 2-step verification*) with any standard authenticator app (Aegis, 2FAS, KeePassXC, Bitwarden, Google Authenticator, Yubico Authenticator). QR codes are generated 100% locally with zero network requests, 8 single-use recovery codes are provided at setup (stored only as salted BLAKE3 hashes), replay protection rejects reused codes, and brute-force rate limiting adds progressive cooldowns after repeated wrong attempts. On Secure folders, the TOTP flag is cryptographically bound into the header's AAD so stripping it from `arkiv-vault.json` invalidates master key unwrapping.
- **Built-in Offline TOTP Authenticator**: every unlocked Secure folder includes a **2FA Codes (TOTP)** tab to store your own accounts (`otpauth://totp/...` URI import or manual Base32 key) encrypted inside the vault with live 30s countdown codes, offline QR export, and 20-second automatic clipboard clearing.
- **Auto-lock & Quick Lock**: both the encrypted catalog and secure folders auto-lock after a chosen idle time (and optionally when the window is hidden). Press **Ctrl+Shift+L** anywhere to lock everything immediately, or **Ctrl+K** to open the Command Palette.

How it is protected:

| Layer | What |
|---|---|
| Content | XChaCha20-Poly1305, 256-bit, in 1 MiB authenticated chunks. Reordering, truncation or any changed byte is detected. |
| "Maximum" cipher | AES-256-GCM inside XChaCha20-Poly1305 with independent keys, so files stay safe if either cipher is ever broken. |
| Password | Argon2id: 256 MB × 3 passes (≈0.5 s), or 1 GB × 4 passes (≈3 s) on "Maximum". Optional key file mixed in. |
| Keys | Random 256-bit master key, wrapped by the password key; a separate key per file, derived with BLAKE3. Changing the password re-wraps only the master key, so it is instant. |
| Metadata | File names, folders, sizes and dates are encrypted. On disk there are only random-named `.akv` files. |

**Quantum computers:** every key is a 256-bit symmetric key. Grover's algorithm can at best halve the effective strength, to 128 bits, which is far out of reach. There is no public-key step for Shor's algorithm to break. The weakest link is the password, so use a long one (4–5 random words) or a key file.

**Limits, honestly:** if you forget the password or lose the key file, nobody can recover the files. "Remove originals" overwrites and then deletes them, but SSDs and USB sticks can keep old copies in spare blocks, so for highly sensitive files also use full-drive encryption (BitLocker, FileVault, LUKS). Decrypted copies you save elsewhere are not protected. The catalog never indexes the contents of a secure folder.

## Search

Type any part of the name or folder; the order of the words, capitals and accents don't matter. The best match comes first. If nothing matches, Arkiv shows names that come close, so `invocie` still finds your invoice.

| Type | Finds |
| --- | --- |
| `beach 2024` | names or folders with both words |
| `"new york"` | exactly these words together |
| `trip -paris` | "trip", but not "paris" |
| `*.pdf` or `img_??.jpg` | names of that form (`*` any letters, `?` one letter) |

Narrow it down by kind, size, date, drive or tag. **Ctrl+K** does a quick search from any page: Enter starts the game or opens the file.

## Gallery

Press **V** or choose **Gallery** in the sidebar. It shows the pictures and videos of every folder and drive in your catalog, newest first, month by month.

- **Sorted by when a photo was taken**, not by when the file was copied. Arkiv reads the date inside the photo, else a date in its name (`IMG_20240512_…`, `Screenshot 2025-01-10`), else the file's own date. It does this quietly while the Gallery is open, and only once per file.
- **Pictures:** JPG, PNG, animated PNG, GIF, WebP, BMP, AVIF, TIFF, HEIC and camera raw files. **Videos:** WebM, MP4, MOV and more. What your system can't show large opens in its own app.
- **All / Photos / Animated / Videos**, a box to find by name or folder, and **By folder** with cover pictures. Icons and the pictures of programs are left out unless you ask for them.
- **Click a picture** to see it large. Arrow keys go on, the mouse wheel zooms, **Space** starts a slideshow, **F** is full screen, **Del** moves it to the trash, **Esc** closes.
- **Choose several** with the circle in the corner, Shift+click or Ctrl+A, then tag, move or delete them. Moves and deletes can be undone.

## Games

Press **Find my games** to look through your drives and the usual game folders, or **Choose a game** and point to its `.exe` (shortcuts work too). One click on the picture starts it. In the Library or Search you can also right-click a program and choose **Add to Games**.

- Star a game to keep it first. The others are ordered by when you last played.
- The picture is the cover found next to the game, or the program's own icon. You can choose your own.
- Games on a drive that isn't plugged in stay on the list and say which drive to plug in. If the drive gets another letter, Arkiv finds the game again.
- Taking a game off the list never touches the game itself, and nothing is moved or looked up online.

## Clean up

**Clean up › Duplicates** finds files that are stored more than once and says how much space you can get back.

1. Press **Clean up for me**. Arkiv picks the extra copies and shows you the list. It keeps the copy that has tags, has a clean name (no "(1)" or "Copy") and is put away properly rather than left in Downloads. Every drive keeps a copy, because the one on your other drive may be your backup.
2. Press **Move to trash**. You can undo it.
3. Press **Go to the trash** and empty it to get the space back. After that it can't be undone.

**Leave out system and app files** is on unless you switch it off. It hides DLLs and other system file types, Windows and its folders, installed programs, app data, hidden files, and everything inside a program's folder or a code project, because deleting those can break things. Installers such as `setup.exe` in ordinary folders are still listed. With the switch off these files are shown and marked, but **Clean up for me** still never picks them.

**See before you decide.** Every set, list and "are you sure?" window shows what the files look like. Click a picture, or press **Space**, to see it large with its size in pixels; the arrow keys go to the next one. Pictures (also sideways phone photos) and the beginning of text files work everywhere. For videos, PDFs, iPhone photos (HEIC) and Office files Arkiv shows the picture your system makes: Explorer's on Windows, Quick Look's on a Mac, and on Linux those of `ffmpegthumbnailer`/`ffmpeg`, `pdftoppm` and `heif-thumbnailer` when installed. When there is none, you see an icon. Files that are only in the cloud are never downloaded for a preview.

**More options** has the tools for picking yourself: other rules for which copy to keep, rules per folder and drive, a side-by-side preview, and filters.

**What takes space** shows your files by type and the 50 biggest, with the same switch.

## Safe delete (shred)

The trash keeps files recoverable. **Safe delete** destroys them, so undelete and recovery tools can't bring them back.

- **In the Library:** select files, then press **Shift+Del** (or choose *More › Delete safely (shred)…*). They are removed from disk and from the catalog.
- **Clean up › Trash & safe delete:** shred any files or folders on disk, cataloged or not. You can also **empty Arkiv's trash safely**, which frees the space; those deletions can no longer be undone from History.
- **Methods:** *Quick* is 1 pass of random data. *Thorough* is 3 passes: zeros, ones, random. After overwriting, each file is flushed to disk, truncated, renamed to a random name (so its old name isn't left in the folder), then deleted. Read-only files are handled; symbolic links are removed, never followed.
- **Guard rails:** Arkiv refuses to shred whole drives, system folders, top-level personal folders (home, Documents, Desktop…), anything containing Arkiv itself, and its catalog. A dialog lists what will be destroyed and asks for an explicit acknowledgement.

**Limits:** on SSDs and USB flash drives the drive's controller may keep old copies in spare blocks (wear leveling). Copy-on-write filesystems (APFS, Btrfs, ZFS), backups, snapshots and cloud sync can hold copies too. For data that must never be recovered, keep the drive encrypted (BitLocker, FileVault, LUKS), or keep such files in a secure folder from the start, so that only ciphertext ever touches the disk.

## Organize a drive

**Organize** (sidebar, key `o`) sorts a whole drive, or one folder of it, into a few big folders inside a new folder called **Sorted**. It takes three steps:

1. **Which drive?** Pick one of the drives or folders in your Library. Each shows how many files it has. *Only one folder of it…* narrows it to a single folder, such as Downloads.
2. **How do you want it sorted?**
   - **By type**: Pictures, Videos, Music, Documents, Archives, Code, Programs, Other.
   - **By date**: a folder for each year and month (`2024/03 March`), or just years.
   - **By tag**: a folder for each tag (all tags, or the ones you pick; first pick wins).
   - **My groups**: your own folders. Each group is a name, a picture and *what goes in*: kinds of files, tags, words in the name, or file endings. Ready-made groups (Photos & videos, Music, Papers, School) are one tap away. Your groups are saved.
3. **Look, then tidy up.** Every folder is shown with how many files it gets, how big they are and a few names, plus a *before → after* example. Nothing moves until you press **Tidy up**.

It is made to be hard to get wrong:

- **Nothing is overwritten.** Files keep their names. If a name is taken, the file gets a number: `photo (2).jpg`.
- **Albums stay together.** By default each file keeps its folder inside its group: `Sorted/Pictures/Holiday 2019/IMG_0001.jpg`. A top folder that only repeats the group (`Videos/…` going into Videos, `Photos/…` into Pictures) is not doubled. Turn this off under *More options* to put everything in one folder per group.
- **Programs and projects stay whole.** A folder that looks like an installed program (an `.exe` with its `.dll`s), a code project (`package.json`, `Cargo.toml`, `.git`, …) or a package (`.app`, `.photoslibrary`, …) is left as it is, so it keeps working. So are hidden and system files, and downloads that are not finished yet. The preview lists what stays and why.
- **Folders the files leave empty are tidied away**, only those. A folder that still holds anything, or was empty already, stays.
- **One click puts it all back.** The result screen has **Undo**, and so has History: every file returns to where it was, and the folders Organize made are removed again.
- **Crash safe.** Every few hundred files, the moves about to happen are written down first and confirmed after. If the app or the computer stops part-way, Arkiv repairs the catalog the next time it opens, and Undo still works for everything that moved.
- **Fast.** 50,000 files take about 0.2 s to preview and a few seconds to sort or undo on an SSD (same drive: files are renamed, never copied).

## Transfer: copy lots of files between drives

**Transfer** (sidebar, key `7`) copies a whole drive, folders or files to another place. For example, it can move a 1 TB USB SSD onto a notebook's own SSD. Drives that are plugged in are offered with one click, even if they aren't cataloged; the system drive isn't, since it's where you copy *to*. You can type or paste the destination path, or use your home folder. On Drives, the ⇄ button on a connected drive opens Transfer with that drive filled in. It is built for terabytes:

- **Before you start**, it shows how many files there are and how big they are, what's already copied, what's left, whether it fits, and a rough time estimate.
- **While it runs**, it shows the speed, time left and the current file, and the sidebar shows the percentage. You can keep using Arkiv in the meantime. The computer is kept from sleeping (the screen may still turn off). Several files are copied at once; tick the hard-disk option to copy one at a time.
- **It survives crashes.** A half-written line left in the log by a crash is ignored, and the next entry starts on a new line.
- **Every copy is checked.** Each file is hashed (BLAKE3) as it is written, flushed to disk, read back and compared before it gets its real name. Folders, empty folders and modification dates are kept.
- **Stop it any time, and start again later.** Each finished file is recorded in `.arkiv-transfer.log` in the destination folder. Running the same transfer again skips those files without reading them, so a transfer that was stopped, unplugged or cut off by a crash continues where it left off. A half-written file is never left behind.
- **Nothing is overwritten.** A file that is already there with the same name and size (copied with Explorer or Finder, say) is compared byte for byte. If it matches, it counts as done. A *different* file with the same name is either left alone (and listed) or kept next to the new copy as `name (2).ext`.
- **Check all copies** re-reads every copy and compares it with the hash recorded when it was copied. Do this before wiping the original drive; once it's clean, Transfer links straight to wiping it from Drives. For a real end-to-end check, run it after unplugging and reconnecting the destination, or after a restart, so the files are read from disk rather than memory.
- Files that fail (a bad spot on the drive, a name this system doesn't allow) are listed with the reason. Starting again retries them.

The originals are never changed. Step 2 of **Empty and wipe a drive** uses the same engine.

## Empty and wipe a drive (even the one Arkiv runs from)

Arkiv can't wipe the drive it runs from: the program and its catalog would be destroyed while in use. So Drives › **Empty and wipe…** (the flame button on a drive, or the link under "Arkiv is running portably") guides you through four steps:

1. **Run Arkiv from this computer.** Arkiv copies itself and its catalog to a folder you pick (it creates `Arkiv` there), as a portable copy. Then *Switch to the copy now* starts the copy and closes the one on the drive.
2. **Copy the drive's files to this computer.** You pick a place and see the size and free space first. This step uses Transfer (below), so every file is checked, and a stopped copy continues where it left off. Files that fail can be retried, or left behind on purpose. Or choose *I don't need the files*.
3. **Wipe the drive.** Everything on it is shredded (1 or 3 passes). You can also overwrite the free space, which reaches blocks from files deleted earlier and is recommended for SSDs and USB sticks. Type the drive's name to confirm. Arkiv refuses while it still runs from that drive, and it never wipes the system drive or a drive holding your user folder.
4. **Put Arkiv back.** Arkiv copies itself and the catalog to `Arkiv` on the drive, then *Switch to Arkiv on the drive*. Optionally, the copy on this computer is removed: only what Arkiv put there, and its catalog is shredded.

The guide remembers where you are, so after Arkiv restarts as the copy, Drives shows **Continue**. Every copy Arkiv makes carries an `arkiv-copy.json` manifest. Removing a copy deletes only the items listed in it.

For a guaranteed-clean SSD, the drive maker's *secure erase* tool also reaches spare blocks that no program can.

## Where Arkiv Stores Its Data

| Mode | Location |
| :--- | :--- |
| Installed (default) | Windows: `%APPDATA%\Arkiv` · macOS: `~/Library/Application Support/Arkiv` · Linux: `~/.local/share/arkiv` |
| Portable | A `data` folder next to the app: next to `arkiv.exe`, next to `Arkiv.app` (macOS) or next to the `.AppImage` file (Linux). Enabled from Settings, or by placing an empty `portable.txt` there (ideal for USB sticks). |
| Custom | Any folder chosen in Settings › Storage. |

Inside the data folder:

- `arkiv_catalog.db` – the catalog (volumes, folders, file index, tags, undo history) as a SQLite database, optionally encrypted. Each change is committed in a transaction as it happens; if the file is ever unreadable it is renamed to `arkiv_catalog.corrupt-<time>.db` instead of being discarded. Catalogs from earlier versions are upgraded in place on first start. (`-wal`/`-shm` files beside it are SQLite's journal and are encrypted too.)
- `arkiv_store.migrated.json` – only present if you upgraded from an older version: the previous JSON catalog, kept after import. It is **unencrypted**, so enabling encryption securely deletes it.
- `arkiv_config.json` – settings.
- `thumbs/` – small preview pictures, kept so lists show them at once. With catalog encryption on, none are kept.
- `trash/` – fallback safe trash. Normally trashed files go to a hidden `.arkiv_trash` folder on the **same drive** (fast, no copying); it is skipped by scans. Restore from **History**.

### Using Arkiv on a USB stick or external SSD

1. Copy the app to the drive (Windows: `arkiv.exe`; macOS: `Arkiv.app`; Linux: the `.AppImage`) and put an empty `portable.txt` next to it, or turn on *Portable mode* in Settings › Storage. Catalog, settings and thumbnails then live in a `data` folder beside the app; nothing is left on the computer.
2. Plug the drive into any computer and start Arkiv from it. The sidebar shows **Portable** and where it runs from.
3. Before removing the drive, click **Unplug** (sidebar) or **Prepare to unplug** (Drives). Arkiv writes everything into `arkiv_catalog.db`, closes it (no `-wal`/`-shm` files left behind) and shows *Safe to unplug*. Quitting the app does the same.

**Drives that move between computers.** When you catalog a folder on an external drive, Arkiv writes a small hidden file, `.arkiv-volume`, at the root of that drive. Wherever the drive shows up next (`E:` today, `F:` tomorrow, `/Volumes/SSD 1`, another computer), Arkiv recognises it, moves its catalog to the new location and keeps tags and history; no rescan and no duplicates. Unplugged drives stay in the catalog: the **Drives** page shows when each was last seen, and you can still browse, search and tag them. Deleting `.arkiv-volume` is harmless: the drive is then matched by its path, as before. Arkiv never writes it to the system drive (`C:\`, `/`).

**macOS:** if you open Arkiv straight from a download, macOS may run it from a temporary read-only copy, so portable data can't be saved. Arkiv says so; move `Arkiv.app` to another folder (or onto your drive) with Finder and open it again.

### Path conventions
- **Move** destinations are relative to the file's volume (drive or registered folder), e.g. `Documents/Projects`.
- **Organize** destinations are relative to the scanned root folder (e.g. `organized` → `<root>/organized/Images/...`). Absolute paths are used as-is.
- **Create archive**: a relative output name is placed next to the selected files; `.arkiv` is added when no extension is given.

---

### Encryption at rest

Settings › Storage › **Catalog encryption** turns it on, changes the passphrase, locks the catalog, or removes encryption.

- **What is protected:** the catalog database and its journal: every file name, path, tag, hash and the undo history. Cipher: SQLCipher 4 (AES-256-CBC, HMAC-SHA512 per page, PBKDF2-HMAC-SHA512 with 256,000 rounds, random per-database salt). While locked, the app shows a lock screen and the backend refuses to read or change anything.
- **What is not:** your files themselves and the settings file. (Preview pictures are not kept on disk while encryption is on.) Use *Create archive* with a password for file contents.
- **Passphrase:** at least 8 characters. It is **not recoverable**: if it is lost the catalog cannot be opened (your files are untouched and can be scanned again into a new catalog). It is never written to disk; a locked or closed app holds no key.
- **Enabling** rewrites the catalog into a new file, verifies it, swaps it in, overwrites the old file with zeros and removes it, and does the same for leftover plaintext copies. Overwriting is best effort: SSDs and journaling or snapshotting file systems can keep old blocks, so for strong guarantees also use full-disk encryption (BitLocker, FileVault, LUKS).
- **Portable/USB mode** works unchanged: the encrypted database travels with the data folder.

## Testing

```bash
npm test                   # Frontend unit/component tests (Vitest)
cargo test --workspace     # Rust engine + CLI tests
# Optional load tests (300,000-file synthetic catalog; organizing 50,000 real files):
cargo test --release -p arkiv-core --test perf -- --ignored --nocapture
npm run lint               # TypeScript type check
npm run build              # Frontend production build
```

---

## Local Development

### Run the Web Frontend (Browser Mode)
```bash
npm run dev
```
Open `http://localhost:3000` in Chrome/Edge to test with the Browser File System Access API.

### Run the Native Desktop Application in Dev Mode
```bash
npm run tauri:dev
```
This automatically starts the Vite dev server and launches the native Tauri desktop window with hot reloading.

---

## Troubleshooting

### Error: `Missing script: "tauri:build"`
- Run `npm install` to ensure all dependencies from `package.json` are installed.
- Ensure you have the `tauri:build` script in `package.json` (`"tauri:build": "tauri build"`).

### Error: `Found version mismatched Tauri packages`
- The `@tauri-apps/api` npm package and the `tauri` Rust crate must share the same major/minor version. Run `npm install @tauri-apps/api@latest` and `cargo update -p tauri`.

### Error: `current package believes it's in a workspace when it's not`
- This occurred when the root `Cargo.toml` did not have `src-tauri` in its workspace members.
- The root `Cargo.toml` is configured with:
  ```toml
  [workspace]
  members = [
      "crates/arkiv-core",
      "crates/arkiv-cli",
      "src-tauri",
  ]
  resolver = "2"
  ```
  This allows Cargo and Tauri to recognize `src-tauri` as a first-class member of the root workspace.

### Error: `link.exe not found` or MSVC linker errors
- Install the **C++ build tools** via Visual Studio Installer with the **Desktop development with C++** workload.
- Ensure your default Rust toolchain is set to MSVC:
  ```powershell
  rustup default stable-x86_64-pc-windows-msvc
  ```

---

### The window looks plain, empty or has wrong colors

Arkiv draws its window with the web viewer that belongs to your system, so keep that up to date:

- **Windows:** Microsoft Edge WebView2 Runtime (updates itself when the PC is online).
- **macOS:** macOS and Safari updates in System Settings.
- **Linux:** the WebKitGTK 4.1 package. If the window stays empty, start Arkiv with `WEBKIT_DISABLE_DMABUF_RENDERER=1` (done automatically with NVIDIA's own driver).

## License
MIT
