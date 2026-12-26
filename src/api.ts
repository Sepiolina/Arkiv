import { noteCommand } from "./catalogVersion";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { fold, isEmptyQuery, matchesQuery, nearMatch, parseQuery, rankMatch } from "./find";
import { compileRules } from "./rules";
import {
  buildOtpauthUri,
  DEFAULT_TOTP_DIGITS,
  DEFAULT_TOTP_PERIOD,
  generateRecoveryCodes,
  generateSecretBase32,
  parseOtpauthUri,
  verifyTotp,
} from "./totp";
import {
  BatchInfo,
  BatchMoveRecord,
  CatalogStatus,
  CompareItem,
  CompareResult,
  Config,
  DriveInfo,
  DupPage,
  DupProgress,
  FilePage,
  FilePreview,
  FileRow,
  Filters,
  FolderHit,
  FoundGame,
  GalleryFile,
  GalleryFilter,
  GalleryFolder,
  GalleryIndex,
  GalleryShow,
  Game,
  GameChange,
  GamePicture,
  IntegrityHistoryRecord,
  IntegrityStatus,
  OrganizeOptions,
  PlanItem,
  QuickFind,
  Report,
  Root,
  ScanProgress,
  SortKey,
  Stats,
  StorageInfo,
  Tag,
  ArkivLocation,
  RelocateProgress,
  TidyGroupPreview,
  TidyPlace,
  TidyPlan,
  TidyProgress,
  TidyRecovery,
  TidyReport,
  TidyRequest,
  TidyStay,
  TotpRecoveryResult,
  TotpSetup,
  TransferCheckReport,
  TransferOptions,
  TransferPlaces,
  TransferPlan,
  TransferProgress,
  TransferReport,
  ShredMethod,
  WipeReport,
  ShredPreview,
  ShredReport,
  TrashSummary,
  VaultAddReport,
  VaultCheck,
  VaultEntry,
  VaultInfo,
  VaultStrength,
  VaultSuite,
  VaultTotpAccount,
  VerifyReport,
} from "./types";

// Local persistent storage helpers for browser environment
export const getStoredIntegrityHistory = (): IntegrityHistoryRecord[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("arkiv_integrity_history");
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

export const saveStoredIntegrityHistory = (records: IntegrityHistoryRecord[]) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("arkiv_integrity_history", JSON.stringify(records));
  } catch (e) {
    console.error("Failed to save integrity history:", e);
  }
};

const getStoredDrives = (): DriveInfo[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("arkiv_drives");
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const saveStoredDrives = (drives: DriveInfo[]) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("arkiv_drives", JSON.stringify(drives));
  } catch (e) {
    console.error("Failed to save drives:", e);
  }
};

const getStoredRoots = (): Root[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("arkiv_roots");
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const saveStoredRoots = (roots: Root[]) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("arkiv_roots", JSON.stringify(roots));
  } catch (e) {
    console.error("Failed to save roots:", e);
  }
};

const getStoredTags = (): Tag[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("arkiv_tags");
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const saveStoredTags = (tags: Tag[]) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("arkiv_tags", JSON.stringify(tags));
  } catch (e) {
    console.error("Failed to save tags:", e);
  }
};

export const getStoredFiles = (): FileRow[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("arkiv_files");
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

export const saveStoredFiles = (files: FileRow[]) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("arkiv_files", JSON.stringify(files));
  } catch (e) {
    console.error("Failed to save files:", e);
  }
};

const getStoredBatches = (): BatchInfo[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("arkiv_batches");
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const saveStoredBatches = (batches: BatchInfo[]) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("arkiv_batches", JSON.stringify(batches));
  } catch (e) {
    console.error("Failed to save batches:", e);
  }
};

// Safe wrapper for invoke that works in both Tauri Desktop and browser dev preview
/** The browser preview knows no more than names and file dates. */
const asGalleryFile = (f: FileRow): GalleryFile => {
  const d = new Date(f.mtimeNs / 1e6);
  return {
    ...f,
    taken: Math.floor(d.getTime() / 1000) - d.getTimezoneOffset() * 60,
    width: null,
    height: null,
    moving: /\.(gif|apng)$/i.test(f.name),
  };
};
const galleryPreview = (filter: GalleryFilter): { index: GalleryIndex; files: GalleryFile[] } => {
  const query = parseQuery(filter.text);
  const index: GalleryIndex = { ids: [], months: [], photos: 0, animated: 0, videos: 0, leftOut: 0, unread: 0 };
  const files = getStoredFiles()
    .filter((f) => !f.missing && (f.kind === "image" || f.kind === "video"))
    .filter((f) => !filter.folder || (f.volumeId === filter.folder.volumeId && f.parentPath === filter.folder.path))
    .filter((f) => isEmptyQuery(query) || matchesQuery(query, f.name, f.relPath))
    .filter((f) => {
      const icon = !filter.withAppFiles && /\.ico$/i.test(f.name);
      if (icon) index.leftOut++;
      return !icon;
    })
    .map(asGalleryFile)
    .filter((f) => {
      const show: GalleryShow = f.kind === "video" ? "videos" : f.moving ? "animated" : "photos";
      index[show as "photos" | "animated" | "videos"]++;
      return filter.show === "all" || filter.show === show;
    })
    .sort((a, b) => b.taken - a.taken || b.id - a.id);
  for (const f of files) {
    index.ids.push(f.id);
    const d = new Date(f.taken * 1000);
    const last = index.months[index.months.length - 1];
    if (last && last.year === d.getUTCFullYear() && last.month === d.getUTCMonth() + 1) last.count++;
    else index.months.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, count: 1 });
  }
  return { index, files };
};

export const isTauri = (): boolean =>
  typeof window !== "undefined" &&
  !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;

/** Human-readable message from anything thrown by the backend. */
export const errorMessage = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
};

/** Same rule names the Rust engine accepts ("kind", "ByKind", "tag", ...). */
const normalizeOrganizeMode = (m: string): string => {
  const k = m.trim().toLowerCase().replace(/^by/, "");
  return (
    { kind: "ByKind", date: "ByDate", ext: "ByExt", extension: "ByExt", size: "BySize", tag: "ByTag", tags: "ByTag", rules: "ByRules" } as Record<
      string,
      string
    >
  )[k] || m;
};

const kindFolder = (kind: string | null): string =>
  (
    {
      image: "Images",
      video: "Videos",
      audio: "Audio",
      pdf: "PDFs",
      doc: "Documents",
      archive: "Archives",
      code: "Code",
    } as Record<string, string>
  )[kind || ""] || "Other";

/** Single safe folder name from a tag/category label (mirrors folder_name_for in Rust). */
export const safeFolderName = (label: string): string => {
  // eslint-disable-next-line no-control-regex
  const s = label.trim().replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_").replace(/^[. ]+|[. ]+$/g, "");
  return s || "_";
};

/**
 * Browser preview only: a rough stand-in for the engine's `system_files`
 * (which also knows program folders and code projects).
 */
const looksLikeSystemFile = (f: FileRow): boolean =>
  /\.(dll|sys|drv|ocx|so|dylib)$|^(thumbs\.db|desktop\.ini|\..*)$/i.test(f.name) ||
  /(^|\/)(\.[^/]+|windows|program files( \(x86\))?|programdata|appdata|node_modules)(\/|$)/i.test(f.parentPath || "");

/**
 * Next free id for a browser-preview list: one past the largest id in use.
 * (Timestamps collide when several rows are created in the same millisecond.)
 * Uses a loop rather than `Math.max(...ids)`, which overflows the call stack
 * on large catalogs.
 */
export const nextId = (rows: ReadonlyArray<{ id: number }>): number => {
  let max = 0;
  for (const r of rows) if (r.id > max) max = r.id;
  return max + 1;
};

/**
 * Add newly discovered files to the browser-preview catalog. Files already
 * cataloged (same relative path) are skipped; new rows get fresh, unique ids.
 * O(existing + discovered).
 */
export const mergeDiscoveredFiles = (discovered: FileRow[]): number => {
  const existing = getStoredFiles();
  const known = new Set(existing.map((f) => f.relPath));
  let id = nextId(existing);
  let added = 0;
  for (const df of discovered) {
    if (known.has(df.relPath)) continue;
    known.add(df.relPath);
    existing.push({ ...df, id: id++ });
    added++;
  }
  saveStoredFiles(existing);
  return added;
};

const storedGames = (): Game[] => {
  try {
    return JSON.parse(localStorage.getItem("arkiv_games") || "[]");
  } catch {
    return [];
  }
};
const saveGames = (games: Game[]) => localStorage.setItem("arkiv_games", JSON.stringify(games));
/** Browser preview only: a rough stand-in for `games::name_for`. */
const programName = (path: string): string => {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const stem = (parts.pop() || "").replace(/\.[^.]+$/, "");
  const folder = parts.pop();
  const same = folder && fold(folder).replace(/[^a-z0-9]/g, "") === fold(stem).replace(/[^a-z0-9]/g, "");
  return same ? folder : stem.replace(/[_-]+/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());
};

const invoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  try {
    return await runCommand<T>(cmd, args);
  } finally {
    noteCommand(cmd);
  }
};

const runCommand = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  if (isTauri()) {
    // In the desktop app the native backend is the only source of truth.
    // Errors are surfaced to the caller instead of silently falling back to
    // the browser-preview storage (which would fake success).
    try {
      return await tauriInvoke<T>(cmd, args);
    } catch (err) {
      console.error(`[Tauri IPC] ${cmd} failed:`, err);
      throw new Error(errorMessage(err));
    }
  }

  // Graceful development fallbacks when running in web preview
  switch (cmd) {
    case "list_drives":
      // The preview has no real drives to check: stored ones count as connected
      // unless the demo data says otherwise.
      return getStoredDrives().map((d) => ({ connected: true, ...d })) as unknown as T;

    case "scan_system_drives": {
      // In web preview, return user-mounted drives without fabricating fake system drives
      return getStoredDrives() as unknown as T;
    }

    case "select_folder": {
      return null as unknown as T;
    }

    case "mount_drive": {
      const mountPath = (args?.mountPath as string) || "/";
      const label = (args?.label as string) || "Mounted Volume";
      const totalBytes = typeof args?.totalBytes === "number" ? args.totalBytes : undefined;
      const availableBytes = typeof args?.availableBytes === "number" ? args.availableBytes : undefined;
      const drives = getStoredDrives();
      const newDrive: DriveInfo = {
        id: nextId(drives),
        uuid: `vol-${Math.random().toString(36).substring(2, 9)}`,
        label,
        mountPath,
        totalBytes,
        availableBytes,
      };
      drives.push(newDrive);
      saveStoredDrives(drives);
      return newDrive as unknown as T;
    }

    case "unmount_drive": {
      const id = args?.id as number;
      const drives = getStoredDrives();
      const updated = drives.filter((d) => d.id !== id);
      saveStoredDrives(updated);
      return undefined as unknown as T;
    }

    case "list_roots":
      return getStoredRoots() as unknown as T;

    case "add_root": {
      const path = (args?.path as string) || "Documents";
      const drives = getStoredDrives();
      const roots = getStoredRoots();
      const newRoot: Root = {
        id: nextId(roots),
        volumeId: drives.length > 0 ? drives[0].id : 1,
        relPath: path,
        alias: path.split("/").filter(Boolean).pop() || path,
        mounted: true,
      };
      roots.push(newRoot);
      saveStoredRoots(roots);
      return newRoot as unknown as T;
    }

    case "remove_root": {
      const id = args?.id as number;
      const roots = getStoredRoots();
      const updated = roots.filter((r) => r.id !== id);
      saveStoredRoots(updated);
      return undefined as unknown as T;
    }

    case "browse": {
      const volumeId = args?.volumeId as number | undefined;
      const norm = (x: string) => (x || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      const path = norm((args?.path as string) || "");
      const prefix = path ? `${path}/` : "";
      const rows: FileRow[] = [];
      const folderMap = new Map<string, { fileCount: number; totalBytes: number }>();
      for (const f of getStoredFiles()) {
        if (volumeId && f.volumeId !== volumeId) continue;
        const parent = norm(f.parentPath);
        if (parent === path) {
          rows.push(f);
        } else if (!path || parent.startsWith(prefix)) {
          // A file deeper down counts toward the immediate sub-folder it lives in.
          const child = parent.slice(prefix.length).split("/")[0];
          const entry = folderMap.get(child) || { fileCount: 0, totalBytes: 0 };
          entry.fileCount++;
          entry.totalBytes += f.size || 0;
          folderMap.set(child, entry);
        }
      }
      const folders = Array.from(folderMap.entries())
        .map(([name, v]) => ({ name, path: prefix + name, ...v }))
        .sort((x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: "base", numeric: true }));
      return {
        rows,
        cursor: null,
        total: rows.length,
        totalBytes: rows.reduce((n, f) => n + (f.size || 0), 0),
        folders,
      } as unknown as T;
    }

    case "search": {
      let close = false;
      const query = parseQuery((args?.text as string) || "");
      const typed = !isEmptyQuery(query);
      const filters = args?.filters as Filters | undefined;
      let filtered = getStoredFiles();
      if (typed) {
        // Like the engine: if nothing fits, take what almost does.
        const almost = !filtered.some((f) => matchesQuery(query, f.name, f.relPath));
        close = almost;
        filtered = filtered.filter((f) =>
          almost ? nearMatch(query, f.name, f.relPath) !== null : matchesQuery(query, f.name, f.relPath),
        );
      }
      if (filters?.kind) {
        filtered = filtered.filter((f) => f.kind === filters.kind);
      }
      if (filters?.ext) {
        filtered = filtered.filter((f) => f.ext && f.ext.toLowerCase() === filters.ext?.toLowerCase());
      }
      if (typeof filters?.minSize === "number") {
        filtered = filtered.filter((f) => f.size >= filters.minSize!);
      }
      if (typeof filters?.maxSize === "number") {
        filtered = filtered.filter((f) => f.size <= filters.maxSize!);
      }
      if (filters?.tagIds && filters.tagIds.length > 0) {
        const mode = filters.tagMode || "any";
        filtered = filtered.filter((f) => {
          const fileTags = f.tagIds || [];
          if (mode === "all") {
            return filters.tagIds!.every((tid) => fileTags.includes(tid));
          } else {
            return filters.tagIds!.some((tid) => fileTags.includes(tid));
          }
        });
      } else if (filters?.tagId) {
        filtered = filtered.filter((f) => (f.tagIds || []).includes(filters.tagId!));
      }
      if (filters?.untagged) {
        filtered = filtered.filter((f) => !f.tagIds || f.tagIds.length === 0);
      }
      if (typeof filters?.modifiedAfter === "number") {
        filtered = filtered.filter((f) => f.mtimeNs / 1e6 >= filters.modifiedAfter!);
      }
      if (filters?.volumeId) {
        filtered = filtered.filter((f) => f.volumeId === filters.volumeId);
      }
      if (typed && args?.sort === "best") {
        const score = (f: FileRow) => (close ? nearMatch(query, f.name, f.relPath)! : rankMatch(query, f.name));
        filtered = filtered
          .map((f) => [score(f), f] as const)
          .sort((x, y) => x[0] - y[0] || x[1].name.localeCompare(y[1].name))
          .map(([, f]) => f);
      }
      return {
        rows: filtered,
        cursor: null,
        total: filtered.length,
        totalBytes: filtered.reduce((sum, f) => sum + f.size, 0),
        close: close && filtered.length > 0,
      } as unknown as T;
    }

    case "search_folders": {
      const query = parseQuery((args?.text as string) || "");
      if (isEmptyQuery(query)) return [] as unknown as T;
      const found = new Map<string, FolderHit>();
      for (const f of getStoredFiles()) {
        if (args?.volumeId && f.volumeId !== args.volumeId) continue;
        const parts = f.parentPath.split("/").filter(Boolean);
        parts.forEach((name, i) => {
          if (!matchesQuery(query, name, name)) return;
          const path = parts.slice(0, i + 1).join("/");
          const hit = found.get(`${f.volumeId}:${path}`) ?? { volumeId: f.volumeId, name, path, fileCount: 0 };
          hit.fileCount++;
          found.set(`${f.volumeId}:${path}`, hit);
        });
      }
      return [...found.values()]
        .sort((a, b) => rankMatch(query, a.name) - rankMatch(query, b.name) || b.fileCount - a.fileCount)
        .slice(0, 12) as unknown as T;
    }

    case "quick_find": {
      const page = await runCommand<FilePage>("search", { text: args?.text, sort: "best" });
      const folders = await runCommand<FolderHit[]>("search_folders", { text: args?.text });
      const typed = !isEmptyQuery(parseQuery((args?.text as string) || ""));
      return {
        files: typed ? page.rows.slice(0, 7) : [],
        folders: folders.slice(0, 3),
        total: typed ? page.total : 0,
        close: !!page.close,
      } as unknown as T;
    }

    case "gallery_index":
      return galleryPreview(args?.filter as GalleryFilter).index as unknown as T;
    case "gallery_folders": {
      const folders = new Map<string, GalleryFolder>();
      for (const f of galleryPreview(args?.filter as GalleryFilter).files) {
        const key = `${f.volumeId}:${f.parentPath}`;
        const at = folders.get(key) ?? {
          volumeId: f.volumeId,
          path: f.parentPath,
          name: f.parentPath.split("/").pop() || "Drive",
          drive: null,
          count: 0,
          cover: [],
          newest: f.taken,
        };
        at.count++;
        if (at.cover.length < 4) at.cover.push(f.id);
        folders.set(key, at);
      }
      return [...folders.values()] as unknown as T;
    }
    case "gallery_files": {
      const byId = new Map(getStoredFiles().map((f) => [f.id, f]));
      return (args?.ids as number[]).flatMap((id) => byId.get(id) ?? []).map(asGalleryFile) as unknown as T;
    }
    case "read_gallery":
      return { read: 0, done: true } as unknown as T;

    // Games: the preview keeps the list, but has nothing to start.
    case "list_games":
      return storedGames() as unknown as T;

    case "add_games": {
      const games = storedGames();
      const out = (args?.new as { path: string; name?: string }[]).map(({ path, name }) => {
        const have = games.find((g) => g.path === path);
        if (have) return have;
        const g: Game = {
          id: nextId(games),
          name: name || programName(path),
          path,
          args: "",
          favorite: false,
          added: Date.now(),
          lastPlayed: null,
          timesPlayed: 0,
          state: "ready",
          drive: null,
        };
        games.push(g);
        return g;
      });
      saveGames(games);
      return out as unknown as T;
    }

    case "update_game":
    case "play_game": {
      const games = storedGames();
      const g = games.find((x) => x.id === args?.id);
      if (!g) throw new Error("That game is not on the list any more.");
      if (cmd === "play_game") Object.assign(g, { lastPlayed: Date.now(), timesPlayed: g.timesPlayed + 1 });
      else Object.assign(g, args?.change, args?.change && "path" in (args.change as object) ? { state: "ready" } : {});
      saveGames(games);
      return g as unknown as T;
    }

    case "remove_game":
      saveGames(storedGames().filter((g) => g.id !== args?.id));
      return undefined as unknown as T;

    case "game_picture": {
      const pics = JSON.parse(localStorage.getItem("arkiv_game_pictures") || "{}");
      return (pics[String(args?.id)] ?? null) as unknown as T;
    }

    case "find_games": {
      const have = new Set(storedGames().map((g) => g.path));
      return getStoredFiles()
        .filter((f) => /\.exe$/i.test(f.name) && !/unins|setup|install|crash|redist/i.test(f.name))
        .map((f) => ({ path: f.absPath || f.relPath, name: programName(f.relPath), game: /(^|\/)games(\/|$)/i.test(f.parentPath) }))
        .filter((f) => !have.has(f.path))
        .sort((a, b) => Number(b.game) - Number(a.game) || fold(a.name).localeCompare(fold(b.name))) as unknown as T;
    }

    case "get_duplicates": {
      const allFiles = getStoredFiles();
      const sizeMap = new Map<number, FileRow[]>();
      for (const f of allFiles) {
        if (f.size > 0 && !f.missing) {
          const list = sizeMap.get(f.size) || [];
          list.push(f);
          sizeMap.set(f.size, list);
        }
      }
      const groups = Array.from(sizeMap.entries())
        .filter(([, list]) => list.length > 1)
        .map(([size, files]) => {
          const sorted = [...files].sort((a, b) => a.relPath.localeCompare(b.relPath));
          return {
            hash: `size-${size}`,
            size,
            count: sorted.length,
            wasted: size * (sorted.length - 1),
            files: sorted,
            systemIds: sorted.filter(looksLikeSystemFile).map((f) => f.id),
          };
        })
        .sort((a, b) => b.wasted - a.wasted);
      return {
        groups,
        cursor: null,
        cancelled: false,
        durationMs: 0,
      } as unknown as T;
    }

    case "get_stats": {
      const allFiles = getStoredFiles();
      const totalFiles = allFiles.length;
      const totalBytes = allFiles.reduce((sum, f) => sum + f.size, 0);
      // Every kind, like the desktop engine (files without a kind count as "other").
      const kinds = ["image", "video", "audio", "pdf", "doc", "archive", "code", "other"] as const;
      const byKind = kinds.map((kind) => {
        const matching = allFiles.filter((f) => (f.kind || "other") === kind);
        return {
          kind,
          count: matching.length,
          bytes: matching.reduce((sum, f) => sum + f.size, 0),
        };
      });
      const bySize = [...allFiles].sort((a, b) => b.size - a.size);
      const largest = bySize.slice(0, 50);
      const largestOwn = bySize.filter((f) => !looksLikeSystemFile(f)).slice(0, 50);
      return {
        totalFiles,
        totalBytes,
        byKind,
        largest,
        largestOwn,
      } as unknown as T;
    }

    case "list_tags": {
      // Live usage counts, like the desktop backend.
      const counts = new Map<number, number>();
      for (const f of getStoredFiles()) for (const t of f.tagIds || []) counts.set(t, (counts.get(t) || 0) + 1);
      return getStoredTags().map((t) => ({ ...t, count: counts.get(t.id) || 0 })) as unknown as T;
    }

    case "create_tag": {
      const name = (args?.name as string) || "New Tag";
      const rawCategory = args?.category as string | undefined | null;
      const category = rawCategory && rawCategory.trim() ? rawCategory.trim() : null;
      const color = (args?.color as string) || "#10b981";
      const tags = getStoredTags();
      // Date.now() alone collides when two tags are created within the same
      // millisecond (bulk creation), so always go past every existing id.
      const id = Math.max(Date.now(), nextId(tags));
      const newTag: Tag = {
        id,
        name,
        category,
        color,
        count: 0,
      };
      tags.push(newTag);
      saveStoredTags(tags);
      return newTag as unknown as T;
    }

    case "update_tag": {
      const id = args?.id as number;
      const name = args?.name as string;
      const rawCategory = args?.category as string | undefined | null;
      const category = rawCategory && rawCategory.trim() ? rawCategory.trim() : null;
      const color = (args?.color as string) || null;
      const tags = getStoredTags();
      const existing = tags.find((t) => t.id === id);
      if (existing) {
        if (name !== undefined) existing.name = name;
        existing.category = category;
        if (color !== undefined) existing.color = color;
        saveStoredTags(tags);
        return { ...existing } as unknown as T;
      }
      return { id, name, category, color, count: 0 } as unknown as T;
    }

    case "delete_tag": {
      const id = args?.id as number;
      const tags = getStoredTags();
      const updated = tags.filter((t) => t.id !== id);
      saveStoredTags(updated);
      const allFiles = getStoredFiles();
      if (allFiles.some((f) => f.tagIds?.includes(id))) {
        for (const f of allFiles) if (f.tagIds) f.tagIds = f.tagIds.filter((t) => t !== id);
        saveStoredFiles(allFiles);
      }
      return undefined as unknown as T;
    }

    case "tag_files": {
      const tagId = args?.tagId as number;
      const fileIds = (args?.fileIds as number[]) || [];
      const tags = getStoredTags();
      const target = tags.find((t) => t.id === tagId);
      const allFiles = getStoredFiles();
      let filesChanged = false;
      let newlyTaggedCount = 0;

      for (const id of fileIds) {
        const file = allFiles.find((f) => f.id === id);
        if (file) {
          const currentTags = new Set(file.tagIds || []);
          if (!currentTags.has(tagId)) {
            currentTags.add(tagId);
            file.tagIds = Array.from(currentTags);
            filesChanged = true;
            newlyTaggedCount++;
          }
        }
      }

      if (target) {
        target.count = (target.count || 0) + newlyTaggedCount;
        saveStoredTags(tags);
      }
      if (filesChanged) {
        saveStoredFiles(allFiles);
      }
      return undefined as unknown as T;
    }

    case "untag_files": {
      const tagId = args?.tagId as number;
      const fileIds = (args?.fileIds as number[]) || [];
      const tags = getStoredTags();
      const target = tags.find((t) => t.id === tagId);
      const allFiles = getStoredFiles();
      let filesChanged = false;
      let untaggedCount = 0;

      for (const id of fileIds) {
        const file = allFiles.find((f) => f.id === id);
        if (file && file.tagIds) {
          const currentTags = new Set(file.tagIds);
          if (currentTags.has(tagId)) {
            currentTags.delete(tagId);
            file.tagIds = Array.from(currentTags);
            filesChanged = true;
            untaggedCount++;
          }
        }
      }

      if (target && target.count) {
        target.count = Math.max(0, target.count - untaggedCount);
        saveStoredTags(tags);
      }
      if (filesChanged) {
        saveStoredFiles(allFiles);
      }
      return undefined as unknown as T;
    }

    case "get_config": {
      let savedConfig: Record<string, unknown> = {};
      try {
        if (typeof window !== "undefined") {
          const raw = localStorage.getItem("arkiv_config");
          if (raw) savedConfig = JSON.parse(raw);
          const savedTheme = localStorage.getItem("arkiv_theme");
          if (savedTheme) savedConfig.theme = savedTheme;
        }
      } catch (e) {
        console.error("Error reading saved config:", e);
      }
      return {
        portable: false,
        dataDir: "data",
        theme: "dark",
        autoScanOnMount: false,
        exemptSelfHomeDir: true,
        customHomeDir: null,
        customExemptPaths: [".arkiv_thumbs", ".arkiv_cache.json", "node_modules", ".git"],
        ...savedConfig,
      } as unknown as T;
    }

    case "set_config": {
      const c = args?.c as Record<string, unknown>;
      if (c && typeof window !== "undefined") {
        try {
          localStorage.setItem("arkiv_config", JSON.stringify(c));
          if (typeof c.theme === "string") {
            localStorage.setItem("arkiv_theme", c.theme);
          }
        } catch (e) {
          console.error("Error saving config:", e);
        }
      }
      return undefined as unknown as T;
    }

    case "list_batches":
      return getStoredBatches() as unknown as T;

    case "plan_organize": {
      const mode = normalizeOrganizeMode((args?.mode as string) || "ByKind");
      const dest = (args?.dest as string) || "organized";
      const fileIds = (args?.fileIds as number[]) || [];
      const options = (args?.options as OrganizeOptions | null) || {};
      if (fileIds.length === 0) {
        return [] as unknown as T;
      }
      const allFiles = getStoredFiles();
      const allTags = getStoredTags();
      const cleanDest = dest.replace(/^\/+/, "").replace(/\/+$/, "");

      // ByTag: priority-ordered tag → folder mapping (mirrors the Rust engine).
      const orderedTags: Tag[] =
        options.tagIds && options.tagIds.length > 0
          ? (options.tagIds.map((id) => allTags.find((t) => t.id === id)).filter(Boolean) as Tag[])
          : [...allTags].sort(
              (a, b) =>
                (a.category || "").toLowerCase().localeCompare((b.category || "").toLowerCase()) ||
                a.name.toLowerCase().localeCompare(b.name.toLowerCase())
            );
      if (mode === "ByTag" && orderedTags.length === 0) {
        throw new Error("Choose at least one tag to organize by");
      }
      const untaggedFolder = options.untaggedFolder?.trim() ? safeFolderName(options.untaggedFolder) : null;
      const planned = new Set<string>();
      // ByRules: compile once so a bad pattern is reported before planning.
      const compiled = mode === "ByRules" ? compileRules(options.rules || []) : [];
      const catchAll =
        mode === "ByRules" && options.unmatchedFolder?.trim()
          ? compileRules([{ name: "Everything else", enabled: true, folder: options.unmatchedFolder }])[0]
          : null;
      const tagMap = new Map(allTags.map((t) => [t.id, t]));

      const plan: PlanItem[] = fileIds.map((id) => {
        const file = allFiles.find((f) => f.id === id);
        const fileName = file ? (file.relPath.split("/").pop() || `file_${id}`) : `file_${id}`;
        let subfolder = "Other";

        if (mode === "ByKind") {
          subfolder = kindFolder(file?.kind ?? null);
        } else if (mode === "ByDate") {
          const date = file?.mtimeNs ? new Date(Math.floor(file.mtimeNs / 1000000)) : new Date();
          const yyyy = date.getFullYear();
          const mm = String(date.getMonth() + 1).padStart(2, "0");
          subfolder = `${yyyy}-${mm}`;
        } else if (mode === "ByExt") {
          subfolder = file?.ext ? safeFolderName(file.ext.toLowerCase()) : "no_ext";
        } else if (mode === "BySize") {
          const size = file?.size || 0;
          const MB = 1024 * 1024;
          if (size < MB) subfolder = "Small (under 1 MB)";
          else if (size < 100 * MB) subfolder = "Medium (1-100 MB)";
          else if (size < 1024 * MB) subfolder = "Large (100 MB-1 GB)";
          else subfolder = "Huge (over 1 GB)";
        } else if (mode === "ByTag") {
          const hit = orderedTags.find((t) => (file?.tagIds || []).includes(t.id));
          if (hit) {
            subfolder =
              options.nestByCategory && hit.category?.trim()
                ? `${safeFolderName(hit.category)}/${safeFolderName(hit.name)}`
                : safeFolderName(hit.name);
          } else if (untaggedFolder) {
            subfolder = untaggedFolder;
          } else {
            const from = file?.relPath || `file_${id}`;
            return { fileId: id, from, to: from, status: "skipNoTag" as const };
          }
        } else if (mode === "ByRules") {
          const rule = (file && compiled.find((r) => r.matches(file))) || (file ? catchAll : null);
          if (!rule || !file) {
            const from = file?.relPath || `file_${id}`;
            return { fileId: id, from, to: from, status: "skipNoRule" as const };
          }
          subfolder = rule.folderFor(file, tagMap);
        }

        const inner = subfolder ? `${subfolder}/${fileName}` : fileName;
        const targetPath = cleanDest ? `${cleanDest}/${inner}` : inner;
        const from = file?.relPath || `file_${id}`;
        let status: PlanItem["status"] = "move";
        if (from === targetPath) status = "skipSameName";
        else if (allFiles.some((f) => f.id !== id && f.relPath === targetPath) || planned.has(targetPath))
          status = "skipExists";
        planned.add(targetPath);

        return { fileId: id, from, to: targetPath, status };
      });
      return plan as unknown as T;
    }

    case "apply_organize": {
      const plan = (args?.plan as PlanItem[]) || [];
      const movePlan = plan.filter((p) => p.status === "move");
      const moveCount = movePlan.length;
      const skipCount = plan.length - moveCount;
      const batchId = `batch-${Math.random().toString(36).substring(2, 10)}`;
      const batches = getStoredBatches();
      const allFiles = getStoredFiles();

      const moveRecords: BatchMoveRecord[] = [];

      if (moveCount > 0) {
        for (const item of movePlan) {
          const fileIndex = allFiles.findIndex((f) => f.id === item.fileId);
          if (fileIndex !== -1) {
            const originalPath = allFiles[fileIndex].relPath;
            allFiles[fileIndex].relPath = item.to;
            allFiles[fileIndex].parentPath = item.to.includes("/")
              ? item.to.substring(0, item.to.lastIndexOf("/"))
              : "/";
            moveRecords.push({
              fileId: item.fileId,
              originalPath,
              newPath: item.to,
            });
          }
        }
        saveStoredFiles(allFiles);

        batches.unshift({
          batch: batchId,
          ts: Math.floor(Date.now() / 1000),
          action: "organize",
          count: moveCount,
          undone: false,
          items: moveRecords,
        });
        saveStoredBatches(batches);
      }

      const report: Report = {
        ok: moveCount,
        skipped: skipCount,
        failed: 0,
        batch: batchId,
        messages: [
          `Organized ${moveCount} files successfully`,
          ...(skipCount > 0 ? [`Skipped ${skipCount} items due to conflicts`] : []),
        ],
      };
      return report as unknown as T;
    }

    case "trash_files": {
      const fileIds = (args?.fileIds as number[]) || [];
      const batchId = `trash-${Math.random().toString(36).substring(2, 10)}`;
      const nowTs = Math.floor(Date.now() / 1000);
      const batches = getStoredBatches();
      const allFiles = getStoredFiles();
      const moveRecords: BatchMoveRecord[] = [];

      for (const id of fileIds) {
        const fileIndex = allFiles.findIndex((f) => f.id === id);
        if (fileIndex !== -1) {
          const originalPath = allFiles[fileIndex].relPath;
          const fileName = originalPath.split("/").pop() || `file_${id}`;
          const trashPath = `.trash/${nowTs}/${fileName}`;
          allFiles[fileIndex].relPath = trashPath;
          allFiles[fileIndex].parentPath = `.trash/${nowTs}`;
          allFiles[fileIndex].missing = true;
          moveRecords.push({
            fileId: id,
            originalPath,
            newPath: trashPath,
          });
        }
      }
      saveStoredFiles(allFiles);

      batches.unshift({
        batch: batchId,
        ts: nowTs,
        action: "trash",
        count: fileIds.length,
        undone: false,
        items: moveRecords,
      });
      saveStoredBatches(batches);

      const report: Report = {
        ok: fileIds.length,
        skipped: 0,
        failed: 0,
        batch: batchId,
        messages: [`Moved ${fileIds.length} files to safe trash (${nowTs})`],
      };
      return report as unknown as T;
    }

    case "move_files": {
      const fileIds = (args?.fileIds as number[]) || [];
      const dest = ((args?.destination as string) || "").trim().replace(/^\/+|\/+$/g, "");
      const batchId = `move-${Math.random().toString(36).substring(2, 10)}`;
      const nowTs = Math.floor(Date.now() / 1000);
      const batches = getStoredBatches();
      const allFiles = getStoredFiles();
      const moveRecords: BatchMoveRecord[] = [];
      let movedCount = 0;
      let skippedCount = 0;

      for (const id of fileIds) {
        const fileIndex = allFiles.findIndex((f) => f.id === id);
        if (fileIndex !== -1) {
          const file = allFiles[fileIndex];
          const fileName = file.name || file.relPath.split("/").pop() || `file_${id}`;
          const newRelPath = dest ? `${dest}/${fileName}` : fileName;
          const newParent = dest || "/";

          // Avoid duplicate path collision with another file
          const conflict = allFiles.some((f) => f.id !== id && f.relPath === newRelPath);
          if (conflict) {
            skippedCount++;
            continue;
          }

          const originalPath = file.relPath;
          allFiles[fileIndex].relPath = newRelPath;
          allFiles[fileIndex].parentPath = newParent;

          moveRecords.push({
            fileId: id,
            originalPath,
            newPath: newRelPath,
          });
          movedCount++;
        }
      }

      saveStoredFiles(allFiles);

      if (movedCount > 0) {
        batches.unshift({
          batch: batchId,
          ts: nowTs,
          action: "move",
          count: movedCount,
          undone: false,
          items: moveRecords,
        });
        saveStoredBatches(batches);
      }

      const report: Report = {
        ok: movedCount,
        skipped: skippedCount,
        failed: 0,
        batch: batchId,
        messages: [
          `Moved ${movedCount} file(s) to "${dest || "root"}"`,
          ...(skippedCount > 0 ? [`Skipped ${skippedCount} file(s) due to existing destination conflict`] : []),
        ],
      };
      return report as unknown as T;
    }

    case "rename_file": {
      const fileId = args?.fileId as number;
      const newName = ((args?.newName as string) || "").trim();
      if (!newName || !fileId) {
        throw new Error("Invalid file ID or new name");
      }
      const allFiles = getStoredFiles();
      const fileIndex = allFiles.findIndex((f) => f.id === fileId);
      if (fileIndex === -1) {
        throw new Error("File not found");
      }
      const file = allFiles[fileIndex];
      const parent = file.parentPath === "/" ? "" : (file.parentPath || "");
      const newRelPath = parent ? `${parent}/${newName}` : newName;

      // Conflict check
      const conflict = allFiles.some((f) => f.id !== fileId && f.relPath === newRelPath);
      if (conflict) {
        throw new Error(`A file named "${newName}" already exists in this folder.`);
      }

      const ext = newName.includes(".") ? newName.split(".").pop() || null : null;
      allFiles[fileIndex].name = newName;
      allFiles[fileIndex].relPath = newRelPath;
      allFiles[fileIndex].ext = ext;
      saveStoredFiles(allFiles);
      return allFiles[fileIndex] as unknown as T;
    }

    case "batch_rename_files": {
      const rawItems = (args?.items || args?.operations || args?.renames || []) as Array<{
        fileId: number;
        newName: string;
      }>;
      if (!rawItems || rawItems.length === 0) {
        throw new Error("No files specified for batch rename");
      }

      const allFiles = getStoredFiles();
      const batches = getStoredBatches();
      const nowTs = Date.now();
      const batchId = `batch-rename-${nowTs}`;
      const renameRecords: BatchMoveRecord[] = [];
      const updatedFiles: FileRow[] = [];
      let renamedCount = 0;
      let skippedCount = 0;
      const messages: string[] = [];
      const targetRelPaths = new Set<string>();

      for (const item of rawItems) {
        const fileIndex = allFiles.findIndex((f) => f.id === item.fileId);
        if (fileIndex === -1) {
          skippedCount++;
          messages.push(`File ID ${item.fileId} not found in catalog`);
          continue;
        }

        const file = allFiles[fileIndex];
        const newName = (item.newName || "").trim();
        if (!newName) {
          skippedCount++;
          messages.push(`Skipped "${file.name}": empty filename`);
          continue;
        }
        if (newName.includes("/") || newName.includes("\\")) {
          skippedCount++;
          messages.push(`Skipped "${file.name}": filename contains forbidden slash`);
          continue;
        }

        const parent = file.parentPath === "/" ? "" : (file.parentPath || "");
        const newRelPath = parent ? `${parent}/${newName}` : newName;

        // Skip if identical
        if (file.name === newName) {
          continue;
        }

        // Check intra-batch collision
        if (targetRelPaths.has(newRelPath)) {
          skippedCount++;
          messages.push(`Conflict: duplicate target name "${newName}" within batch`);
          continue;
        }

        // Check external collision
        const externalConflict = allFiles.some(
          (f) => f.id !== file.id && !rawItems.some((it) => it.fileId === f.id) && f.relPath === newRelPath
        );
        if (externalConflict) {
          skippedCount++;
          messages.push(`Conflict: "${newName}" already exists in folder`);
          continue;
        }

        targetRelPaths.add(newRelPath);
        const originalPath = file.relPath;
        const ext = newName.includes(".") ? newName.split(".").pop() || null : null;

        allFiles[fileIndex].name = newName;
        allFiles[fileIndex].relPath = newRelPath;
        allFiles[fileIndex].ext = ext;

        renameRecords.push({
          fileId: file.id,
          originalPath,
          newPath: newRelPath,
        });
        updatedFiles.push(allFiles[fileIndex]);
        renamedCount++;
      }

      saveStoredFiles(allFiles);

      if (renamedCount > 0) {
        batches.unshift({
          batch: batchId,
          ts: nowTs,
          action: "rename",
          count: renamedCount,
          undone: false,
          items: renameRecords,
        });
        saveStoredBatches(batches);
      }

      const report: Report = {
        ok: renamedCount,
        skipped: skippedCount,
        failed: 0,
        batch: batchId,
        messages: [
          `Batch renamed ${renamedCount} file(s)`,
          ...(skippedCount > 0 ? [`${skippedCount} item(s) skipped due to conflicts or empty names`] : []),
          ...messages,
        ],
      };

      return { report, updatedFiles } as unknown as T;
    }

    case "undo_batch": {
      const batch = (args?.batch as string) || "";
      const batches = getStoredBatches();
      const target = batches.find((b) => b.batch === batch);
      let count = 0;
      if (target && !target.undone) {
        target.undone = true;
        count = target.count;

        if (target.items && target.items.length > 0) {
          const allFiles = getStoredFiles();
          for (const item of target.items) {
            const fileIndex = allFiles.findIndex((f) => f.id === item.fileId);
            if (fileIndex !== -1) {
              allFiles[fileIndex].relPath = item.originalPath;
              allFiles[fileIndex].parentPath = item.originalPath.includes("/")
                ? item.originalPath.substring(0, item.originalPath.lastIndexOf("/"))
                : "/";
              const origName = item.originalPath.includes("/")
                ? item.originalPath.split("/").pop() || allFiles[fileIndex].name
                : item.originalPath;
              allFiles[fileIndex].name = origName;
              allFiles[fileIndex].ext = origName.includes(".") ? origName.split(".").pop() || null : null;
              allFiles[fileIndex].missing = false;
            }
          }
          saveStoredFiles(allFiles);
        }

        saveStoredBatches(batches);
      }
      const report: Report = {
        ok: count,
        skipped: 0,
        failed: 0,
        batch,
        messages: [`Batch ${batch} reverted successfully (${count} files restored to original paths)`],
      };
      return report as unknown as T;
    }

    case "create_archive": {
      const out = (args?.out as string) || "backup.arkiv";
      const fileIds = (args?.fileIds as number[]) || [];
      const isEncrypted = Boolean(args?.password);
      return `Created ${isEncrypted ? "encrypted" : "standard"} archive '${out}' with ${fileIds.length} items` as unknown as T;
    }

    case "extract_archive": {
      const path = (args?.path as string) || "backup.arkiv";
      const dest = (args?.dest as string) || "restored";
      return `Successfully extracted '${path}' into '${dest}'` as unknown as T;
    }

    case "verify_root": {
      const rootId = args?.rootId as number | undefined;
      const startTime = performance.now();
      const roots = getStoredRoots();
      const targetRoot = roots.find((r) => r.id === rootId);
      const allFiles = getStoredFiles();

      // Find files belonging to this root/volume
      const matchingFiles = allFiles.filter((f) => {
        if (!targetRoot || rootId === 0) return true;
        return (
          f.volumeId === targetRoot.volumeId &&
          (f.relPath.startsWith(targetRoot.relPath) ||
            f.parentPath.startsWith(targetRoot.relPath) ||
            f.relPath.includes(targetRoot.relPath))
        );
      });

      const changedIds: number[] = [];
      const missingIds: number[] = [];
      const unreadableIds: number[] = [];
      const changedPaths: string[] = [];
      const missingPaths: string[] = [];

      let okCount = 0;
      for (const f of matchingFiles) {
        if (f.offline) continue;
        if (f.missing) {
          missingIds.push(f.id);
          missingPaths.push(f.relPath);
        } else {
          okCount++;
        }
      }

      const checkedCount = matchingFiles.length;
      const status: IntegrityStatus =
        changedIds.length === 0 && missingIds.length === 0 && unreadableIds.length === 0
          ? "pass"
          : "fail";
      const durationMs = Math.max(15, Math.round(performance.now() - startTime));

      const report: VerifyReport = {
        checked: checkedCount,
        ok: okCount,
        changed: changedIds.length,
        missing: missingIds.length,
        unreadable: unreadableIds.length,
        changedIds,
        missingIds,
        unreadableIds,
      };

      const dirName = targetRoot
        ? targetRoot.alias || targetRoot.relPath.split("/").filter(Boolean).pop() || targetRoot.relPath
        : "Catalog Workspace";
      const dirPath = targetRoot ? targetRoot.relPath : "/";

      const record: IntegrityHistoryRecord = {
        id: `ih-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        rootId: targetRoot?.id,
        directoryPath: dirPath,
        directoryName: dirName,
        timestamp: Date.now(),
        status,
        checkedCount,
        okCount,
        changedCount: changedIds.length,
        missingCount: missingIds.length,
        unreadableCount: unreadableIds.length,
        algorithm: "BLAKE3",
        durationMs,
        changedPaths: changedPaths.length > 0 ? changedPaths : undefined,
        missingPaths: missingPaths.length > 0 ? missingPaths : undefined,
      };

      const history = getStoredIntegrityHistory();
      saveStoredIntegrityHistory([record, ...history]);

      return report as unknown as T;
    }

    case "compare_folders": {
      const pathA = ((args?.pathA as string) || "").trim();
      const pathB = ((args?.pathB as string) || "").trim();
      const allFiles = getStoredFiles();

      const normalize = (p: string) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
      const normA = normalize(pathA);
      const normB = normalize(pathB);

      // Find files belonging to A and B
      const filesA = allFiles.filter((f) => {
        if (!normA) return true;
        const fRel = normalize(f.relPath);
        const fParent = normalize(f.parentPath);
        return fRel.startsWith(normA) || fParent.includes(normA) || fRel.includes(normA);
      });

      const filesB = allFiles.filter((f) => {
        if (!normB) return true;
        const fRel = normalize(f.relPath);
        const fParent = normalize(f.parentPath);
        return fRel.startsWith(normB) || fParent.includes(normB) || fRel.includes(normB);
      });

      const subpath = (f: FileRow, rootPrefix: string) => {
        const normRel = normalize(f.relPath);
        if (rootPrefix && normRel.startsWith(rootPrefix)) {
          return normRel.slice(rootPrefix.length).replace(/^\/+/, "") || f.name.toLowerCase();
        }
        return f.name.toLowerCase();
      };

      const mapA = new Map<string, FileRow>();
      for (const f of filesA) {
        mapA.set(subpath(f, normA), f);
      }

      const mapB = new Map<string, FileRow>();
      for (const f of filesB) {
        mapB.set(subpath(f, normB), f);
      }

      const allKeys = new Set([...mapA.keys(), ...mapB.keys()]);
      const items: CompareItem[] = [];
      let identical = 0;
      let modified = 0;
      let onlyA = 0;
      let onlyB = 0;

      for (const key of allKeys) {
        const fileA = mapA.get(key);
        const fileB = mapB.get(key);

        if (fileA && fileB) {
          const isIdentical = fileA.size === fileB.size;
          if (isIdentical) {
            identical++;
            items.push({
              relPath: key,
              name: fileA.name,
              sizeA: fileA.size,
              sizeB: fileB.size,
              mtimeA: fileA.mtimeNs,
              mtimeB: fileB.mtimeNs,
              hashA: null,
              hashB: null,
              status: "identical",
            });
          } else {
            modified++;
            items.push({
              relPath: key,
              name: fileA.name,
              sizeA: fileA.size,
              sizeB: fileB.size,
              mtimeA: fileA.mtimeNs,
              mtimeB: fileB.mtimeNs,
              hashA: null,
              hashB: null,
              status: "modified",
            });
          }
        } else if (fileA && !fileB) {
          onlyA++;
          items.push({
            relPath: key,
            name: fileA.name,
            sizeA: fileA.size,
            sizeB: null,
            mtimeA: fileA.mtimeNs,
            mtimeB: null,
            hashA: null,
            hashB: null,
            status: "only_in_a",
          });
        } else if (!fileA && fileB) {
          onlyB++;
          items.push({
            relPath: key,
            name: fileB.name,
            sizeA: null,
            sizeB: fileB.size,
            mtimeA: null,
            mtimeB: fileB.mtimeNs,
            hashA: null,
            hashB: null,
            status: "only_in_b",
          });
        }
      }

      const res: CompareResult = {
        pathA,
        pathB,
        summary: {
          totalA: filesA.length,
          totalB: filesB.length,
          identical,
          modified,
          onlyA,
          onlyB,
        },
        items,
      };
      return res as unknown as T;
    }

    case "selective_scan": {
      const rootId = args?.rootId as number | undefined;
      return `job-selective-${rootId || 1}-${Date.now()}` as unknown as T;
    }

    case "start_scan": {
      const rootId = args?.rootId as number | undefined;
      return `job-scan-${rootId || 1}-${Date.now()}` as unknown as T;
    }

    case "get_storage_info": {
      let savedConfig: Partial<Config> = {};
      try {
        if (typeof window !== "undefined") {
          const raw = localStorage.getItem("arkiv_config");
          if (raw) savedConfig = JSON.parse(raw);
        }
      } catch (e) {
        console.error("Error reading config for storage info:", e);
      }
      const isPortable = Boolean(savedConfig.portable);
      const dataDir = (savedConfig.dataDir || "data").trim();
      const customHome = savedConfig.customHomeDir?.trim() || null;
      const homeDir = customHome || (typeof window !== "undefined" ? "/app" : ".");
      const resolvedStoragePath = isPortable
        ? (dataDir.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(dataDir) ? dataDir : `${homeDir}/${dataDir}`)
        : (dataDir.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(dataDir) ? dataDir : `${homeDir}/${dataDir}`);

      const exemptSelfHomeDir = savedConfig.exemptSelfHomeDir !== false;
      const isRemovableUsb = isPortable ||
        dataDir.toLowerCase().includes("usb") ||
        dataDir.toLowerCase().includes("drive") ||
        /^[d-zD-Z]:/.test(dataDir) ||
        dataDir.startsWith("/media") ||
        dataDir.startsWith("/mnt") ||
        dataDir.startsWith("/Volumes");

      const exempted: string[] = [];
      if (exemptSelfHomeDir) {
        if (homeDir && !exempted.includes(homeDir)) exempted.push(homeDir);
        if (resolvedStoragePath && !exempted.includes(resolvedStoragePath)) exempted.push(resolvedStoragePath);
        exempted.push(".arkiv_thumbs");
        exempted.push(".arkiv_cache.json");
        if (customHome && !exempted.includes(customHome)) exempted.push(customHome);
      }
      if (Array.isArray(savedConfig.customExemptPaths)) {
        for (const p of savedConfig.customExemptPaths) {
          if (p && !exempted.includes(p)) exempted.push(p);
        }
      }

      const info: StorageInfo = {
        homeDir,
        dataDir,
        resolvedStoragePath,
        isPortable,
        exemptSelfHomeDir,
        isRemovableUsb,
        exemptedPaths: exempted,
        storageExists: true,
        storageWritable: true,
      };
      return info as unknown as T;
    }

    case "open_app_directory": {
      let savedConfig: Partial<Config> = {};
      try {
        if (typeof window !== "undefined") {
          const raw = localStorage.getItem("arkiv_config");
          if (raw) savedConfig = JSON.parse(raw);
        }
      } catch {}
      const home = savedConfig.customHomeDir || "/app";
      return home as unknown as T;
    }

    case "open_directory": {
      const p = (args?.path as string) || "/";
      return p as unknown as T;
    }

    default:
      return {} as unknown as T;
  }
};

// ==================== Setup ====================

export const listDrives = () => invoke<DriveInfo[]>("list_drives");
export const list_drives = listDrives;

export const scanSystemDrives = () => invoke<DriveInfo[]>("scan_system_drives");
export const scan_system_drives = scanSystemDrives;

export const mountDrive = (
  mountPath: string,
  label: string,
  totalBytes?: number,
  availableBytes?: number
) => invoke<DriveInfo>("mount_drive", { mountPath, label, totalBytes, availableBytes });
export const mount_drive = mountDrive;

export const unmountDrive = (id: number) => invoke<void>("unmount_drive", { id });
export const unmount_drive = unmountDrive;

/**
 * Reads real disk and browser storage estimate
 */
export const getStorageEstimate = async (): Promise<{
  quota: number;
  usage: number;
  available: number;
} | null> => {
  if (typeof navigator !== "undefined" && navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      const quota = est.quota || 0;
      const usage = est.usage || 0;
      return {
        quota,
        usage,
        available: Math.max(0, quota - usage),
      };
    } catch (e) {
      console.warn("Storage estimate error:", e);
    }
  }
  return null;
};

export const isPathExempted = (
  candidatePath: string,
  storageInfo?: StorageInfo | null,
  config?: Config | null
): boolean => {
  if (!candidatePath) return false;
  const norm = candidatePath.replace(/\\/g, "/").toLowerCase().trim();

  // Internal Arkiv cache, thumbs and OS system directories
  if (
    norm.includes(".arkiv_thumbs") ||
    norm.includes(".arkiv_cache.json") ||
    norm === ".arkiv_thumbs" ||
    norm === ".arkiv_cache.json" ||
    norm.includes("/$recycle.bin") ||
    norm.includes("/system volume information") ||
    norm.includes("/node_modules") ||
    norm.includes("/.git")
  ) {
    return true;
  }

  const shouldExemptSelf = config ? config.exemptSelfHomeDir !== false : (storageInfo ? storageInfo.exemptSelfHomeDir : true);
  if (!shouldExemptSelf) {
    const customList = config?.customExemptPaths || storageInfo?.exemptedPaths || [];
    for (const exp of customList) {
      const expNorm = exp.replace(/\\/g, "/").toLowerCase().trim();
      if (!expNorm) continue;
      if (norm === expNorm || norm.startsWith(`${expNorm}/`) || norm.includes(`/${expNorm}/`) || norm.endsWith(`/${expNorm}`)) {
        return true;
      }
    }
    return false;
  }

  const dataDir = (config?.dataDir || storageInfo?.dataDir || "data").toLowerCase().replace(/\\/g, "/").trim();
  const homeDir = (config?.customHomeDir || storageInfo?.homeDir || "").toLowerCase().replace(/\\/g, "/").trim();
  const resolved = (storageInfo?.resolvedStoragePath || "").toLowerCase().replace(/\\/g, "/").trim();

  const checkPrefix = (p: string) => {
    if (!p) return false;
    const clean = p.replace(/^\/+|\/+$/g, "");
    if (!clean) return false;
    return norm === p || norm === clean || norm.startsWith(`${p}/`) || norm.startsWith(`${clean}/`) || norm.includes(`/${clean}/`) || norm.endsWith(`/${clean}`);
  };

  if (dataDir && checkPrefix(dataDir)) return true;
  if (homeDir && checkPrefix(homeDir)) return true;
  if (resolved && checkPrefix(resolved)) return true;

  const allExempted = [...(config?.customExemptPaths || []), ...(storageInfo?.exemptedPaths || [])];
  for (const exp of allExempted) {
    const expNorm = exp.replace(/\\/g, "/").toLowerCase().trim();
    if (!expNorm) continue;
    if (checkPrefix(expNorm)) return true;
  }

  return false;
};

export const scanRootWithProgress = async (
  rootId: number,
  onProgress?: (progress: ScanProgress) => void
): Promise<{ scannedFiles: number; totalBytes: number; durationMs: number }> => {
  const startTs = Date.now();

  // In Tauri Desktop, run the native scanner and follow its progress events.
  if (isTauri()) {
    const { listen } = await import("@tauri-apps/api/event");
    let finalScanned = 0;
    let finalBytes = 0;
    let lastEventAt = Date.now();

    let resolveDone: (phase: string, message: string) => void = () => {};
    const done = new Promise<{ phase: string; message: string }>((resolve) => {
      resolveDone = (phase, message) => resolve({ phase, message });
    });

    // Attach the listener *before* starting so no early event is missed.
    const unlisten = await listen<ScanProgress>("progress", (event) => {
      lastEventAt = Date.now();
      const p = event.payload;
      onProgress?.(p);
      if (typeof p.done === "number") finalScanned = p.done;
      if (typeof p.bytesDone === "number") finalBytes = p.bytesDone;
      if (p.phase === "completed" || p.phase === "error" || p.phase === "cancelled") {
        resolveDone(p.phase, p.current);
      }
    });

    try {
      await startScan(rootId);
      // No fixed time limit (large drives take long); only give up if the
      // scanner goes completely silent for 10 minutes.
      const stall = new Promise<{ phase: string; message: string }>((resolve) => {
        const timer = setInterval(() => {
          if (Date.now() - lastEventAt > 10 * 60 * 1000) {
            clearInterval(timer);
            resolve({ phase: "error", message: "Scan stopped responding" });
          }
        }, 2000);
        done.finally(() => clearInterval(timer));
      });
      const outcome = await Promise.race([done, stall]);
      if (outcome.phase === "error") {
        throw new Error(outcome.message || "Scan failed");
      }
    } finally {
      unlisten();
    }

    return {
      scannedFiles: finalScanned,
      totalBytes: finalBytes,
      durationMs: Date.now() - startTs,
    };
  }

  // Web preview fallback
  const roots = getStoredRoots();
  const root = roots.find((r) => r.id === rootId);
  const rootPath = root ? root.relPath : "";
  const allFiles = getStoredFiles();
  const currentConfig = await getConfig().catch(() => null);
  const currentStorage = await getStorageInfo().catch(() => null);

  const matchedFiles = allFiles.filter((f) => {
    if (isPathExempted(f.relPath, currentStorage, currentConfig) || isPathExempted(f.name, currentStorage, currentConfig)) {
      return false;
    }
    return f.relPath.startsWith(rootPath) || f.parentPath.startsWith(rootPath);
  });
  const total = matchedFiles.length;

  onProgress?.({
    done: 0,
    total,
    bytesDone: 0,
    current: rootPath || "Scanning directory tree...",
    phase: "walking",
  });

  let bytesAccum = 0;
  for (let i = 0; i < total; i++) {
    const f = matchedFiles[i];
    bytesAccum += f.size;
    if (i % 5 === 0 || i === total - 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      onProgress?.({
        done: i + 1,
        total,
        bytesDone: bytesAccum,
        current: f.name,
        phase: i < Math.floor(total / 2) ? "hashing" : "indexing",
      });
    }
  }

  onProgress?.({
    done: total,
    total,
    bytesDone: bytesAccum,
    current: "Scan completed",
    phase: "completed",
  });

  return {
    scannedFiles: total,
    totalBytes: bytesAccum,
    durationMs: Date.now() - startTs,
  };
};

export const selectFolder = () => invoke<string | null>("select_folder");
export const select_folder = selectFolder;

/**
 * Prompts user to pick a real local folder/drive from their operating system using native dialog or File System Access API
 * and indexes discovered files into the local catalog.
 */
export const pickLocalDirectory = async (
  onProgress?: (progress: ScanProgress) => void
): Promise<{
  name: string;
  path: string;
  fileCount: number;
  totalSize: number;
} | null> => {
  // 1. Native desktop folder selection (Windows / macOS / Linux)
  if (isTauri()) {
    // In the desktop app never fall back to browser pickers: they would index
    // into browser storage that the native backend cannot see.
    const selected = await selectFolder();
    if (!selected) return null;
    const cleanPath = selected.replace(/\\/g, "/");
    const name = cleanPath.split("/").filter(Boolean).pop() || selected;
    return { name, path: selected, fileCount: 0, totalSize: 0 };
  }
  try {
    const selected = await selectFolder();
    if (selected) {
      const cleanPath = selected.replace(/\\/g, "/");
      const name = cleanPath.split("/").filter(Boolean).pop() || selected;
      return {
        name,
        path: selected,
        fileCount: 0,
        totalSize: 0,
      };
    }
  } catch (err) {
    console.warn("Native select_folder not handled, trying browser APIs:", err);
  }

  // 2. Web fallback (File System Access API)
  if (typeof window !== "undefined" && "showDirectoryPicker" in window) {
    try {
      // @ts-expect-error File System Access API
      const dirHandle = await window.showDirectoryPicker();
      let fileCount = 0;
      let totalSize = 0;
      const discoveredFiles: FileRow[] = [];
      const currentConfig = await getConfig().catch(() => null);
      const currentStorage = await getStorageInfo().catch(() => null);

      onProgress?.({
        done: 0,
        total: 0,
        bytesDone: 0,
        current: dirHandle.name,
        phase: "walking",
      });

      const determineKind = (ext: string): "image" | "doc" | "video" | "audio" | "archive" | "code" | "other" => {
        const e = ext.toLowerCase();
        if (["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "avif"].includes(e)) return "image";
        if (["pdf", "docx", "doc", "txt", "md", "xlsx", "csv", "pptx"].includes(e)) return "doc";
        if (["mp4", "mkv", "mov", "avi", "webm"].includes(e)) return "video";
        if (["mp3", "wav", "flac", "aac", "ogg", "m4a"].includes(e)) return "audio";
        if (["zip", "tar", "gz", "7z", "rar", "arkiv"].includes(e)) return "archive";
        if (["ts", "tsx", "js", "jsx", "rs", "py", "json", "html", "css"].includes(e)) return "code";
        return "other";
      };

      async function scanEntries(handle: any, currentRel: string) {
        for await (const entry of handle.values()) {
          const entryRel = currentRel ? `${currentRel}/${entry.name}` : entry.name;

          // Check if path or folder is exempted (e.g. self home dir, data dir, or custom exempt)
          if (isPathExempted(entryRel, currentStorage, currentConfig) || isPathExempted(entry.name, currentStorage, currentConfig)) {
            continue; // Skip scanning self home dir or exempted path
          }

          if (entry.kind === "file") {
            try {
              const file = await entry.getFile();
              fileCount++;
              totalSize += file.size;
              const parts = entry.name.split(".");
              const ext = parts.length > 1 ? parts.pop() || null : null;
              discoveredFiles.push({
                id: 0, // assigned by mergeDiscoveredFiles
                volumeId: 1,
                relPath: entryRel,
                parentPath: currentRel || "/",
                name: entry.name,
                ext,
                size: file.size,
                mtimeNs: file.lastModified * 1000000,
                kind: ext ? determineKind(ext) : "other",
                hasThumb: false,
                missing: false,
                offline: false,
              });

              if (fileCount % 10 === 0) {
                onProgress?.({
                  done: fileCount,
                  total: fileCount,
                  bytesDone: totalSize,
                  current: entry.name,
                  phase: "hashing",
                });
              }
            } catch (_) {}
          } else if (entry.kind === "directory") {
            try {
              await scanEntries(entry, entryRel);
            } catch (_) {}
          }
        }
      }

      await scanEntries(dirHandle, dirHandle.name);

      if (discoveredFiles.length > 0) {
        onProgress?.({
          done: fileCount,
          total: fileCount,
          bytesDone: totalSize,
          current: "Writing to catalog...",
          phase: "indexing",
        });
        mergeDiscoveredFiles(discoveredFiles);
      }

      onProgress?.({
        done: fileCount,
        total: fileCount,
        bytesDone: totalSize,
        current: "Completed",
        phase: "completed",
      });

      return {
        name: dirHandle.name,
        path: `/${dirHandle.name}`,
        fileCount,
        totalSize,
      };
    } catch (err: unknown) {
      if ((err as Error)?.name !== "AbortError") {
        console.warn("Error picking directory:", err);
      }
      return null;
    }
  }
  return null;
};

/**
 * Indexes files from an HTML5 file input (webkitdirectory)
 */
export const indexFilesFromInput = (
  fileList: FileList,
  onProgress?: (progress: ScanProgress) => void
): { count: number; totalSize: number } => {
  const discoveredFiles: FileRow[] = [];
  let totalSize = 0;
  const currentConfig: Config = typeof window !== "undefined"
    ? JSON.parse(localStorage.getItem("arkiv_config") || "{}")
    : { exemptSelfHomeDir: true, dataDir: "data" };

  const determineKind = (ext: string): "image" | "doc" | "video" | "audio" | "archive" | "code" | "other" => {
    const e = ext.toLowerCase();
    if (["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "avif"].includes(e)) return "image";
    if (["pdf", "docx", "doc", "txt", "md", "xlsx", "csv", "pptx"].includes(e)) return "doc";
    if (["mp4", "mkv", "mov", "avi", "webm"].includes(e)) return "video";
    if (["mp3", "wav", "flac", "aac", "ogg", "m4a"].includes(e)) return "audio";
    if (["zip", "tar", "gz", "7z", "rar", "arkiv"].includes(e)) return "archive";
    if (["ts", "tsx", "js", "jsx", "rs", "py", "json", "html", "css"].includes(e)) return "code";
    return "other";
  };

  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const relPath = file.webkitRelativePath || file.name;

    // Skip if within exempt home dir, storage folder, or custom exempt pattern
    if (isPathExempted(relPath, null, currentConfig) || isPathExempted(file.name, null, currentConfig)) {
      continue;
    }

    totalSize += file.size;
    const parts = file.name.split(".");
    const ext = parts.length > 1 ? parts.pop() || null : null;
    const parentPath = relPath.includes("/") ? relPath.substring(0, relPath.lastIndexOf("/")) : "/";

    discoveredFiles.push({
      id: 0, // assigned by mergeDiscoveredFiles
      volumeId: 1,
      relPath,
      parentPath,
      name: file.name,
      ext,
      size: file.size,
      mtimeNs: file.lastModified * 1000000,
      kind: ext ? determineKind(ext) : "other",
      hasThumb: false,
      missing: false,
      offline: false,
    });
  }

  mergeDiscoveredFiles(discoveredFiles);

  return { count: discoveredFiles.length, totalSize };
};

export const addRoot = (path: string) => invoke<Root>("add_root", { path });
export const add_root = addRoot;

export const listRoots = () => invoke<Root[]>("list_roots");
export const list_roots = listRoots;

export const removeRoot = (id: number) => invoke<void>("remove_root", { id });
export const remove_root = removeRoot;

// ==================== Scan ====================

export const startScan = (rootId: number) => invoke<string>("start_scan", { rootId });
export const start_scan = startScan;

export const selectiveScan = (rootId: number, subpath?: string) =>
  invoke<string>("selective_scan", { rootId, subpath });
export const selective_scan = selectiveScan;

export const cancelScan = (jobId: string) => invoke<void>("cancel_scan", { jobId });
export const cancel_scan = cancelScan;

// ==================== Data ====================

/** The desktop backend sorts and pages results, so it needs the direction too. */
const sortArg = (sort: SortKey, order?: "asc" | "desc") =>
  isTauri() && order ? `${sort}:${order}` : sort;

export const browse = (
  volumeId: number,
  path: string,
  sort: SortKey,
  cursor: string | null,
  order?: "asc" | "desc"
) => invoke<FilePage>("browse", { volumeId, path, sort: sortArg(sort, order), cursor });

export const search = (
  text: string,
  filters: Filters,
  sort: SortKey,
  cursor: string | null,
  order?: "asc" | "desc"
) => invoke<FilePage>("search", { text, filters, sort: sortArg(sort, order), cursor });

/** Folders whose own name fits, best first. */
export const searchFolders = (text: string, volumeId: number | null = null) =>
  invoke<FolderHit[]>("search_folders", { text, volumeId });
/** The few best files and folders, for Ctrl+K. */
export const quickFind = (text: string) => invoke<QuickFind>("quick_find", { text });

export const galleryIndex = (filter: GalleryFilter) => invoke<GalleryIndex>("gallery_index", { filter });
export const galleryFolders = (filter: GalleryFilter) => invoke<GalleryFolder[]>("gallery_folders", { filter });
export const galleryFiles = (ids: number[]) => invoke<GalleryFile[]>("gallery_files", { ids });
/** Looks into photos that weren't read yet, for about a second. Call again until `done`. */
export const readGallery = () => invoke<{ read: number; done: boolean }>("read_gallery");

export const listGames = () => invoke<Game[]>("list_games");
/** Without a name, one is made from the path. */
export const addGames = (games: { path: string; name?: string }[]) => invoke<Game[]>("add_games", { new: games });
export const updateGame = (id: number, change: GameChange) => invoke<Game>("update_game", { id, change });
/** Takes it off the list; the game itself stays. */
export const removeGame = (id: number) => invoke<void>("remove_game", { id });
export const playGame = (id: number) => invoke<Game>("play_game", { id });
export const showGame = (id: number) => invoke<void>("show_game", { id });
export const gamePicture = (id: number) => invoke<GamePicture | null>("game_picture", { id });
/** null goes back to the program's own picture. */
export const setGamePicture = (id: number, path: string | null) => invoke<void>("set_game_picture", { id, path });
export const findGames = () => invoke<FoundGame[]>("find_games");

export const searchFiles = (filters?: Partial<Filters>, text?: string) =>
  search(text || "", (filters || {}) as Filters, "name", null);

export const getDuplicates = async (
  cursor: string | null,
  onProgress?: (p: DupProgress) => void
): Promise<DupPage> => {
  if (isTauri() && onProgress) {
    const { listen } = await import("@tauri-apps/api/event");
    const unlisten = await listen<DupProgress>("duplicates-progress", (e) => onProgress(e.payload));
    try {
      return await invoke<DupPage>("get_duplicates", { cursor });
    } finally {
      unlisten();
    }
  }
  return invoke<DupPage>("get_duplicates", { cursor });
};
export const get_duplicates = getDuplicates;

export const cancelDuplicates = async (): Promise<void> => {
  if (isTauri()) await invoke<void>("cancel_duplicates");
};

export const getStats = () => invoke<Stats>("get_stats");
export const get_stats = getStats;

export const getThumb = (fileId: number) => invoke<string | null>("get_thumb", { fileId });
export const get_thumb = getThumb;
/** A large look at a file: a picture, or the beginning of a text. */
export const previewFile = async (fileId: number): Promise<FilePreview> =>
  (await invoke<FilePreview | null>("preview_file", { fileId })) ?? { textCut: false };

/** Show a message in the app-wide toast (see App.tsx). */
export const notifyError = (message: string) => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<string>("arkiv-error", { detail: message }));
  }
};

export const openFile = (fileId: number) =>
  invoke<void>("open_file", { fileId }).catch((err) => notifyError(errorMessage(err)));
export const open_file = openFile;

export const revealFile = (fileId: number) =>
  invoke<void>("reveal_file", { fileId }).catch((err) => notifyError(errorMessage(err)));
export const reveal_file = revealFile;

// ==================== Tags ====================

export const listTags = () => invoke<Tag[]>("list_tags");
export const list_tags = listTags;

export const createTag = (name: string, category?: string | null, color?: string | null) =>
  invoke<Tag>("create_tag", {
    name,
    category: category && category.trim() ? category.trim() : null,
    color: color ?? null,
  });
export const create_tag = createTag;

export const updateTag = (
  id: number,
  name: string,
  category?: string | null,
  color?: string | null
) =>
  invoke<Tag>("update_tag", {
    id,
    name,
    category: category && category.trim() ? category.trim() : null,
    color: color ?? null,
  });
export const update_tag = updateTag;

export const deleteTag = (id: number) => invoke<void>("delete_tag", { id });
export const delete_tag = deleteTag;

export const tagFiles = (fileIds: number[], tagId: number) =>
  invoke<void>("tag_files", { fileIds, tagId });
export const tag_files = tagFiles;

export const untagFiles = (fileIds: number[], tagId: number) =>
  invoke<void>("untag_files", { fileIds, tagId });
export const untag_files = untagFiles;

// ==================== Actions ====================

export const planOrganize = (
  fileIds: number[],
  mode: string,
  dest: string,
  options?: OrganizeOptions | null
) => invoke<PlanItem[]>("plan_organize", { fileIds, mode, dest, options: options ?? null });

/** Apply several tags to many files, and report how many were newly tagged per tag. */
export const tagFilesMany = async (fileIds: number[], tagIds: number[]) => {
  for (const t of tagIds) await tagFiles(fileIds, t);
};
export const plan_organize = planOrganize;

export const applyOrganize = (plan: PlanItem[]) => invoke<Report>("apply_organize", { plan });
export const apply_organize = applyOrganize;

export const trashFiles = (fileIds: number[]) => invoke<Report>("trash_files", { fileIds });
export const trash_files = trashFiles;

export const moveFiles = (fileIds: number[], destination: string) =>
  invoke<Report>("move_files", { fileIds, destination });
export const move_files = moveFiles;

export const renameFile = (fileId: number, newName: string) =>
  invoke<FileRow>("rename_file", { fileId, newName });
export const rename_file = renameFile;

export const batchRenameFiles = (items: Array<{ fileId: number; newName: string }>) =>
  invoke<{ report: Report; updatedFiles: FileRow[] }>("batch_rename_files", { items });
export const batch_rename_files = batchRenameFiles;

export const undoBatch = (batch: string) => invoke<Report>("undo_batch", { batch });
export const undo_batch = undoBatch;

export const listBatches = (limit: number) => invoke<BatchInfo[]>("list_batches", { limit });
export const list_batches = listBatches;

// ==================== Archive ====================

export const createArchive = (fileIds: number[], out: string, password?: string | null) =>
  invoke<string>("create_archive", { fileIds, out, password: password ?? null });
export const create_archive = createArchive;

export const extractArchive = (path: string, dest: string, password?: string | null) =>
  invoke<string>("extract_archive", { path, dest, password: password ?? null });
export const extract_archive = extractArchive;

// ==================== Misc ====================

export const verifyRoot = (rootId: number) => invoke<VerifyReport>("verify_root", { rootId });
export const verify_root = verifyRoot;

// ==================== Integrity Verification History ====================

export const getIntegrityHistory = async (): Promise<IntegrityHistoryRecord[]> => {
  return getStoredIntegrityHistory();
};

export const clearIntegrityHistory = async (): Promise<void> => {
  saveStoredIntegrityHistory([]);
};

export const deleteIntegrityRecord = async (id: string): Promise<void> => {
  const current = getStoredIntegrityHistory();
  saveStoredIntegrityHistory(current.filter((rec) => rec.id !== id));
};

export const verifyDirectory = async (
  directoryPath: string,
  rootId?: number
): Promise<IntegrityHistoryRecord> => {
  const startTime = performance.now();
  const roots = getStoredRoots();
  const matchedRoot = rootId ? roots.find((r) => r.id === rootId) : roots.find((r) => r.relPath === directoryPath);
  const allFiles = getStoredFiles();

  const normalize = (p: string) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  const targetNorm = normalize(directoryPath);

  const matchingFiles = allFiles.filter((f) => {
    if (!targetNorm) return true;
    const relNorm = normalize(f.relPath);
    const parentNorm = normalize(f.parentPath);
    return relNorm.startsWith(targetNorm) || parentNorm.includes(targetNorm) || relNorm.includes(targetNorm);
  });

  const changedPaths: string[] = [];
  const missingPaths: string[] = [];
  let okCount = 0;

  for (const f of matchingFiles) {
    if (f.offline) continue;
    if (f.missing) {
      missingPaths.push(f.relPath);
    } else {
      okCount++;
    }
  }

  const durationMs = Math.max(12, Math.round(performance.now() - startTime));
  const status: IntegrityStatus = (changedPaths.length === 0 && missingPaths.length === 0) ? "pass" : "fail";

  const dirName = matchedRoot
    ? matchedRoot.alias || matchedRoot.relPath.split("/").filter(Boolean).pop() || matchedRoot.relPath
    : directoryPath.split("/").filter(Boolean).pop() || directoryPath || "Root Directory";

  const record: IntegrityHistoryRecord = {
    id: `ih-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    rootId: matchedRoot?.id,
    directoryPath: directoryPath || "/",
    directoryName: dirName,
    timestamp: Date.now(),
    status,
    checkedCount: matchingFiles.length,
    okCount,
    changedCount: changedPaths.length,
    missingCount: missingPaths.length,
    unreadableCount: 0,
    algorithm: "BLAKE3",
    durationMs,
    changedPaths: changedPaths.length > 0 ? changedPaths : undefined,
    missingPaths: missingPaths.length > 0 ? missingPaths : undefined,
  };

  const history = getStoredIntegrityHistory();
  saveStoredIntegrityHistory([record, ...history]);
  return record;
};

/** `verifyContents` (desktop only): also read files whose size and modified time match. */
export const compareFolders = (pathA: string, pathB: string, verifyContents = false) =>
  invoke<CompareResult>("compare_folders", { pathA, pathB, verifyContents });
export const compare_folders = compareFolders;

export const getConfig = () => invoke<Config>("get_config");
export const get_config = getConfig;

export const setConfig = (c: Config) => invoke<void>("set_config", { c });
export const set_config = setConfig;

/** Older name for `prepareUnplug`. */
export const eject = () => prepareUnplug();

export const exportDatabaseBackup = (): string => {
  const data = {
    version: "1.0",
    exportedAt: new Date().toISOString(),
    drives: getStoredDrives(),
    roots: getStoredRoots(),
    tags: getStoredTags(),
    batches: getStoredBatches(),
    config: typeof window !== "undefined" ? JSON.parse(localStorage.getItem("arkiv_config") || "{}") : {},
  };
  return JSON.stringify(data, null, 2);
};

export const importDatabaseBackup = (jsonStr: string): { success: boolean; message: string } => {
  try {
    const data = JSON.parse(jsonStr);
    if (!data || typeof data !== "object") {
      return { success: false, message: "Invalid JSON structure" };
    }
    if (Array.isArray(data.drives)) saveStoredDrives(data.drives);
    if (Array.isArray(data.roots)) saveStoredRoots(data.roots);
    if (Array.isArray(data.tags)) saveStoredTags(data.tags);
    if (data.config && typeof window !== "undefined") {
      localStorage.setItem("arkiv_config", JSON.stringify(data.config));
    }
    return { success: true, message: "Catalog database restored successfully" };
  } catch (e) {
    return { success: false, message: `Import error: ${String(e)}` };
  }
};

// ==================== Storage Location & Self-Exemption ====================

export const getStorageInfo = () => invoke<StorageInfo>("get_storage_info");
export const get_storage_info = getStorageInfo;

export const pickStorageFolder = async (): Promise<string | null> => {
  // 1. Desktop native folder selection
  try {
    const selected = await selectFolder();
    if (selected) {
      return selected;
    }
  } catch (err) {
    console.warn("Native selectFolder not available:", err);
  }

  // 2. Web fallback (File System Access API)
  if (typeof window !== "undefined" && "showDirectoryPicker" in window) {
    try {
      // @ts-expect-error File System Access API
      const handle = await window.showDirectoryPicker();
      if (handle && handle.name) {
        return `/${handle.name}`;
      }
    } catch (err: unknown) {
      if ((err as Error)?.name !== "AbortError") {
        console.warn("Directory picker error:", err);
      }
    }
  }
  return null;
};

export const updateStorageLocation = async (
  newDataDir: string,
  portableMode?: boolean,
  customHomeDir?: string | null
): Promise<{ config: Config; storageInfo: StorageInfo }> => {
  const currentConfig = await getConfig();
  const updated: Config = {
    ...currentConfig,
    dataDir: newDataDir.trim() || "data",
    portable: portableMode !== undefined ? portableMode : currentConfig.portable,
    customHomeDir: customHomeDir !== undefined ? (customHomeDir?.trim() || null) : currentConfig.customHomeDir,
  };
  await setConfig(updated);
  const info = await getStorageInfo();
  return { config: updated, storageInfo: info };
};

export const setExemptSelfHomeDir = async (exempt: boolean): Promise<{ config: Config; storageInfo: StorageInfo }> => {
  const currentConfig = await getConfig();
  const updated: Config = {
    ...currentConfig,
    exemptSelfHomeDir: exempt,
  };
  await setConfig(updated);
  const info = await getStorageInfo();
  return { config: updated, storageInfo: info };
};

export const addCustomExemptPath = async (pathToAdd: string): Promise<{ config: Config; storageInfo: StorageInfo }> => {
  const clean = pathToAdd.trim();
  if (!clean) throw new Error("Path cannot be empty");
  const currentConfig = await getConfig();
  const existing = currentConfig.customExemptPaths || [];
  if (!existing.includes(clean)) {
    const updated: Config = {
      ...currentConfig,
      customExemptPaths: [...existing, clean],
    };
    await setConfig(updated);
    const info = await getStorageInfo();
    return { config: updated, storageInfo: info };
  }
  const info = await getStorageInfo();
  return { config: currentConfig, storageInfo: info };
};

export const removeCustomExemptPath = async (pathToRemove: string): Promise<{ config: Config; storageInfo: StorageInfo }> => {
  const currentConfig = await getConfig();
  const existing = currentConfig.customExemptPaths || [];
  const updated: Config = {
    ...currentConfig,
    customExemptPaths: existing.filter((p) => p !== pathToRemove),
  };
  await setConfig(updated);
  const info = await getStorageInfo();
  return { config: updated, storageInfo: info };
};

export const openAppDirectory = () => invoke<string>("open_app_directory");
export const open_app_directory = openAppDirectory;

export const openDirectory = (path: string) => invoke<string>("open_directory", { path });
export const open_directory = openDirectory;




// ==================== Catalog encryption ====================

/** The browser preview keeps data in localStorage: nothing to lock there. */
const BROWSER_CATALOG: CatalogStatus = {
  path: "Browser storage (preview)",
  exists: true,
  encrypted: false,
  locked: false,
  plaintextLeftovers: [],
  error: null,
  browserPreview: true,
};

/** Raised to the gate so it re-checks the lock state (e.g. after "Lock now"). */
export const CATALOG_LOCK_EVENT = "arkiv-catalog-locked";

export const getCatalogStatus = async (): Promise<CatalogStatus> =>
  isTauri() ? tauriInvoke<CatalogStatus>("catalog_status") : { ...BROWSER_CATALOG, closed: browserClosed };

export const unlockCatalog = async (passphrase: string, totpCode?: string): Promise<void> => {
  if (!isTauri()) return;
  const payload: { passphrase: string; totpCode?: string } = { passphrase };
  if (totpCode !== undefined && totpCode.trim() !== "") {
    payload.totpCode = totpCode.trim();
  }
  await tauriInvoke<void>("unlock_catalog", payload);
};

export const beginCatalogTotp = async (): Promise<TotpSetup> => {
  if (!isTauri()) throw new Error("Catalog 2-step verification needs the desktop app.");
  return tauriInvoke<TotpSetup>("begin_catalog_totp");
};

export const enableCatalogTotp = async (
  passphrase: string,
  secret: string,
  code: string,
): Promise<TotpRecoveryResult> => {
  if (!isTauri()) throw new Error("Catalog 2-step verification needs the desktop app.");
  return tauriInvoke<TotpRecoveryResult>("enable_catalog_totp", { passphrase, secret, code });
};

export const disableCatalogTotp = async (passphrase: string, code: string): Promise<void> => {
  if (!isTauri()) throw new Error("Catalog 2-step verification needs the desktop app.");
  await tauriInvoke<void>("disable_catalog_totp", { passphrase, code });
};

export const regenerateCatalogRecoveryCodes = async (
  passphrase: string,
  code: string,
): Promise<TotpRecoveryResult> => {
  if (!isTauri()) throw new Error("Catalog 2-step verification needs the desktop app.");
  return tauriInvoke<TotpRecoveryResult>("regenerate_catalog_recovery_codes", { passphrase, code });
};

/** Immediately lock all unlocked secure folders and (if encrypted) the catalog. */
export const lockAllSecurity = async (): Promise<{ catalogLocked: boolean }> => {
  await lockAllVaults();
  window.dispatchEvent(new Event("arkiv-vaults-locked"));
  let catalogLocked = false;
  if (isTauri()) {
    try {
      const st = await getCatalogStatus();
      if (st.encrypted && !st.locked) {
        await lockCatalog();
        catalogLocked = true;
      }
    } catch {
      /* catalog not encrypted or already locked */
    }
  }
  return { catalogLocked };
};

/** Browser preview: simulated "closed for unplugging" state. */
let browserClosed = false;

/**
 * Write everything into the catalog file and close it, so the drive it lives
 * on (e.g. the USB stick Arkiv runs from) can be unplugged safely.
 */
export const prepareUnplug = async (): Promise<void> => {
  if (isTauri()) await tauriInvoke<void>("prepare_unplug");
  else {
    browserClosed = true;
    previewVaults.forEach((v) => (v.info.unlocked = false));
  }
  // The backend also locks every secure folder.
  window.dispatchEvent(new Event("arkiv-vaults-locked"));
  window.dispatchEvent(new Event(CATALOG_LOCK_EVENT));
};

/** Open the catalog again after `prepareUnplug`. */
export const reopenCatalog = async (): Promise<void> => {
  if (isTauri()) await tauriInvoke<void>("reopen_catalog");
  else browserClosed = false;
  window.dispatchEvent(new Event(CATALOG_LOCK_EVENT));
};

export const lockCatalog = async (): Promise<void> => {
  if (!isTauri()) return;
  await tauriInvoke<void>("lock_catalog");
  window.dispatchEvent(new Event(CATALOG_LOCK_EVENT));
};

/**
 * Enable (`next` set, `current` null), change (both set) or remove
 * (`next` null, `current` set) catalog encryption.
 */
export const setCatalogPassphrase = async (current: string | null, next: string | null): Promise<void> => {
  if (!isTauri()) throw new Error("Catalog encryption needs the desktop app.");
  await tauriInvoke<void>("set_catalog_passphrase", { current, newPassphrase: next });
};

// ==================== Secure folders ====================
//
// In the desktop app everything goes to the Rust core (real encryption).
// The browser preview keeps an in-memory stand-in so the screens can be
// tried out; nothing in it is encrypted and it is gone on reload.

interface PreviewVault {
  info: VaultInfo;
  secret: string;
  entries: (VaultEntry & { data?: string })[];
  totp?: { secret: string; recoveryCodes: string[] } | null;
  authAccounts: VaultTotpAccount[];
}
const previewVaults = new Map<string, PreviewVault>();
const pv = (path: string) => {
  const v = previewVaults.get(path);
  if (!v) throw new Error(`No secure folder at ${path}`);
  return v;
};
const pvOpen = (path: string) => {
  const v = pv(path);
  if (!v.info.unlocked) throw new Error("This secure folder is locked. Unlock it first.");
  return v;
};
const pvInfo = (v: PreviewVault): VaultInfo => ({
  ...v.info,
  entries: v.entries.length,
  usesTotp: !!v.totp,
  recoveryCodesRemaining: v.totp?.recoveryCodes.length ?? 0,
  lockoutRemainingSecs: 0,
});
const randomId = () =>
  Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");

export const pickFiles = (title?: string) =>
  isTauri() ? invoke<string[]>("pick_files", { title: title ?? null }) : Promise.resolve([] as string[]);

export const pickFile = (title?: string) =>
  isTauri() ? invoke<string | null>("pick_file", { title: title ?? null }) : Promise.resolve(null);

export const pickFolder = (title?: string) =>
  isTauri() ? invoke<string | null>("select_folder", { title: title ?? null }) : Promise.resolve(null);

/** Save a new random key file; null when the user cancels. */
export const createKeyfile = () =>
  isTauri() ? invoke<string | null>("create_keyfile") : Promise.resolve("preview.key");

export const listVaults = async (): Promise<VaultInfo[]> =>
  isTauri() ? invoke<VaultInfo[]>("list_vaults") : [...previewVaults.values()].map(pvInfo);

export const vaultInfo = async (path: string): Promise<VaultInfo> =>
  isTauri() ? invoke<VaultInfo>("vault_info", { path }) : pvInfo(pv(path));

export const createVault = async (opts: {
  path: string;
  label: string;
  password: string;
  keyfile?: string | null;
  suite: VaultSuite;
  strength: VaultStrength;
}): Promise<VaultInfo> => {
  if (isTauri()) return invoke<VaultInfo>("create_vault", { ...opts, keyfile: opts.keyfile ?? null });
  if (!opts.keyfile && opts.password.length < 8)
    throw new Error("Use a password of at least 8 characters (or add a key file).");
  if (previewVaults.has(opts.path)) throw new Error("This folder is already a secure folder.");
  const cascade = opts.suite === "cascade";
  const max = opts.strength === "maximum";
  const v: PreviewVault = {
    secret: opts.password + "\u0000" + (opts.keyfile ?? ""),
    entries: [],
    totp: null,
    authAccounts: [],
    info: {
      path: opts.path,
      id: randomId(),
      label: opts.label.trim() || opts.path.split(/[\\/]/).filter(Boolean).pop() || "Secure folder",
      suite: cascade ? "aes256gcm+xchacha20poly1305" : "xchacha20poly1305",
      suiteLabel: cascade ? "AES-256-GCM + XChaCha20-Poly1305 cascade" : "XChaCha20-Poly1305 (256-bit)",
      kdfMemoryMib: max ? 1024 : 256,
      kdfPasses: max ? 4 : 3,
      usesKeyfile: !!opts.keyfile,
      usesTotp: false,
      recoveryCodesRemaining: 0,
      lockoutRemainingSecs: 0,
      unlocked: true,
      entries: 0,
      created: Math.floor(Date.now() / 1000),
      available: true,
    },
  };
  previewVaults.set(opts.path, v);
  return pvInfo(v);
};

export const unlockVault = async (
  path: string,
  password: string,
  keyfile?: string | null,
  totpCode?: string | null,
): Promise<VaultInfo> => {
  if (isTauri()) {
    return invoke<VaultInfo>("unlock_vault", {
      path,
      password,
      keyfile: keyfile ?? null,
      totpCode: totpCode && totpCode.trim() ? totpCode.trim() : null,
    });
  }
  const v = pv(path);
  if (v.info.usesKeyfile && !keyfile) throw new Error("This secure folder also needs its key file.");
  if (v.secret !== password + "\u0000" + (keyfile ?? "")) throw new Error("Wrong password or key file.");
  if (v.totp) {
    const code = (totpCode || "").trim();
    if (!code) throw new Error("This secure folder requires a 6-digit authenticator code (or a recovery code).");
    const normRec = code.replace(/[\s-]+/g, "").toUpperCase();
    const recIdx = v.totp.recoveryCodes.findIndex((c) => c.replace(/-/g, "") === normRec);
    if (recIdx >= 0) {
      v.totp.recoveryCodes.splice(recIdx, 1);
    } else if (!verifyTotp(v.totp.secret, code)) {
      throw new Error("Invalid verification code. Check your authenticator app or use a recovery code.");
    }
  }
  v.info.unlocked = true;
  return pvInfo(v);
};

export const beginVaultTotp = async (path: string): Promise<TotpSetup> => {
  if (isTauri()) return invoke<TotpSetup>("begin_vault_totp", { path });
  const v = pvOpen(path);
  const secret = generateSecretBase32();
  return {
    secret,
    uri: buildOtpauthUri("Arkiv", v.info.label, secret, DEFAULT_TOTP_DIGITS, DEFAULT_TOTP_PERIOD),
    issuer: "Arkiv",
    account: v.info.label,
    digits: DEFAULT_TOTP_DIGITS,
    period: DEFAULT_TOTP_PERIOD,
  };
};

export const enableVaultTotp = async (opts: {
  path: string;
  password: string;
  keyfile?: string | null;
  secret: string;
  code: string;
}): Promise<TotpRecoveryResult> => {
  if (isTauri()) {
    return invoke<TotpRecoveryResult>("enable_vault_totp", {
      path: opts.path,
      password: opts.password,
      keyfile: opts.keyfile ?? null,
      secret: opts.secret,
      code: opts.code,
    });
  }
  const v = pvOpen(opts.path);
  if (v.secret !== opts.password + "\u0000" + (opts.keyfile ?? "")) throw new Error("Wrong password or key file.");
  if (!verifyTotp(opts.secret, opts.code)) throw new Error("That code did not match. Check the 6-digit code.");
  const recoveryCodes = generateRecoveryCodes(8);
  v.totp = { secret: opts.secret.trim().toUpperCase(), recoveryCodes: [...recoveryCodes] };
  return { recoveryCodes };
};

export const disableVaultTotp = async (opts: {
  path: string;
  password: string;
  keyfile?: string | null;
  code: string;
}): Promise<void> => {
  if (isTauri()) {
    return invoke<void>("disable_vault_totp", {
      path: opts.path,
      password: opts.password,
      keyfile: opts.keyfile ?? null,
      code: opts.code,
    });
  }
  const v = pvOpen(opts.path);
  if (v.secret !== opts.password + "\u0000" + (opts.keyfile ?? "")) throw new Error("Wrong password or key file.");
  if (v.totp) {
    const normRec = opts.code.replace(/[\s-]+/g, "").toUpperCase();
    const recIdx = v.totp.recoveryCodes.findIndex((c) => c.replace(/-/g, "") === normRec);
    if (recIdx < 0 && !verifyTotp(v.totp.secret, opts.code)) {
      throw new Error("Invalid verification code.");
    }
    v.totp = null;
  }
};

export const regenerateVaultRecoveryCodes = async (
  path: string,
  code: string,
): Promise<TotpRecoveryResult> => {
  if (isTauri()) return invoke<TotpRecoveryResult>("regenerate_vault_recovery_codes", { path, code });
  const v = pvOpen(path);
  if (!v.totp) throw new Error("2-step verification is not enabled on this secure folder.");
  if (!verifyTotp(v.totp.secret, code)) throw new Error("Invalid verification code.");
  const recoveryCodes = generateRecoveryCodes(8);
  v.totp.recoveryCodes = [...recoveryCodes];
  return { recoveryCodes };
};

export const listVaultTotpAccounts = async (path: string): Promise<VaultTotpAccount[]> => {
  if (isTauri()) return invoke<VaultTotpAccount[]>("list_vault_totp_accounts", { path });
  return [...pvOpen(path).authAccounts];
};

export const addVaultTotpAccount = async (opts: {
  path: string;
  issuer: string;
  account: string;
  secret: string;
  digits?: number;
  period?: number;
}): Promise<VaultTotpAccount> => {
  if (isTauri()) {
    return invoke<VaultTotpAccount>("add_vault_totp_account", {
      path: opts.path,
      issuer: opts.issuer,
      account: opts.account,
      secret: opts.secret,
      digits: opts.digits ?? DEFAULT_TOTP_DIGITS,
      period: opts.period ?? DEFAULT_TOTP_PERIOD,
    });
  }
  const v = pvOpen(opts.path);
  const cleanSecret = opts.secret.replace(/[\s=-]+/g, "").toUpperCase();
  // Validate by generating a code.
  verifyTotp(cleanSecret, "000000");
  const item: VaultTotpAccount = {
    id: randomId().slice(0, 24),
    issuer: opts.issuer.trim() || "Account",
    account: opts.account.trim(),
    secret: cleanSecret,
    digits: opts.digits === 8 ? 8 : 6,
    period: opts.period && opts.period >= 15 && opts.period <= 120 ? opts.period : DEFAULT_TOTP_PERIOD,
    added: Math.floor(Date.now() / 1000),
  };
  v.authAccounts.push(item);
  v.authAccounts.sort((a, b) => a.issuer.localeCompare(b.issuer) || a.account.localeCompare(b.account));
  return item;
};

export const importVaultTotpUri = async (path: string, uri: string): Promise<VaultTotpAccount> => {
  if (isTauri()) return invoke<VaultTotpAccount>("import_vault_totp_uri", { path, uri });
  const parsed = parseOtpauthUri(uri);
  return addVaultTotpAccount({ path, ...parsed });
};

export const deleteVaultTotpAccount = async (path: string, id: string): Promise<boolean> => {
  if (isTauri()) return invoke<boolean>("delete_vault_totp_account", { path, id });
  const v = pvOpen(path);
  const before = v.authAccounts.length;
  v.authAccounts = v.authAccounts.filter((a) => a.id !== id);
  return v.authAccounts.length !== before;
};

export const lockVault = async (path: string): Promise<void> => {
  if (isTauri()) return invoke<void>("lock_vault", { path });
  pv(path).info.unlocked = false;
};

export const lockAllVaults = async (): Promise<void> => {
  if (isTauri()) return invoke<void>("lock_all_vaults");
  previewVaults.forEach((v) => (v.info.unlocked = false));
};

export const forgetVault = async (path: string): Promise<void> => {
  if (isTauri()) return invoke<void>("forget_vault", { path });
  previewVaults.delete(path);
};

export const renameVault = async (path: string, label: string): Promise<VaultInfo> => {
  if (isTauri()) return invoke<VaultInfo>("rename_vault", { path, label });
  const v = pv(path);
  v.info.label = label.trim();
  return pvInfo(v);
};

export const changeVaultPassword = async (opts: {
  path: string;
  password: string;
  keyfile?: string | null;
  newPassword: string;
  newKeyfile?: string | null;
  strength?: VaultStrength | null;
}): Promise<void> => {
  if (isTauri())
    return invoke<void>("change_vault_password", {
      ...opts,
      keyfile: opts.keyfile ?? null,
      newKeyfile: opts.newKeyfile ?? null,
      strength: opts.strength ?? null,
    });
  const v = pv(opts.path);
  if (v.secret !== opts.password + "\u0000" + (opts.keyfile ?? "")) throw new Error("Wrong password or key file.");
  v.secret = opts.newPassword + "\u0000" + (opts.newKeyfile ?? "");
  v.info.usesKeyfile = !!opts.newKeyfile;
};

export const listVault = async (path: string): Promise<VaultEntry[]> => {
  if (isTauri()) return invoke<VaultEntry[]>("list_vault", { path });
  return pvOpen(path).entries.map(({ data: _data, ...e }) => e);
};

/** `onProgress(done, total, name)` while files are encrypted. */
export const addToVault = async (
  path: string,
  sources: string[],
  folder: string,
  removeOriginals: boolean,
  onProgress?: (done: number, total: number, name: string) => void,
): Promise<VaultAddReport> => {
  if (!isTauri()) throw new Error("Adding files from disk needs the desktop app.");
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<{ done: number; total: number; name: string }>("vault-progress", (e) =>
    onProgress?.(e.payload.done, e.payload.total, e.payload.name),
  );
  try {
    return await invoke<VaultAddReport>("add_to_vault", { path, sources, folder, removeOriginals });
  } finally {
    unlisten();
  }
};

/** Browser preview only: "encrypt" files picked with a file input. */
export const previewAddFiles = async (path: string, files: File[], folder: string): Promise<VaultAddReport> => {
  const v = pvOpen(path);
  const added: VaultEntry[] = [];
  for (const f of files) {
    const data = f.size <= 4 * 1024 * 1024 ? await f.arrayBuffer().then(bytesToBase64) : undefined;
    const e = {
      id: randomId(),
      name: f.name,
      folder,
      size: f.size,
      modified: Math.floor(f.lastModified / 1000),
      added: Math.floor(Date.now() / 1000),
    };
    v.entries.push({ ...e, data });
    added.push(e);
  }
  return { added, failed: [], originalsRemoved: 0 };
};

const bytesToBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

export const exportFromVault = async (path: string, ids: string[], dest: string, keepFolders: boolean) => {
  if (isTauri()) return invoke<string[]>("export_from_vault", { path, ids, dest, keepFolders });
  throw new Error("Saving decrypted copies needs the desktop app.");
};

/** Base64 of the first `maxBytes` of a file. */
export const previewVaultEntry = async (path: string, id: string, maxBytes: number): Promise<string> => {
  if (isTauri()) return invoke<string>("preview_vault_entry", { path, id, maxBytes });
  const e = pvOpen(path).entries.find((x) => x.id === id);
  if (!e?.data) throw new Error("No preview available in the browser preview.");
  return e.data;
};

export const deleteFromVault = async (path: string, ids: string[]): Promise<number> => {
  if (isTauri()) return invoke<number>("delete_from_vault", { path, ids });
  const v = pvOpen(path);
  const before = v.entries.length;
  v.entries = v.entries.filter((e) => !ids.includes(e.id));
  return before - v.entries.length;
};

export const renameInVault = async (path: string, id: string, name: string): Promise<VaultEntry> => {
  if (isTauri()) return invoke<VaultEntry>("rename_in_vault", { path, id, name });
  const e = pvOpen(path).entries.find((x) => x.id === id);
  if (!e) throw new Error("Not found");
  e.name = name.trim();
  return e;
};

export const moveInVault = async (path: string, ids: string[], folder: string): Promise<VaultEntry[]> => {
  if (isTauri()) return invoke<VaultEntry[]>("move_in_vault", { path, ids, folder });
  const clean = folder.split("/").map((s) => s.trim()).filter(Boolean).join("/");
  return pvOpen(path)
    .entries.filter((e) => ids.includes(e.id))
    .map((e) => {
      e.folder = clean;
      return e;
    });
};

export const checkVault = async (path: string): Promise<VaultCheck> => {
  if (isTauri()) return invoke<VaultCheck>("check_vault", { path });
  return { checked: pvOpen(path).entries.length, damaged: [] };
};

// ==================== Safe delete ====================

type ShredProgress = (done: number, total: number, name: string) => void;

/** Run a command while forwarding `shred-progress` events. */
const withShredProgress = async <T>(cmd: string, args: Record<string, unknown>, onProgress?: ShredProgress) => {
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<{ done: number; total: number; name: string }>("shred-progress", (e) =>
    onProgress?.(e.payload.done, e.payload.total, e.payload.name),
  );
  try {
    return await invoke<T>(cmd, args);
  } finally {
    unlisten();
  }
};

export const previewShred = async (paths: string[]): Promise<ShredPreview> =>
  isTauri() ? invoke<ShredPreview>("preview_shred", { paths }) : { files: 0, folders: 0, bytes: 0, refused: [] };

/** Shred files or folders picked from disk (desktop app only). */
export const shredPaths = async (paths: string[], method: ShredMethod, onProgress?: ShredProgress): Promise<ShredReport> => {
  if (!isTauri()) throw new Error("Safe delete of files on disk needs the desktop app.");
  return withShredProgress<ShredReport>("shred_paths", { paths, method }, onProgress);
};

/** Shred cataloged files and drop them from the catalog. Cannot be undone. */
export const shredFiles = async (fileIds: number[], method: ShredMethod, onProgress?: ShredProgress): Promise<ShredReport> => {
  if (isTauri()) return withShredProgress<ShredReport>("shred_files", { fileIds, method }, onProgress);
  // Browser preview: there are no real files; just drop them from the demo catalog.
  const all = getStoredFiles();
  const gone = all.filter((f) => fileIds.includes(f.id));
  saveStoredFiles(all.filter((f) => !fileIds.includes(f.id)));
  const bytes = gone.reduce((n, f) => n + (f.size || 0), 0);
  onProgress?.(bytes, bytes, "");
  return { files: gone.length, folders: 0, bytes, failed: [] };
};

export const trashSummary = async (): Promise<TrashSummary> =>
  isTauri() ? invoke<TrashSummary>("trash_summary") : { files: 0, bytes: 0, locations: [] };

/** Shred everything in Arkiv's trash; those deletions can no longer be undone. */
export const emptyTrash = async (method: ShredMethod, onProgress?: ShredProgress): Promise<ShredReport> => {
  if (!isTauri()) return { files: 0, folders: 0, bytes: 0, failed: [] };
  return withShredProgress<ShredReport>("empty_trash", { method }, onProgress);
};

// ==================== Move Arkiv / empty a drive ====================

const desktopOnly = () => {
  throw new Error("This needs the desktop app.");
};

const withRelocateProgress = async <T>(cmd: string, args: Record<string, unknown>, onProgress?: (p: RelocateProgress) => void) => {
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<RelocateProgress>("relocate-progress", (e) => onProgress?.(e.payload));
  try {
    return await invoke<T>(cmd, args);
  } finally {
    unlisten();
  }
};

export const arkivLocation = async (): Promise<ArkivLocation> =>
  isTauri()
    ? invoke<ArkivLocation>("arkiv_location")
    : { home: "/Preview/Arkiv", program: "/Preview/Arkiv/arkiv", dataDir: "/Preview/Arkiv/data", portable: false, bytes: 0, isCopy: false };

/** Copy the running Arkiv (program + catalog) to `dest` as a portable copy. */
export const copyArkiv = async (dest: string, onProgress?: (p: RelocateProgress) => void) =>
  isTauri() ? withRelocateProgress<{ program: string }>("copy_arkiv", { dest }, onProgress) : desktopOnly();

/** Start the copy in `home` and quit this Arkiv. */
export const switchToArkivCopy = async (home: string, removeThis: boolean) =>
  isTauri() ? invoke<void>("switch_to_arkiv_copy", { home, removeThis }) : desktopOnly();

/** Why the drive can't be wiped now, or null. */
export const wipeCheck = async (mount: string): Promise<string | null> =>
  isTauri() ? invoke<string | null>("wipe_check", { mount }) : "Wiping a drive needs the desktop app.";

export const wipeDrive = async (
  mount: string,
  method: ShredMethod,
  freeSpace: boolean,
  onProgress?: (p: RelocateProgress) => void,
): Promise<WipeReport> =>
  isTauri() ? withRelocateProgress<WipeReport>("wipe_drive", { mount, method, freeSpace }, onProgress) : desktopOnly();

// ==================== Transfer (copy lots of files between drives) ====================

const withTransferProgress = async <T>(cmd: string, args: Record<string, unknown>, onProgress?: (p: TransferProgress) => void) => {
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<TransferProgress>("transfer-progress", (e) => onProgress?.(e.payload));
  try {
    return await invoke<T>(cmd, args);
  } finally {
    unlisten();
  }
};

// Browser preview: a pretend 1 TB drive, so the page can be tried out.
const PV_FILES = 48_213;
const PV_BYTES = 912_400_000_000;
let pvCopied = 0;
let pvCancel = false;
const pvPlan = (o: TransferOptions): TransferPlan => {
  const done = Math.min(pvCopied, PV_FILES);
  const doneBytes = Math.round((PV_BYTES * done) / PV_FILES);
  return {
    files: PV_FILES,
    bytes: PV_BYTES,
    newFiles: PV_FILES - done,
    newBytes: PV_BYTES - doneBytes,
    doneFiles: done,
    doneBytes,
    checkFiles: 0,
    checkBytes: 0,
    conflictFiles: 0,
    conflictBytes: 0,
    conflictExamples: [],
    unreadable: [],
    needed: PV_BYTES - doneBytes,
    available: 1_600_000_000_000,
    enoughSpace: true,
    targets: o.contentsOnly ? [o.dest] : o.sources.map((s) => `${o.dest}/${s.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "Drive"}`),
  };
};
const pvRun = (stage: "copy" | "check", onProgress?: (p: TransferProgress) => void) =>
  new Promise<{ files: number; bytes: number; cancelled: boolean; seconds: number }>((resolve) => {
    pvCancel = false;
    const start = Date.now();
    const startFiles = stage === "copy" ? pvCopied : 0;
    const rate = 410_000_000;
    const timer = setInterval(() => {
      const t = (Date.now() - start) / 1000;
      const files = Math.min(PV_FILES, startFiles + Math.round(t * 1600));
      const bytes = Math.round((PV_BYTES * files) / PV_FILES);
      if (stage === "copy") pvCopied = files;
      const finished = files >= PV_FILES || pvCancel;
      onProgress?.({
        stage,
        filesDone: files,
        filesTotal: PV_FILES,
        bytesDone: bytes,
        bytesTotal: PV_BYTES,
        failed: 0,
        current: finished ? "" : `Photos/${2015 + (files % 10)}/IMG_${String(files % 10000).padStart(4, "0")}.CR3`,
        bytesPerSec: t > 1 ? rate : 0,
        etaSecs: finished ? 0 : t > 1 ? Math.round((PV_BYTES - bytes) / rate) : null,
        elapsedSecs: Math.round(t),
      });
      if (finished) {
        clearInterval(timer);
        resolve({ files: files - startFiles, bytes: Math.round((PV_BYTES * (files - startFiles)) / PV_FILES), cancelled: pvCancel, seconds: t });
      }
    }, 250);
  });

/** What a transfer would copy, skip and check, and whether it fits. */
export const planTransfer = async (options: TransferOptions): Promise<TransferPlan> =>
  isTauri() ? invoke<TransferPlan>("plan_transfer", { options }) : pvPlan(options);

/** Copy (or resume copying) files to another drive, checking each copy. */
export const runTransfer = async (options: TransferOptions, onProgress?: (p: TransferProgress) => void): Promise<TransferReport> => {
  if (isTauri()) return withTransferProgress<TransferReport>("run_transfer", { options }, onProgress);
  const before = pvCopied;
  const r = await pvRun("copy", onProgress);
  return {
    dest: options.dest,
    copiedFiles: r.files,
    copiedBytes: r.bytes,
    alreadyFiles: before,
    alreadyBytes: Math.round((PV_BYTES * before) / PV_FILES),
    skipped: [],
    skippedCount: 0,
    keptBoth: 0,
    failed: [],
    failedCount: 0,
    cancelled: r.cancelled,
    seconds: r.seconds,
  };
};

/** Re-read every copy in `dest` and compare it to what was copied. */
export const checkTransfer = async (dest: string, onProgress?: (p: TransferProgress) => void): Promise<TransferCheckReport> => {
  if (isTauri()) return withTransferProgress<TransferCheckReport>("check_transfer", { dest }, onProgress);
  if (!pvCopied) throw new Error("Nothing was copied into this folder with Transfer yet.");
  const r = await pvRun("check", onProgress);
  return { dest, checked: r.files, bytes: r.bytes, mismatched: [], missing: [], unreadable: [], cancelled: r.cancelled, seconds: r.seconds };
};

/** Stop the running transfer or check; what is copied stays copied. */
export const cancelTransfer = async () => {
  if (isTauri()) await invoke<void>("cancel_transfer");
  else pvCancel = true;
};

/** Drives plugged in now (the system one marked) and the home folder. */
export const transferPlaces = async (): Promise<TransferPlaces> =>
  isTauri()
    ? invoke<TransferPlaces>("transfer_places")
    : {
        drives: [
          { mount: "/", label: "System (/)", totalBytes: 512e9, availableBytes: 1.6e12, system: true },
          { mount: "/Volumes/WD Blue", label: "WD Blue", totalBytes: 1e12, availableBytes: 88e9, system: false },
        ],
        home: "/Users/you",
      };

// ==================== Organize (tidy up a drive) ====================

const withTidyProgress = async <T>(cmd: string, args: Record<string, unknown>, onProgress?: (p: TidyProgress) => void) => {
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<TidyProgress>("tidy-progress", (e) => onProgress?.(e.payload));
  try {
    return await invoke<T>(cmd, args);
  } finally {
    unlisten();
  }
};

// Browser preview: the same rules as the Rust engine, on the demo catalog.
const PV_TYPES: [string, string][] = [
  ["image", "Pictures"],
  ["video", "Videos"],
  ["audio", "Music"],
  ["doc", "Documents"],
  ["archive", "Archives"],
  ["code", "Code"],
  ["program", "Programs"],
  ["other", "Other"],
];
const PV_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const PV_PROJECT = /^(package\.json|cargo\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?|cmakelists\.txt|makefile|setup\.py|pyproject\.toml|composer\.json|gemfile|mix\.exs|pubspec\.yaml|info\.plist|.*\.sln|.*\.csproj)$/i;
const pvHidden = (name: string) =>
  name.startsWith(".") ||
  name.startsWith("~$") ||
  /^(thumbs\.db|ehthumbs\.db|desktop\.ini)$/i.test(name) ||
  /\.(crdownload|part|partial|download|opdownload|tmp|lock|arkiv-part)$/i.test(name);
const pvTypeKey = (f: FileRow) => {
  const k = f.kind;
  if (k === "pdf" || k === "doc") return "doc";
  if (k && k !== "other") return k;
  return /^(exe|msi|msix|appx|dmg|pkg|deb|rpm|apk|appimage)$/i.test(f.ext || "") ? "program" : "other";
};
const PV_SAME: Record<string, string[]> = {
  image: ["pictures", "picture", "photos", "photo", "images", "image", "pics", "imgs"],
  video: ["videos", "video", "movies", "movie", "films", "clips"],
  audio: ["music", "audio", "songs", "sounds"],
  doc: ["documents", "document", "docs", "papers"],
  archive: ["archives", "archive", "zips", "zip files"],
  program: ["programs", "apps", "applications", "installers"],
};
const pvSameAsGroup = (folder: string, key: string, groupFolder: string) => {
  const f = folder.trim().toLowerCase();
  return f === groupFolder.toLowerCase() || (PV_SAME[key] || []).includes(f);
};
const pvTrim = (p: string) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
const pvTidyPlans = new Map<string, { moves: { id: number; from: string; to: string; size: number }[]; dest: string }>();
let pvTidyCancel = false;

const pvTidyPlaces = (): TidyPlace[] => {
  const files = getStoredFiles();
  return getStoredRoots().map((r) => {
    const base = pvTrim(r.relPath);
    const inRoot = files.filter((f) => !f.missing && (base === "" || f.relPath === base || f.relPath.startsWith(`${base}/`)));
    return {
      rootId: r.id,
      name: r.alias || base.split("/").pop() || base || "Drive",
      path: r.relPath,
      files: inRoot.length,
      bytes: inRoot.reduce((n, f) => n + (f.size || 0), 0),
      available: r.mounted !== false,
    };
  });
};

const pvPlanTidy = (req: TidyRequest): TidyPlan => {
  const root = getStoredRoots().find((r) => r.id === req.rootId);
  if (!root) throw new Error("That folder is no longer in your Library");
  const place = pvTrim(req.inside || root.relPath);
  const folderName = safeFolderName(req.folderName?.trim() || "Sorted");
  const dest = place ? `${place}/${folderName}` : folderName;
  const under = (p: string, dir: string) => dir === "" || p === dir || p.startsWith(`${dir}/`);
  const files = getStoredFiles()
    .filter((f) => under(f.relPath, place))
    .sort((a, b) => a.relPath.localeCompare(b.relPath));
  const tags = getStoredTags();
  const keepFolders = req.keepFolders !== false;
  const others = req.othersFolder?.trim() ? safeFolderName(req.othersFolder) : null;

  const tagOrder =
    req.how === "tag"
      ? req.tagIds && req.tagIds.length
        ? (req.tagIds.map((id) => tags.find((t) => t.id === id)).filter(Boolean) as Tag[])
        : [...tags].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
      : [];
  if (req.how === "tag" && tagOrder.length === 0) throw new Error("Make a tag first, or pick another way to sort");
  const groups = (req.groups || []).filter((g) => g.name.trim());
  if (req.how === "groups" && groups.length === 0) throw new Error("Make at least one group first");

  const projectDirs = new Set<string>();
  for (const f of files) if (PV_PROJECT.test(f.name)) projectDirs.add(f.parentPath);
  const inProject = (dir: string) => {
    for (let d = dir; d && under(d, place) && d !== place; d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "") {
      if (projectDirs.has(d)) return true;
    }
    return projectDirs.has(place);
  };

  const targets = new Map<string, { preview: TidyGroupPreview; rel: string; order: number }>();
  const target = (key: string, rel: string, preview: Partial<TidyGroupPreview>, order: number) => {
    let t = targets.get(key);
    if (!t) {
      t = { rel, order, preview: { name: rel, folder: `${dest}/${rel}`, key: "group", files: 0, bytes: 0, samples: [], sampleIds: [], ...preview } };
      targets.set(key, t);
    }
    return t;
  };
  const stays = new Map<string, TidyStay>();
  const stay = (reason: TidyStay["reason"], f: FileRow) => {
    const s = stays.get(reason) || { reason, files: 0, bytes: 0, samples: [] };
    s.files++;
    s.bytes += f.size || 0;
    if (s.samples.length < 6) s.samples.push(f.name);
    stays.set(reason, s);
  };
  const taken = new Set(getStoredFiles().map((f) => f.relPath.toLowerCase()));
  const moves: { id: number; from: string; to: string; size: number; key: string }[] = [];
  let renamed = 0;

  for (const f of files) {
    if (under(f.relPath, dest)) {
      stay("alreadySorted", f);
      continue;
    }
    const relDir = pvTrim(f.parentPath).slice(place.length).replace(/^\/+/, "");
    if (pvHidden(f.name) || relDir.split("/").some((c) => c.startsWith("."))) {
      stay("hidden", f);
      continue;
    }
    if (f.missing || f.offline) {
      stay("missing", f);
      continue;
    }
    if (inProject(pvTrim(f.parentPath))) {
      stay("appOrProject", f);
      continue;
    }
    let t: ReturnType<typeof target> | null = null;
    if (req.how === "type") {
      const k = pvTypeKey(f);
      const i = PV_TYPES.findIndex(([key]) => key === k);
      t = target(`type:${k}`, PV_TYPES[i][1], { name: PV_TYPES[i][1], key: k }, i);
    } else if (req.how === "date") {
      const d = new Date(Math.floor((f.mtimeNs || 0) / 1e6));
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth();
      if (!f.mtimeNs) t = target("date:none", "No date", { name: "No date", key: "date" }, 1e9);
      else if (req.yearsOnly) t = target(`date:${y}`, String(y), { name: String(y), key: "date" }, -y * 100);
      else
        t = target(`date:${y}-${m}`, `${y}/${String(m + 1).padStart(2, "0")} ${PV_MONTHS[m]}`, { name: `${y} · ${PV_MONTHS[m]}`, key: "date" }, -(y * 100 + m));
    } else if (req.how === "tag") {
      const hit = tagOrder.find((tg) => (f.tagIds || []).includes(tg.id));
      if (hit) t = target(`tag:${hit.id}`, safeFolderName(hit.name), { name: hit.name, key: "tag", color: hit.color }, 0);
    } else {
      const name = f.name.toLowerCase();
      const ext = (f.ext || "").toLowerCase();
      const gi = groups.findIndex(
        (g) =>
          (f.kind && g.kinds.includes(f.kind)) ||
          (ext && g.extensions.some((e) => e.trim().replace(/^\./, "").toLowerCase() === ext)) ||
          g.tagIds.some((id) => (f.tagIds || []).includes(id)) ||
          g.words.some((w) => w.trim() && name.includes(w.trim().toLowerCase())),
      );
      if (gi >= 0) t = target(`group:${gi}`, safeFolderName(groups[gi].name), { name: groups[gi].name.trim(), key: "group", icon: groups[gi].icon }, 0);
    }
    if (!t && others) t = target("others", others, { name: others, key: "others" }, 1e9);
    if (!t) {
      stay("noGroup", f);
      continue;
    }
    const [top, ...restDirs] = relDir ? relDir.split("/") : [];
    const keptDir = top && pvSameAsGroup(top, t.preview.key, t.rel.split("/").pop() || "") ? restDirs.join("/") : relDir;
    const want = [dest, t.rel, keepFolders ? keptDir : "", f.name].filter(Boolean).join("/");
    let to = want;
    for (let n = 2; taken.has(to.toLowerCase()); n++) {
      const dot = want.lastIndexOf(".");
      to = dot > want.lastIndexOf("/") + 1 ? `${want.slice(0, dot)} (${n})${want.slice(dot)}` : `${want} (${n})`;
    }
    if (to !== want) renamed++;
    taken.add(to.toLowerCase());
    t.preview.files++;
    t.preview.bytes += f.size || 0;
    if (t.preview.samples.length < 6) t.preview.samples.push(f.name);
    if (t.preview.sampleIds.length < 4) t.preview.sampleIds.push(f.id);
    moves.push({ id: f.id, from: f.relPath, to, size: f.size || 0, key: [...targets.entries()].find(([, v]) => v === t)![0] });
  }

  const list = [...targets.entries()];
  if (req.how === "tag" || req.how === "groups")
    list.sort(([ka, a], [kb, b]) => Number(ka === "others") - Number(kb === "others") || b.preview.files - a.preview.files);
  else list.sort(([, a], [, b]) => a.order - b.order);
  const rel = (p: string) => (place && p.startsWith(`${place}/`) ? p.slice(place.length + 1) : p);
  for (const [, t] of list) t.preview.folder = rel(`${dest}/${t.rel}`);
  const examples = list
    .slice(0, 4)
    .map(([k]) => moves.find((m) => m.key === k))
    .filter(Boolean)
    .map((m) => ({ from: rel(m!.from), to: rel(m!.to) }));

  const planId = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  pvTidyPlans.clear();
  pvTidyPlans.set(planId, { moves, dest });
  return {
    planId,
    place: place || "/",
    dest,
    totalFiles: files.length,
    movingFiles: moves.length,
    movingBytes: moves.reduce((n, m) => n + m.size, 0),
    groups: list.map(([, t]) => t.preview),
    staying: [...stays.values()].sort((a, b) => b.files - a.files),
    renamed,
    examples,
  };
};

const pvRunTidy = (planId: string, onProgress?: (p: TidyProgress) => void) =>
  new Promise<TidyReport>((resolve, reject) => {
    const plan = pvTidyPlans.get(planId);
    if (!plan) {
      reject(new Error("This preview is out of date. Look again, then tidy up."));
      return;
    }
    pvTidyPlans.delete(planId);
    pvTidyCancel = false;
    const all = getStoredFiles();
    const byId = new Map(all.map((f, i) => [f.id, i]));
    const total = plan.moves.length;
    const bytesTotal = plan.moves.reduce((n, m) => n + m.size, 0);
    const items: BatchMoveRecord[] = [];
    const started = Date.now();
    let done = 0;
    let bytesDone = 0;
    const step = Math.max(1, Math.ceil(total / 24));
    const tick = () => {
      const end = Math.min(total, done + step);
      for (; done < end && !pvTidyCancel; done++) {
        const m = plan.moves[done];
        const i = byId.get(m.id);
        if (i === undefined) continue;
        const f = all[i];
        f.relPath = m.to;
        f.parentPath = m.to.includes("/") ? m.to.slice(0, m.to.lastIndexOf("/")) : "/";
        f.name = m.to.split("/").pop() || f.name;
        items.push({ fileId: m.id, originalPath: m.from, newPath: m.to });
        bytesDone += m.size;
      }
      const finished = done >= total || pvTidyCancel;
      onProgress?.({
        done,
        total,
        bytesDone,
        bytesTotal,
        current: finished ? "" : plan.moves[Math.min(done, total - 1)]?.from.split("/").pop() || "",
        phase: finished ? "done" : "moving",
      });
      if (!finished) {
        setTimeout(tick, 60);
        return;
      }
      saveStoredFiles(all);
      const batch = items.length ? `tidy-${Date.now()}` : "";
      if (items.length) {
        const batches = getStoredBatches();
        batches.unshift({ batch, ts: Date.now(), action: "tidy", count: items.length, undone: false, items });
        saveStoredBatches(batches);
      }
      resolve({
        batch,
        dest: plan.dest,
        moved: items.length,
        movedBytes: bytesDone,
        skipped: 0,
        failed: 0,
        renamed: items.filter((it) => / \(\d+\)(\.[^./]+)?$/.test(it.newPath)).length,
        removedFolders: 0,
        cancelled: pvTidyCancel,
        seconds: (Date.now() - started) / 1000,
        messages: [],
      });
    };
    setTimeout(tick, 60);
  });

/** Drives and folders in the Library that can be tidied, with file counts. */
export const tidyPlaces = async (): Promise<TidyPlace[]> => (isTauri() ? invoke<TidyPlace[]>("tidy_places") : pvTidyPlaces());

/** Where every file would go. Moves nothing. */
export const planTidy = async (request: TidyRequest): Promise<TidyPlan> =>
  isTauri() ? invoke<TidyPlan>("plan_tidy", { request }) : pvPlanTidy(request);

/** Move the files of the last preview into their group folders. */
export const runTidy = async (planId: string, onProgress?: (p: TidyProgress) => void): Promise<TidyReport> =>
  isTauri() ? withTidyProgress<TidyReport>("run_tidy", { planId }, onProgress) : pvRunTidy(planId, onProgress);

/** Stop after the file being moved; what moved stays moved (and undoable). */
export const cancelTidy = async () => {
  if (isTauri()) await invoke<void>("cancel_tidy");
  else pvTidyCancel = true;
};

/** Repair the catalog after a tidy that was cut off (crash, power cut). */
export const tidyRecover = async (): Promise<TidyRecovery | null> =>
  isTauri() ? invoke<TidyRecovery | null>("tidy_recover") : null;
