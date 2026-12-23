import type { DupGroup, FileRow } from "./types";

export type KeepStrategy = "oldest" | "newest" | "shortestPath" | "longestPath";
export type GroupSort = "wasted" | "size" | "count" | "name";

/** Normalized folder location of a file for display and grouping. */
export const folderOf = (f: FileRow): string => {
  const p = (f.parentPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return p ? `/${p}` : "/";
};

/**
 * Pick the single copy to keep for a duplicate set according to `strategy`.
 * Always deterministic via `id` tie-breaking.
 */
export const pickKeeper = (files: FileRow[], strategy: KeepStrategy = "oldest"): FileRow => {
  if (files.length === 0) {
    throw new Error("pickKeeper called with an empty file list");
  }
  const sorted = [...files].sort((a, b) => {
    switch (strategy) {
      case "newest":
        return b.mtimeNs - a.mtimeNs || a.relPath.length - b.relPath.length || a.id - b.id;
      case "shortestPath":
        return a.relPath.length - b.relPath.length || a.mtimeNs - b.mtimeNs || a.id - b.id;
      case "longestPath":
        return b.relPath.length - a.relPath.length || a.mtimeNs - b.mtimeNs || a.id - b.id;
      case "oldest":
      default:
        return a.mtimeNs - b.mtimeNs || a.relPath.length - b.relPath.length || a.id - b.id;
    }
  });
  return sorted[0];
};

/** Select every copy except the keeper in each group. */
export const selectByStrategy = (groups: DupGroup[], strategy: KeepStrategy): Set<number> => {
  const next = new Set<number>();
  for (const g of groups) {
    if (g.files.length < 2) continue;
    const keep = pickKeeper(g.files, strategy);
    for (const f of g.files) {
      if (f.id !== keep.id) next.add(f.id);
    }
  }
  return next;
};

/**
 * Keep only `keepFileId` unselected inside `group`, and mark all other copies
 * in that group for removal. Preserves selections in all other groups.
 */
export const selectKeepOnly = (
  group: DupGroup,
  keepFileId: number,
  prev: ReadonlySet<number>
): Set<number> => {
  const next = new Set(prev);
  for (const f of group.files) {
    if (f.id === keepFileId) next.delete(f.id);
    else next.add(f.id);
  }
  return next;
};

/**
 * Select copies living directly inside `folder` across `groups`, strictly
 * guaranteeing that at least one copy of every group remains unselected.
 */
export const selectInFolder = (
  groups: DupGroup[],
  folder: string,
  prev: ReadonlySet<number>
): Set<number> => {
  const next = new Set(prev);
  for (const g of groups) {
    if (g.files.length < 2) continue;
    const matching = g.files.filter((f) => folderOf(f) === folder);
    if (matching.length === 0) continue;

    // Start from existing unchecked files outside this folder.
    const alreadyUncheckedOutside = g.files.filter(
      (f) => folderOf(f) !== folder && !next.has(f.id)
    );
    const keepId =
      alreadyUncheckedOutside.length > 0
        ? null
        : (() => {
            const currentlyUnchecked = g.files.filter((f) => !next.has(f.id));
            const pool = currentlyUnchecked.length > 0 ? currentlyUnchecked : g.files;
            return pickKeeper(pool, "oldest").id;
          })();

    for (const f of matching) {
      if (keepId !== null && f.id === keepId) {
        next.delete(f.id);
        continue;
      }
      next.add(f.id);
    }

    // Final safety guard: ensure at least one copy in the group stays unchecked.
    const uncheckedCount = g.files.reduce((n, f) => n + (next.has(f.id) ? 0 : 1), 0);
    if (uncheckedCount === 0) {
      next.delete(pickKeeper(g.files, "oldest").id);
    }
  }
  return next;
};

/**
 * Optimistically remove trashed file IDs from loaded groups, recomputing
 * `count` and `wasted` and dropping sets with fewer than 2 remaining copies.
 */
export const pruneTrashedFromGroups = (
  groups: DupGroup[],
  trashedIds: ReadonlySet<number>
): DupGroup[] => {
  if (trashedIds.size === 0) return groups;
  const result: DupGroup[] = [];
  for (const g of groups) {
    const remaining = g.files.filter((f) => !trashedIds.has(f.id));
    if (remaining.length < 2) continue;
    if (remaining.length === g.files.length) {
      result.push(g);
    } else {
      const count = remaining.length;
      result.push({
        ...g,
        files: remaining,
        count,
        wasted: g.size * (count - 1),
      });
    }
  }
  return result;
};

export interface DuplicateFolderSummary {
  folder: string;
  removableFiles: number;
  removableBytes: number;
}

/**
 * Compute top folders ranked by removable duplicate bytes.
 * If all `k` copies of a group reside in the same folder, counts `k - 1`
 * removable copies rather than `k` so the safety invariant is reflected.
 */
export const computeDuplicateFolders = (groups: DupGroup[]): DuplicateFolderSummary[] => {
  const stats = new Map<string, { removableFiles: number; removableBytes: number }>();

  for (const g of groups) {
    if (g.files.length < 2) continue;
    const countsInFolder = new Map<string, number>();
    for (const f of g.files) {
      const dir = folderOf(f);
      countsInFolder.set(dir, (countsInFolder.get(dir) || 0) + 1);
    }
    for (const [dir, n] of countsInFolder.entries()) {
      const removable = Math.min(n, g.files.length - 1);
      if (removable <= 0) continue;
      const cur = stats.get(dir) || { removableFiles: 0, removableBytes: 0 };
      cur.removableFiles += removable;
      cur.removableBytes += removable * g.size;
      stats.set(dir, cur);
    }
  }

  return Array.from(stats.entries())
    .map(([folder, v]) => ({ folder, ...v }))
    .sort((a, b) => b.removableBytes - a.removableBytes || b.removableFiles - a.removableFiles || a.folder.localeCompare(b.folder));
};

/** Precomputed lowercase search haystack for instant group filtering. */
export const buildGroupSearchText = (group: DupGroup): string => {
  const parts: string[] = [group.hash.slice(0, 12).toLowerCase()];
  for (const f of group.files) {
    parts.push(f.name.toLowerCase(), f.relPath.toLowerCase());
    if (f.ext) parts.push(f.ext.toLowerCase());
  }
  return parts.join("\n");
};
