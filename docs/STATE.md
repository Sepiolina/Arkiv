# Arkiv — Project State & Roadmap

**Current Version:** `v0.2.0`  
**Last Updated:** September 2026  
**Status:** Production Ready / Active Development

---

## 1. Current State of Modules

| Module | Status | Real Implementation Details |
| :--- | :--- | :--- |
| **Browse** (`/pages/Browse.tsx`) | Complete | File listing with search, kind filter, tag filter, missing-file filter, multi-selection, and bulk tagging modal. |
| **Duplicates** (`/pages/Duplicates.tsx`) | Complete | Real grouping of duplicate files based on content hash or size match from catalog records. Supports multi-selection and safe trashing. |
| **Compare** (`/pages/Compare.tsx`) | Complete | Dual folder comparison (Folder A vs Folder B). Supports Native OS directory picker (`showDirectoryPicker`), Catalog roots picker modal, relative path normalization, and set-based status classification (`identical`, `modified`, `only_in_a`, `only_in_b`). Zero mock paths. |
| **Settings** (`/pages/Settings.tsx`) | Complete | Real roots manager, drive mount center with native OS picker, archive packager, organize planner, safe trash batch tracker with undo, and full database JSON export/import. |
| **Tag Manager** (`TagManagerModal.tsx`) | Complete | Categorized tags (e.g., `Artists`, `Work`, `Personal`, `Archive`), custom color picker, bulk tag selection & reassignment, safety guard preventing category deletion while child tags exist. |
| **Theme Engine** (`ThemeContext.tsx`) | Complete | Dark mode (default) and Light mode toggle accessible from both Sidebar and Settings, persisted in `localStorage`. |
| **API Bridge** (`src/api.ts`) | Complete | Transparent IPC handler that routes to Tauri in desktop mode or real Web File System Access API + persistent storage in browser environments. All mock arrays removed. |

---

## 2. Recent Key Milestones (v0.2.0)

1. **Folder Selection & Compare Rebuild:**
   - Added direct **"Browse PC"** buttons leveraging the browser's Native File System Access API.
   - Built a comprehensive **"From Catalog" Modal** displaying indexed roots and discovered folders.
   - Replaced all mock diffs with set-based comparison against indexed catalog files.
2. **Elimination of Mock / Simulated Data:**
   - Removed all hardcoded demo folders (`data/organized/by_kind`, `data/organized/by_date`, etc.).
   - Removed dummy hash generators; diff engine uses real file sizes, timestamps, and hashes.
   - Replaced in-memory mock batches with persistent `localStorage` (`arkiv_batches`).
3. **Tag Categorization & Bulk Editing:**
   - Added category management with color coding.
   - Enforced rule: Cannot delete a category until all tags within it are deleted or reassigned.
   - Built bulk selection and movement of tags to handle thousands of tags efficiently.
4. **Theme Toggle System:**
   - Fixed and tested dynamic theme switching (`dark` and `light`) with seamless Tailwind color adaptation.

---

## 3. Upcoming Roadmap

- [x] **Background Indexing & Live Progress:** Directory crawling and indexing with live progress reporting (scanned counts, total bytes, phases, and active file paths).
- [x] **Export Comparison Reports:** Dual-folder diff results exportable directly to CSV, JSON, and styled printable HTML reports.
- [x] **Extended Multi-Tier Auto-Organize:** Added `BySize` tiered organization alongside `ByKind`, `ByDate`, and `ByExt`, backed by full file path tracking and batch undo restoration.
- [ ] **Advanced Rule-based Auto-Organize Chains:** User-configurable custom regex and metadata rule chains.
