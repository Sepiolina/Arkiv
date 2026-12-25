import type { DupGroup, FileRow } from "./types";

export type KeepStrategy =
  | "best"
  | "oldest"
  | "newest"
  | "shortestPath"
  | "longestPath"
  | "cleanName"
  | "mostTagged";

export type GroupSort = "wasted" | "size" | "count" | "name";
export type LocationFilter = "all" | "sameFolder" | "crossFolder" | "crossDrive";
export type TriageFilter = "all" | "undecided" | "selected" | "ignored";

/** Normalized folder location of a file for display and grouping. */
export const folderOf = (f: FileRow): string => {
  const p = (f.parentPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return p ? `/${p}` : "/";
};

/**
 * Heuristic check for auto-numbered or copy-suffixed filenames such as
 * `photo (1).jpg`, `report - Copy.pdf`, `Copy of notes.txt`, or `img_copy2.png`.
 */
export const isCopyLikeName = (name: string): boolean => {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return (
    /^copy(?:\s*\(\d+\))?\s+of\s+/i.test(stem) ||
    /\s*\(\d+\)\s*$/.test(stem) ||
    /[\s_-]+copy(?:\s*\d+|\s*\(\d+\))?\s*$/i.test(stem) ||
    /\s+-\s+copy(?:\s*\(\d+\))?\s*$/i.test(stem)
  );
};

/** Folders where files land by themselves, rather than being put away. */
const LANDING_FOLDER = /(^|\/)(downloads?|desktop|inbox|temp|tmp|new folder( \(\d+\))?|backups?|old)(\/|$)/i;

/** How little a copy looks like the one to keep: 0 is best. */
const extraCopyScore = (f: FileRow): number =>
  (f.tagIds?.length ? 0 : 4) + (isCopyLikeName(f.name) ? 2 : 0) + (LANDING_FOLDER.test(folderOf(f)) ? 1 : 0);

/** Test whether `fileFolder` matches `targetFolder` directly or as a descendant. */
export const isFolderMatch = (
  fileFolder: string,
  targetFolder: string,
  includeSubfolders = false
): boolean => {
  if (fileFolder === targetFolder) return true;
  if (!includeSubfolders) return false;
  if (targetFolder === "/") return true;
  return fileFolder.startsWith(`${targetFolder}/`);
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
      case "best":
        return (
          extraCopyScore(a) - extraCopyScore(b) ||
          a.mtimeNs - b.mtimeNs ||
          a.relPath.length - b.relPath.length ||
          a.id - b.id
        );
      case "newest":
        return b.mtimeNs - a.mtimeNs || a.relPath.length - b.relPath.length || a.id - b.id;
      case "shortestPath":
        return a.relPath.length - b.relPath.length || a.mtimeNs - b.mtimeNs || a.id - b.id;
      case "longestPath":
        return b.relPath.length - a.relPath.length || a.mtimeNs - b.mtimeNs || a.id - b.id;
      case "cleanName": {
        const copyDiff = Number(isCopyLikeName(a.name)) - Number(isCopyLikeName(b.name));
        return (
          copyDiff ||
          a.name.length - b.name.length ||
          a.mtimeNs - b.mtimeNs ||
          a.relPath.length - b.relPath.length ||
          a.id - b.id
        );
      }
      case "mostTagged": {
        const tagDiff = (b.tagIds?.length ?? 0) - (a.tagIds?.length ?? 0);
        const copyDiff = Number(isCopyLikeName(a.name)) - Number(isCopyLikeName(b.name));
        return (
          tagDiff ||
          copyDiff ||
          a.mtimeNs - b.mtimeNs ||
          a.relPath.length - b.relPath.length ||
          a.id - b.id
        );
      }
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
 * "Clean up for me": in every set nothing is picked in yet, pick the extra
 * copies and leave the best one. Each drive keeps a copy, because the one on
 * the other drive may be the backup. Sets the person already decided on stay
 * as they are.
 */
export const pickExtras = (groups: DupGroup[], prev: ReadonlySet<number>): Set<number> => {
  const next = new Set(prev);
  for (const g of groups) {
    if (g.files.some((f) => prev.has(f.id))) continue;
    const perDrive = new Map<number, FileRow[]>();
    for (const f of g.files) {
      const list = perDrive.get(f.volumeId);
      if (list) list.push(f);
      else perDrive.set(f.volumeId, [f]);
    }
    for (const files of perDrive.values()) {
      if (files.length < 2) continue;
      const keep = pickKeeper(files, "best").id;
      for (const f of files) if (f.id !== keep) next.add(f.id);
    }
  }
  return next;
};

/** `group` with only `files` left in it. */
const withFiles = (group: DupGroup, files: FileRow[]): DupGroup => ({
  ...group,
  files,
  count: files.length,
  wasted: group.size * Math.max(0, files.length - 1),
});

/**
 * Leave system and app files out of the sets. A set that has fewer than two
 * other copies is dropped, so a file of the person's own is never called an
 * extra of a program's copy.
 */
export const leaveOutSystemFiles = (groups: DupGroup[]): DupGroup[] => {
  const result: DupGroup[] = [];
  for (const g of groups) {
    if (!g.systemIds?.length) {
      result.push(g);
      continue;
    }
    const system = new Set(g.systemIds);
    const own = g.files.filter((f) => !system.has(f.id));
    if (own.length >= 2) result.push(own.length === g.files.length ? g : withFiles(g, own));
  }
  return result;
};

/** Preview how many files and bytes a strategy will select across `groups`. */
export const computeStrategyStats = (
  groups: DupGroup[],
  strategy: KeepStrategy
): { files: number; bytes: number; groups: number } => {
  let files = 0;
  let bytes = 0;
  let groupCount = 0;
  for (const g of groups) {
    if (g.files.length < 2) continue;
    // Every strategy selects `g.files.length - 1` copies; for mostTagged we still
    // select all extra copies per group (keeping the most tagged one).
    const extra = g.files.length - 1;
    files += extra;
    bytes += extra * g.size;
    groupCount += 1;
  }
  void strategy;
  return { files, bytes, groups: groupCount };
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
 * Select copies living inside `folder` across `groups`, strictly
 * guaranteeing that at least one copy of every group remains unselected.
 */
export const selectInFolder = (
  groups: DupGroup[],
  folder: string,
  prev: ReadonlySet<number>,
  includeSubfolders = false
): Set<number> => {
  const next = new Set(prev);
  for (const g of groups) {
    if (g.files.length < 2) continue;
    const matching = g.files.filter((f) => isFolderMatch(folderOf(f), folder, includeSubfolders));
    if (matching.length === 0) continue;

    // Start from existing unchecked files outside this folder.
    const alreadyUncheckedOutside = g.files.filter(
      (f) => !isFolderMatch(folderOf(f), folder, includeSubfolders) && !next.has(f.id)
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
 * Prefer keeping copies inside `folder`: for every group that has at least one
 * copy inside `folder`, keep one (or all) inside `folder` and select copies
 * outside `folder` for removal. Never selects every copy in a group.
 */
export const selectPreferFolder = (
  groups: DupGroup[],
  folder: string,
  prev: ReadonlySet<number>,
  includeSubfolders = false
): Set<number> => {
  const next = new Set(prev);
  for (const g of groups) {
    if (g.files.length < 2) continue;
    const inside = g.files.filter((f) => isFolderMatch(folderOf(f), folder, includeSubfolders));
    const outside = g.files.filter((f) => !isFolderMatch(folderOf(f), folder, includeSubfolders));
    if (inside.length === 0 || outside.length === 0) continue;

    // Ensure at least one inside copy stays unselected.
    const anyInsideKept = inside.some((f) => !next.has(f.id));
    if (!anyInsideKept) {
      next.delete(pickKeeper(inside, "oldest").id);
    }
    for (const f of outside) {
      next.add(f.id);
    }
  }
  return next;
};

/**
 * Select copies residing on `volumeId` while guaranteeing at least one copy
 * remains unselected in every group.
 */
export const selectInVolume = (
  groups: DupGroup[],
  volumeId: number,
  prev: ReadonlySet<number>
): Set<number> => {
  const next = new Set(prev);
  for (const g of groups) {
    if (g.files.length < 2) continue;
    const onVol = g.files.filter((f) => f.volumeId === volumeId);
    if (onVol.length === 0) continue;

    const keptElsewhere = g.files.some((f) => f.volumeId !== volumeId && !next.has(f.id));
    const keepId = keptElsewhere
      ? null
      : (() => {
          const currentlyUnchecked = g.files.filter((f) => !next.has(f.id));
          const pool = currentlyUnchecked.length > 0 ? currentlyUnchecked : g.files;
          return pickKeeper(pool, "oldest").id;
        })();

    for (const f of onVol) {
      if (keepId !== null && f.id === keepId) {
        next.delete(f.id);
      } else {
        next.add(f.id);
      }
    }

    const uncheckedCount = g.files.reduce((n, f) => n + (next.has(f.id) ? 0 : 1), 0);
    if (uncheckedCount === 0) {
      next.delete(pickKeeper(g.files, "oldest").id);
    }
  }
  return next;
};

/**
 * Prefer keeping copies on `volumeId` and select siblings on other drives.
 */
export const selectPreferVolume = (
  groups: DupGroup[],
  volumeId: number,
  prev: ReadonlySet<number>
): Set<number> => {
  const next = new Set(prev);
  for (const g of groups) {
    if (g.files.length < 2) continue;
    const onVol = g.files.filter((f) => f.volumeId === volumeId);
    const otherVol = g.files.filter((f) => f.volumeId !== volumeId);
    if (onVol.length === 0 || otherVol.length === 0) continue;

    if (!onVol.some((f) => !next.has(f.id))) {
      next.delete(pickKeeper(onVol, "oldest").id);
    }
    for (const f of otherVol) {
      next.add(f.id);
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
    result.push(remaining.length === g.files.length ? g : withFiles(g, remaining));
  }
  return result;
};

export interface DuplicateFolderSummary {
  folder: string;
  removableFiles: number;
  removableBytes: number;
}

export interface FolderCleanupSummary extends DuplicateFolderSummary {
  groupCount: number;
  preferKeepRemovableFiles: number;
  preferKeepRemovableBytes: number;
}

export interface VolumeDuplicateSummary {
  volumeId: number;
  removableFiles: number;
  removableBytes: number;
  groupCount: number;
  preferKeepRemovableFiles: number;
  preferKeepRemovableBytes: number;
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
    .sort(
      (a, b) =>
        b.removableBytes - a.removableBytes ||
        b.removableFiles - a.removableFiles ||
        a.folder.localeCompare(b.folder)
    );
};

/**
 * Detailed folder cleanup summary supporting either direct folder matching or
 * ancestor subtree rollups, including both "remove here" and "keep here" savings.
 */
export const computeFolderCleanupStats = (
  groups: DupGroup[],
  includeSubfolders = false
): FolderCleanupSummary[] => {
  const stats = new Map<
    string,
    {
      removableFiles: number;
      removableBytes: number;
      groupCount: number;
      preferKeepRemovableFiles: number;
      preferKeepRemovableBytes: number;
    }
  >();

  for (const g of groups) {
    if (g.files.length < 2) continue;

    // Collect candidate folders for this group (direct folders, plus ancestors if subtree mode).
    const counts = new Map<string, number>();
    for (const f of g.files) {
      const dir = folderOf(f);
      if (!includeSubfolders) {
        counts.set(dir, (counts.get(dir) || 0) + 1);
      } else {
        const ancestors = new Set<string>([dir]);
        if (dir !== "/") {
          const parts = dir.slice(1).split("/");
          for (let i = 1; i < parts.length; i++) {
            ancestors.add(`/${parts.slice(0, i).join("/")}`);
          }
        }
        for (const anc of ancestors) {
          counts.set(anc, (counts.get(anc) || 0) + 1);
        }
      }
    }

    for (const [dir, inCount] of counts.entries()) {
      const removable = Math.min(inCount, g.files.length - 1);
      if (removable <= 0) continue;
      const outside = g.files.length - inCount;
      const cur = stats.get(dir) || {
        removableFiles: 0,
        removableBytes: 0,
        groupCount: 0,
        preferKeepRemovableFiles: 0,
        preferKeepRemovableBytes: 0,
      };
      cur.removableFiles += removable;
      cur.removableBytes += removable * g.size;
      cur.groupCount += 1;
      if (outside > 0) {
        cur.preferKeepRemovableFiles += outside;
        cur.preferKeepRemovableBytes += outside * g.size;
      }
      stats.set(dir, cur);
    }
  }

  return Array.from(stats.entries())
    .map(([folder, v]) => ({ folder, ...v }))
    .sort(
      (a, b) =>
        b.removableBytes - a.removableBytes ||
        b.removableFiles - a.removableFiles ||
        a.folder.localeCompare(b.folder)
    );
};

/** Compute per-volume duplicate metrics when duplicates span multiple drives. */
export const computeVolumeSummaries = (groups: DupGroup[]): VolumeDuplicateSummary[] => {
  const stats = new Map<
    number,
    {
      removableFiles: number;
      removableBytes: number;
      groupCount: number;
      preferKeepRemovableFiles: number;
      preferKeepRemovableBytes: number;
    }
  >();

  for (const g of groups) {
    if (g.files.length < 2) continue;
    const byVol = new Map<number, number>();
    for (const f of g.files) {
      byVol.set(f.volumeId, (byVol.get(f.volumeId) || 0) + 1);
    }
    for (const [volId, inVol] of byVol.entries()) {
      const removable = Math.min(inVol, g.files.length - 1);
      if (removable <= 0) continue;
      const outside = g.files.length - inVol;
      const cur = stats.get(volId) || {
        removableFiles: 0,
        removableBytes: 0,
        groupCount: 0,
        preferKeepRemovableFiles: 0,
        preferKeepRemovableBytes: 0,
      };
      cur.removableFiles += removable;
      cur.removableBytes += removable * g.size;
      cur.groupCount += 1;
      if (outside > 0) {
        cur.preferKeepRemovableFiles += outside;
        cur.preferKeepRemovableBytes += outside * g.size;
      }
      stats.set(volId, cur);
    }
  }

  return Array.from(stats.entries())
    .map(([volumeId, v]) => ({ volumeId, ...v }))
    .sort((a, b) => b.removableBytes - a.removableBytes || a.volumeId - b.volumeId);
};

/** Classify whether a group's copies live in one folder, different folders, or different drives. */
export const classifyGroupLocation = (
  group: DupGroup
): "sameFolder" | "crossFolder" | "crossDrive" => {
  const volumes = new Set<number>();
  const folders = new Set<string>();
  for (const f of group.files) {
    volumes.add(f.volumeId);
    folders.add(`${f.volumeId}:${folderOf(f)}`);
  }
  if (volumes.size > 1) return "crossDrive";
  if (folders.size > 1) return "crossFolder";
  return "sameFolder";
};

export interface PathHighlight {
  prefix: string;
  diff: string;
  suffix: string;
}

/**
 * Split each file's folder path into shared prefix, differing middle, and shared suffix
 * segments so users can immediately see how sibling copies differ in location.
 */
export const computePathHighlights = (files: FileRow[]): Map<number, PathHighlight> => {
  const map = new Map<number, PathHighlight>();
  if (files.length === 0) return map;

  const segLists = files.map((f) => {
    const dir = folderOf(f);
    return dir === "/" ? [] : dir.slice(1).split("/");
  });

  if (files.length === 1) {
    map.set(files[0].id, { prefix: "", diff: folderOf(files[0]), suffix: "" });
    return map;
  }

  const allSame = segLists.every(
    (s) => s.length === segLists[0].length && s.every((v, i) => v === segLists[0][i])
  );
  if (allSame) {
    const full = folderOf(files[0]);
    for (const f of files) {
      map.set(f.id, { prefix: full, diff: "", suffix: "" });
    }
    return map;
  }

  let prefixLen = 0;
  const minLen = Math.min(...segLists.map((s) => s.length));
  while (
    prefixLen < minLen &&
    segLists.every((s) => s[prefixLen] === segLists[0][prefixLen])
  ) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    segLists.every(
      (s) => s[s.length - 1 - suffixLen] === segLists[0][segLists[0].length - 1 - suffixLen]
    )
  ) {
    suffixLen++;
  }

  for (let i = 0; i < files.length; i++) {
    const segs = segLists[i];
    const pre = segs.slice(0, prefixLen);
    const mid = segs.slice(prefixLen, segs.length - suffixLen);
    const suf = suffixLen > 0 ? segs.slice(segs.length - suffixLen) : [];

    const prefix = pre.length > 0 ? `/${pre.join("/")}` : "";
    const diff = mid.length > 0 ? `/${mid.join("/")}` : pre.length === 0 && suf.length === 0 ? "/" : "";
    const suffix = suf.length > 0 ? `/${suf.join("/")}` : "";
    map.set(files[i].id, { prefix, diff, suffix });
  }

  return map;
};

export interface TagTransferPlan {
  /** Grouped by tagId: which kept file IDs should receive this tag before trashing. */
  transfers: { tagId: number; targetFileIds: number[] }[];
  uniqueTagIds: number[];
  affectedGroups: number;
}

/**
 * Find tags that exist on selected-for-trash copies but are missing from the
 * kept copies in the same duplicate group, so tags can be preserved before trashing.
 */
export const findTagTransferCandidates = (
  groups: DupGroup[],
  selectedIds: ReadonlySet<number>
): TagTransferPlan => {
  const byTag = new Map<number, Set<number>>();
  let affectedGroups = 0;

  for (const g of groups) {
    const trashed = g.files.filter((f) => selectedIds.has(f.id));
    if (trashed.length === 0) continue;
    const kept = g.files.filter((f) => !selectedIds.has(f.id));
    if (kept.length === 0) continue;

    const trashedTags = new Set<number>();
    for (const f of trashed) {
      for (const tid of f.tagIds || []) trashedTags.add(tid);
    }
    if (trashedTags.size === 0) continue;

    let groupNeedsTransfer = false;
    for (const tid of trashedTags) {
      for (const kf of kept) {
        if (!(kf.tagIds || []).includes(tid)) {
          let set = byTag.get(tid);
          if (!set) {
            set = new Set<number>();
            byTag.set(tid, set);
          }
          set.add(kf.id);
          groupNeedsTransfer = true;
        }
      }
    }
    if (groupNeedsTransfer) affectedGroups++;
  }

  const transfers = Array.from(byTag.entries()).map(([tagId, set]) => ({
    tagId,
    targetFileIds: Array.from(set),
  }));
  return {
    transfers,
    uniqueTagIds: transfers.map((t) => t.tagId),
    affectedGroups,
  };
};

/** Group selected duplicate files by their folder for pre-trash review. */
export const buildFolderBreakdown = (
  groups: DupGroup[],
  selectedIds: ReadonlySet<number>
): { folder: string; count: number; bytes: number }[] => {
  const map = new Map<string, { count: number; bytes: number }>();
  for (const g of groups) {
    for (const f of g.files) {
      if (!selectedIds.has(f.id)) continue;
      const dir = folderOf(f);
      const cur = map.get(dir) || { count: 0, bytes: 0 };
      cur.count += 1;
      cur.bytes += f.size;
      map.set(dir, cur);
    }
  }
  return Array.from(map.entries())
    .map(([folder, v]) => ({ folder, ...v }))
    .sort((a, b) => b.bytes - a.bytes || b.count - a.count || a.folder.localeCompare(b.folder));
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
