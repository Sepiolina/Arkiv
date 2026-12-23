# Arkiv — Project Instructions & Architecture Guide

## 1. Overview
**Arkiv** is a cross-platform desktop and web file manager, cataloging, and deduplication tool built with **Tauri v2**, **Rust**, **React 19**, **TypeScript**, and **Tailwind CSS**. It provides fast, offline-first indexing, duplicate file detection, directory tree diffing, and tag categorization.

---

## 2. Core Guidelines & Constraints

### 2.1 No Mock or Simulated Data Policy
- **Absolute Rule:** Never introduce mock, simulated, or placeholder dummy data.
- **File System:** All folder and file operations must operate on real directories:
  - In desktop mode: via Tauri IPC commands (`tauriInvoke`).
  - In browser/preview mode: via the **File System Access API** (`window.showDirectoryPicker()`) or HTML5 `<input type="file" webkitdirectory />`.
- **Persistent Storage:** Catalog records, storage drives, tags, categories, batches, and configuration must persist in local storage (`localStorage`) or SQLite/Tauri backend.

### 2.2 UI & Scope Discipline
- **No Vanity Badges or Promotional Elements:**
  - Do not create UI buttons, modals, banners, or status badges that merely describe the tech stack (e.g., avoid "100% verified", "BLAKE3 engine verified", etc.).
  - All technical instructions, compile steps, and notes live strictly in documentation files (`docs/*.md`, `README.md`).
- **Functional Utility First:**
  - Every UI element must provide tangible operational value (filtering, tagging, scanning, moving, diffing, backing up).

### 2.3 Tag Categorization Rules
- Tags can belong to user-defined categories (e.g., `Artists`, `Work`, `Personal`, `Archive`).
- **Constraint:** A category **cannot** be deleted if it still contains tags. Users must delete or reassign all child tags before the category can be removed.
- High-volume tag management: Tag manager modal supports searching, filtering, batch selecting, and batch moving hundreds/thousands of tags efficiently.

---

## 3. Project Structure

```
├── docs/                     # Project documentation & guidelines
│   ├── instruction.md        # Architecture, guidelines, and commands
│   ├── STATE.md              # Current project state, version, and roadmap
│   └── Skill.md              # Development conventions and skill rules
├── src/
│   ├── api.ts                # Unified API bridge (Tauri IPC + Browser FS fallback)
│   ├── types.ts              # TypeScript domain types and data models
│   ├── App.tsx               # Main application shell with navigation tabs
│   ├── main.tsx              # Application entry point
│   ├── index.css             # Tailwind imports & theme styling variables
│   ├── format.ts             # Byte and date formatting utilities
│   ├── context/
│   │   └── ThemeContext.tsx  # Dark/Light mode state and DOM class sync
│   ├── health.ts             # Catalog health monitor & useHealth() hook
│   ├── lazyWithRetry.ts      # Retry helper for lazily loaded page chunks
│   ├── vaultAutoLock.tsx     # Idle auto-lock helper for encrypted vaults
│   ├── components/
│   │   ├── Sidebar.tsx       # Navigation sidebar with theme toggle and version badge
│   │   ├── StatusBar.tsx     # Bottom bar: catalog health, job progress/ETA, messages
│   │   ├── HealthBanner.tsx  # Top alert banner for catalog open/save errors
│   │   ├── ErrorBoundary.tsx # App & per-page crash recovery boundary
│   │   ├── ErrorState.tsx    # Inline/full error view with retry and copy details
│   │   ├── Skeleton.tsx      # Shimmer skeleton placeholders & TopProgress bar
│   │   ├── DuplicatesInspector.tsx   # Side preview & copy-diff panel for duplicate sets
│   │   ├── DuplicatesFoldersPanel.tsx # Folder/subtree & multi-drive duplicate cleanup rules
│   │   ├── DuplicatesReviewModal.tsx  # Pre-trash review with folder breakdown & tag preservation
│   │   └── TagManagerModal.tsx # Tag categorization & bulk management modal
│   │   # (plus FileTable, InspectorPanel, OrganizeModal, RulesEditor, ... see src/components)
│   └── pages/
│       ├── Browse.tsx        # File catalog browser with filters, sort, and tagger
│       ├── Duplicates.tsx    # Duplicate detector grouped by content/size
│       ├── Compare.tsx       # Set-based dual folder diff & comparison tool
│       ├── Tags.tsx / Search.tsx / Stats.tsx
│       └── Settings.tsx      # Roots, Drive mounting, Archiving, Organizing, Trash
├── src-tauri/                # Tauri backend configuration & Rust crate
├── crates/                   # Rust backend crates (arkiv-core, arkiv-cli)
├── public/                   # Static assets
├── package.json              # NPM dependencies & scripts (Current: v0.2.0)
└── vite.config.ts            # Vite build configuration
```

---

## 4. Development & Build Commands

- **Development Server:**
  ```bash
  npm run dev
  ```
  Runs Vite dev server on port 3000 (`http://localhost:3000`).

- **Tests:**
  ```bash
  npm test                 # Vitest (frontend)
  cargo test -p arkiv-core -p arkiv-cli   # Rust engine + CLI
  npm run test:all         # lint + frontend + full workspace Rust tests
  ```

- **TypeScript Verification & Lint:**
  ```bash
  npm run lint
  # Executes: tsc --noEmit
  ```

- **Production Build:**
  ```bash
  npm run build
  # Executes: vite build
  ```

---

## 5. Where data lives

- **Desktop (Tauri):** the Rust catalog (`arkiv_catalog.db`, SQLite, optionally encrypted with a passphrase) in the data folder is the source of truth (see README › Where Arkiv Stores Its Data). Backend panic logs are written to `arkiv-errors.log` (rotated to `arkiv-errors.old.log` above 512 KB) in the same data folder. The `localStorage` keys below are **browser-preview mode only**; only `arkiv_theme` and `arkiv_sidebar_collapsed` are also used on desktop.
- **Locked catalog:** if the catalog is encrypted, the UI mounts only after `CatalogGate` sees it unlocked. Never call catalog commands before that; the core ignores them while locked.
- **Content hash:** always BLAKE3 (`compute_file_blake3` in `arkiv-core`).
- **Organize rule chains:** two engines that must agree: `crates/arkiv-core/src/rules.rs` (desktop) and `src/rules.ts` (browser preview). Change both together and keep their mirrored tests in sync. Saved chains live in `Config.ruleChains`.
- **Pages and workflows:** Library (Browse), Search, Tags · Clean up (Duplicates + Stats), Compare · Drives, History · Settings. Keys 1–8 follow the sidebar (`PAGE_KEYS` in `App.tsx`, `NAV_GROUPS` in `Sidebar.tsx`). Drive and folder management lives on Drives, undo on History; Settings holds settings only.
- **Portable:** drives are identified by `.arkiv-volume` (see README › Using Arkiv on a USB stick). Call `reconcile_volumes()` before resolving a drive by path; never write the marker to the OS drive.
- **Catalog access:** the file index lives only in SQLite (`FileTable`, `crates/arkiv-core/src/table.rs`); drives, roots, tags, batches and the undo log are kept in memory. Every `with_store_mut` is one transaction, committed when it returns. See `docs/Skill.md` › Catalog Access.
- **Versions:** `package.json`, `tauri.conf.json`, `src-tauri/Cargo.toml` and both crates must match (enforced by `src/project.test.ts`).

### Browser-preview storage keys
- `arkiv_files`: Array of cataloged `FileRow` records.
- `arkiv_roots`: Array of cataloged `Root` directories.
- `arkiv_drives`: Array of mounted `DriveInfo` volumes.
- `arkiv_tags`: Array of `Tag` entities with name, category, and color.
- `arkiv_tag_categories`: Array of user-defined category strings.
- `arkiv_batches`: History of file operations (organize, trash) for undo actions.
- `arkiv_config`: User settings and preference flags.
- `arkiv_theme`: Active theme string (`"dark"` | `"light"`).
- `arkiv_sidebar_collapsed`: Sidebar collapsed state.
