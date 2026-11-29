# Arkiv — Development Skill & Coding Guidelines

## 1. Principles & Identity
- Deliver tangible, real-world utility in every feature.
- **Zero Mock / Zero Simulated Policy:** Never hardcode dummy lists or fake data generators. Use real user-picked directories, IndexedDB/LocalStorage, or Tauri IPC.
- **No Vanity Elements:** Keep the user interface clean, minimal, and functional. Avoid informational banners or promotional badges in the UI.

---

## 2. Technical Stack & Conventions

### Frontend
- **Framework:** React 19 + TypeScript + Vite.
- **Styling:** Tailwind CSS (configured with clean utilities and dark mode theme classes).
- **Icons:** Always use `lucide-react`. Do not write raw inline SVGs.
- **Animation:** Use `motion` (`motion/react`) for smooth transitions (e.g. modals, drawer slides, accordion toggles).
- **Theme Support:** Support both Dark (`bg-neutral-950 text-neutral-100`) and Light (`bg-neutral-50 text-neutral-900`) palettes using Tailwind and `ThemeContext`.

### API & File System Integration (`src/api.ts`)
- Use the `invoke` wrapper to handle desktop Tauri IPC calls when running in the native runtime.
- For web/browser fallback:
  - Implement real file reading and scanning using `window.showDirectoryPicker()` or HTML5 directory inputs.
  - Persist metadata (roots, drives, files, tags, batches) using `localStorage`.
  - Maintain data consistency and provide clear error handling when directory permissions are denied.

---

## 3. Specific Domain Rules

### Tag Management
- Always check that a category has zero child tags before permitting deletion:
  ```ts
  const tagsInCategory = tags.filter((t) => (t.category || "") === categoryName);
  if (tagsInCategory.length > 0) {
    throw new Error(`Cannot delete category "${categoryName}" because it contains ${tagsInCategory.length} tag(s).`);
  }
  ```
- Support large tag volumes (thousands of tags) via virtualized or paginated lists, real-time search, and batch selection tools.

### Catalog Access (Rust)
- The file index is **in SQLite only**. `s.files` (`FileTable`) methods run SQL: `get(id)` / `get_many(ids)` return owned rows; `select(cond, args)` / `ids_where(cond, args)` take a SQL condition on `files.*`; `for_each` streams every row without loading the catalog. Never collect the whole catalog (`all()`) outside tests and exports.
- Change rows through `get_mut(id)` (a guard: bind it `mut`, it writes back on drop and only if something changed), `push`, `replace`, `update_ids`, `remove_ids`. Do not change a row's `id` through the guard.
- Everything inside one `with_store_mut` closure is **one transaction**, committed when it returns and rolled back as a whole on any error. Keep closures short (chunk long merges, as `scan.rs` does) and never call `with_store` / `with_store_mut` from inside one (it would wait on itself).
- Queries that touch many rows belong in SQL using the indexes (`files_volume_parent`, `files_size`, `files_hash`, `files_stats`, `file_tags_tag`). For case-insensitive text use the `contains_ci` / `ulower` SQL functions (Unicode-correct), not `LIKE` / `lower()`.
- Keep `crates/arkiv-core/tests/perf.rs` (300k files, includes a fresh-process memory check) as the gate for catalog changes.

### Folder Comparison
- Normalize paths before diffing (handle Windows backslashes `\` and Unix slashes `/`).
- Compare relative paths from the respective root folders to detect `identical`, `modified`, `only_in_a`, and `only_in_b`.

---

## 4. Verification Workflow
Before completing tasks:
1. Run `lint_applet` (`npm run lint` / `tsc --noEmit`) to verify zero TypeScript or syntax errors.
2. Run `npm test` (Vitest) and `cargo test -p arkiv-core -p arkiv-cli`.
3. Run `compile_applet` (`npm run build`) to ensure successful Vite bundling.
4. Keep documentation (`docs/instruction.md`, `docs/STATE.md`, `docs/Skill.md`) up to date with any architectural changes.
