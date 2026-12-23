import React, {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  Folder,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  cancelDuplicates,
  errorMessage,
  getDuplicates,
  openFile,
  revealFile,
  trashFiles,
} from "../api";
import { Confirm } from "../components/Confirm";
import { Empty } from "../components/Empty";
import { FileDetailModal } from "../components/FileDetailModal";
import {
  GroupSort,
  KeepStrategy,
  buildGroupSearchText,
  computeDuplicateFolders,
  folderOf,
  pickKeeper,
  pruneTrashedFromGroups,
  selectByStrategy,
  selectInFolder,
  selectKeepOnly,
} from "../duplicatesUtils";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { getCachedThumb, requestThumbs, subscribeThumbs } from "../thumbLoader";
import { describeReport, notifyCatalogChanged, useCatalogChanged, useToast } from "../toast";
import type { DupGroup, DupProgress, FileRow, Kind } from "../types";

const MAX_COLLAPSED_COPIES = 5;
const EXPAND_THRESHOLD = 6;

const KIND_LABELS: Record<Kind, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  pdf: "PDFs",
  doc: "Docs",
  archive: "Archives",
  code: "Code",
  other: "Other",
};

const KIND_BADGE_STYLE: Record<Kind, string> = {
  image: "bg-blue-950/70 border-blue-800/70 text-blue-300",
  video: "bg-purple-950/70 border-purple-800/70 text-purple-300",
  audio: "bg-amber-950/70 border-amber-800/70 text-amber-300",
  pdf: "bg-red-950/70 border-red-800/70 text-red-300",
  doc: "bg-neutral-800 border-neutral-700 text-neutral-300",
  archive: "bg-amber-950/70 border-amber-800/70 text-amber-300",
  code: "bg-emerald-950/70 border-emerald-800/70 text-emerald-300",
  other: "bg-neutral-800 border-neutral-700 text-neutral-400",
};

const STRATEGY_ITEMS: { id: KeepStrategy; label: string; hint: string }[] = [
  { id: "oldest", label: "Keep oldest", hint: "Select newer copies for removal" },
  { id: "newest", label: "Keep newest", hint: "Select older copies for removal" },
  { id: "shortestPath", label: "Keep shortest path", hint: "Keep top-level / shorter folder paths" },
  { id: "longestPath", label: "Keep deepest folder", hint: "Keep organized / nested copies" },
];

/** Browser preview can't read file contents, so its groups only share a size. */
const isSizeOnly = (g: DupGroup) => g.hash.startsWith("size-");

const groupKind = (g: DupGroup): Kind => g.files[0]?.kind ?? "other";

const thumbCandidateOf = (g: DupGroup): FileRow | undefined =>
  g.files.find((f) => f.hasThumb && !f.offline && !f.missing);

const phaseLabel = (phase: DupProgress["phase"]): string => {
  switch (phase) {
    case "scanning":
      return "Finding files with matching sizes…";
    case "metadata":
      return "Checking file timestamps and availability…";
    case "fingerprinting":
      return "Comparing quick fingerprints of large files…";
    case "hashing":
      return "Comparing full file contents…";
    case "finalizing":
      return "Caching results and grouping duplicates…";
    case "cancelled":
      return "Scan cancelled";
    case "done":
      return "Scan complete";
  }
};

interface GroupCardProps {
  group: DupGroup;
  selected: Set<number>;
  collapsed: boolean;
  expandedAllCopies: boolean;
  thumbUrl: string | null | undefined;
  onToggleFile: (group: DupGroup, fileId: number) => void;
  onKeepOnly: (group: DupGroup, fileId: number) => void;
  onKeepOldestInGroup: (group: DupGroup) => void;
  onClearGroup: (group: DupGroup) => void;
  onToggleCollapse: (hash: string) => void;
  onExpandCopies: (hash: string) => void;
  onInspect: (file: FileRow) => void;
}

const GroupCard = memo(
  function GroupCard({
    group,
    selected,
    collapsed,
    expandedAllCopies,
    thumbUrl,
    onToggleFile,
    onKeepOnly,
    onKeepOldestInGroup,
    onClearGroup,
    onToggleCollapse,
    onExpandCopies,
    onInspect,
  }: GroupCardProps) {
    const checkedCount = group.files.reduce((n, f) => n + (selected.has(f.id) ? 1 : 0), 0);
    const kind = groupKind(group);
    const GroupIcon = getKindIcon(kind);
    const primaryFile = group.files[0];
    const title = primaryFile?.name || "Duplicate file";
    const distinctNames = useMemo(() => new Set(group.files.map((f) => f.name)).size, [group.files]);

    const { oldestId, newestId } = useMemo(() => {
      if (group.files.length < 2) return { oldestId: null, newestId: null };
      const old = pickKeeper(group.files, "oldest");
      const fresh = pickKeeper(group.files, "newest");
      return {
        oldestId: old.mtimeNs !== fresh.mtimeNs ? old.id : null,
        newestId: old.mtimeNs !== fresh.mtimeNs ? fresh.id : null,
      };
    }, [group.files]);

    const shouldCap = !expandedAllCopies && group.files.length > EXPAND_THRESHOLD;
    const shownFiles = shouldCap ? group.files.slice(0, MAX_COLLAPSED_COPIES) : group.files;
    const hiddenCount = shouldCap ? group.files.length - MAX_COLLAPSED_COPIES : 0;
    const hiddenCheckedCount = shouldCap
      ? group.files.slice(MAX_COLLAPSED_COPIES).reduce((n, f) => n + (selected.has(f.id) ? 1 : 0), 0)
      : 0;

    return (
      <div
        className={`bg-neutral-900/70 border rounded-xl overflow-hidden transition-colors ${
          checkedCount > 0
            ? "border-red-900/60 shadow-xs"
            : "border-neutral-800 hover:border-neutral-700/90"
        }`}
      >
        {/* Group Header */}
        <div
          className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5 bg-neutral-900/90 ${
            collapsed ? "" : "border-b border-neutral-800/80"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => onToggleCollapse(group.hash)}
              aria-label={collapsed ? `Expand ${title}` : `Collapse ${title}`}
              aria-expanded={!collapsed}
              className="p-1 rounded-md text-neutral-500 hover:text-neutral-200 hover:bg-neutral-800 transition-colors shrink-0 cursor-pointer"
            >
              {collapsed ? (
                <ChevronRight className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

            {thumbUrl ? (
              <button
                type="button"
                onClick={() => primaryFile && onInspect(primaryFile)}
                title="Inspect file details"
                className="w-10 h-10 rounded-lg overflow-hidden border border-neutral-700/80 bg-neutral-950 shrink-0 cursor-pointer hover:border-emerald-500/60 transition-colors"
              >
                <img
                  src={thumbUrl}
                  alt={title}
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => primaryFile && onInspect(primaryFile)}
                title="Inspect file details"
                className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 cursor-pointer hover:brightness-110 transition-all ${KIND_BADGE_STYLE[kind]}`}
              >
                <GroupIcon className="w-4 h-4" />
              </button>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-semibold text-xs text-neutral-100 truncate" title={title}>
                  {title}
                </span>
                {checkedCount > 0 && (
                  <span className="shrink-0 px-1.5 py-px rounded-full bg-red-950/70 border border-red-800/70 text-[10px] font-medium text-red-300 tabular-nums">
                    {checkedCount}/{group.files.length} selected
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-neutral-400 mt-0.5 tabular-nums">
                <span>
                  {isSizeOnly(group)
                    ? `${group.count} files · same size only`
                    : `${group.count} identical copies`}
                </span>
                {distinctNames > 1 && (
                  <>
                    <span className="text-neutral-600" aria-hidden="true">·</span>
                    <span>{distinctNames} different names</span>
                  </>
                )}
                <span className="text-neutral-600" aria-hidden="true">·</span>
                <span>{formatBytes(group.size)} each</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="px-2 py-0.5 rounded-md bg-emerald-950/70 border border-emerald-800/70 text-[11px] font-semibold text-emerald-300 tabular-nums">
              Save {formatBytes(group.wasted)}
            </span>
            {checkedCount > 0 ? (
              <button
                type="button"
                onClick={() => onClearGroup(group)}
                className="px-2 py-1 rounded-md border border-neutral-700/80 bg-neutral-800/60 hover:bg-neutral-800 text-[11px] text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer"
              >
                Clear
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onKeepOldestInGroup(group)}
                title="Keep oldest copy and select the rest for removal"
                className="px-2 py-1 rounded-md border border-neutral-700/80 bg-neutral-800/60 hover:bg-neutral-800 text-[11px] text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer"
              >
                Keep oldest
              </button>
            )}
          </div>
        </div>

        {/* Copies */}
        {!collapsed && (
          <div className="divide-y divide-neutral-800/50">
            {shownFiles.map((file) => {
              const isChecked = selected.has(file.id);
              const isLastUnchecked = !isChecked && checkedCount >= group.files.length - 1;
              const Icon = getKindIcon(file.kind);
              const fullPath = file.absPath || file.relPath;
              const isOldest = file.id === oldestId;
              const isNewest = file.id === newestId;

              return (
                <div
                  key={file.id}
                  onClick={() => !isLastUnchecked && onToggleFile(group, file.id)}
                  className={`group/row relative flex items-center gap-2.5 py-2 pl-3 pr-2.5 transition-colors ${
                    isLastUnchecked ? "cursor-default" : "cursor-pointer"
                  } ${
                    isChecked
                      ? "bg-red-950/30 text-red-100"
                      : isLastUnchecked
                      ? "bg-emerald-950/20"
                      : "hover:bg-neutral-800/50"
                  }`}
                >
                  {/* Status accent bar */}
                  <span
                    aria-hidden="true"
                    className={`absolute left-0 top-0 bottom-0 w-0.5 transition-colors ${
                      isChecked
                        ? "bg-red-500"
                        : isLastUnchecked
                        ? "bg-emerald-500"
                        : "bg-transparent"
                    }`}
                  />

                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={isLastUnchecked}
                    aria-label={`Select ${file.name} in ${folderOf(file)} for removal`}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => onToggleFile(group, file.id)}
                    title={
                      isLastUnchecked
                        ? "At least one copy must be kept"
                        : "Select this copy for removal"
                    }
                    className="w-3.5 h-3.5 shrink-0 rounded border-neutral-600 bg-neutral-900 text-red-500 focus:ring-0 focus:ring-offset-0 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  />

                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isChecked
                        ? "text-red-400"
                        : isLastUnchecked
                        ? "text-emerald-400"
                        : "text-neutral-500"
                    }`}
                  />

                  <div className="min-w-0 flex-1" title={fullPath}>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`truncate font-sans text-xs font-medium ${
                          isChecked ? "text-red-200 line-through decoration-red-400/50" : "text-neutral-200"
                        }`}
                      >
                        {file.name}
                      </span>
                      {isLastUnchecked && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-emerald-950/70 border border-emerald-800/70 text-[10px] font-medium text-emerald-300">
                          Kept
                        </span>
                      )}
                      {isChecked && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-red-950/70 border border-red-800/70 text-[10px] font-medium text-red-300">
                          Remove
                        </span>
                      )}
                      {isOldest && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-neutral-800 border border-neutral-700/80 text-[10px] text-neutral-400">
                          Oldest
                        </span>
                      )}
                      {isNewest && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-neutral-800 border border-neutral-700/80 text-[10px] text-neutral-400">
                          Newest
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[11px] font-mono text-neutral-500 mt-0.5">
                      {folderOf(file)}
                    </div>
                  </div>

                  <span className="hidden md:block shrink-0 text-[11px] text-neutral-400 font-mono tabular-nums whitespace-nowrap">
                    {formatDate(file.mtimeNs)}
                  </span>

                  <div
                    className="flex items-center gap-0.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      title="Keep only this copy"
                      aria-label={`Keep only ${file.name} in ${folderOf(file)}`}
                      onClick={() => onKeepOnly(group, file.id)}
                      className={`px-1.5 py-1 rounded-md text-[10px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                        isLastUnchecked
                          ? "text-emerald-400 bg-emerald-950/50 border border-emerald-800/60"
                          : "text-neutral-400 hover:text-emerald-300 hover:bg-emerald-950/40 border border-transparent"
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span className="hidden lg:inline">Keep only</span>
                    </button>
                    <button
                      type="button"
                      title="Inspect file details"
                      aria-label={`Inspect ${file.name}`}
                      onClick={() => onInspect(file)}
                      className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
                    >
                      <Info className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Open file"
                      aria-label={`Open ${file.name}`}
                      onClick={() => openFile(file.id)}
                      className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Show in folder"
                      aria-label={`Show ${file.name} in folder`}
                      onClick={() => revealFile(file.id)}
                      className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
                    >
                      <Folder className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}

            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => onExpandCopies(group.hash)}
                className="w-full py-2 px-3 text-center text-[11px] font-medium text-emerald-400 hover:text-emerald-300 hover:bg-neutral-800/40 transition-colors cursor-pointer"
              >
                Show {hiddenCount.toLocaleString()} more {hiddenCount === 1 ? "copy" : "copies"}
                {hiddenCheckedCount > 0 && ` (${hiddenCheckedCount} selected)`}
              </button>
            )}
          </div>
        )}
      </div>
    );
  },
  (prev, next) =>
    prev.group === next.group &&
    prev.collapsed === next.collapsed &&
    prev.expandedAllCopies === next.expandedAllCopies &&
    prev.thumbUrl === next.thumbUrl &&
    prev.onToggleFile === next.onToggleFile &&
    prev.onKeepOnly === next.onKeepOnly &&
    prev.onKeepOldestInGroup === next.onKeepOldestInGroup &&
    prev.onClearGroup === next.onClearGroup &&
    prev.onToggleCollapse === next.onToggleCollapse &&
    prev.onExpandCopies === next.onExpandCopies &&
    prev.onInspect === next.onInspect &&
    prev.group.files.every((f) => prev.selected.has(f.id) === next.selected.has(f.id))
);

export const Duplicates: React.FC = () => {
  const toast = useToast();

  const [groups, setGroups] = useState<DupGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<DupProgress | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isTrashing, setIsTrashing] = useState(false);

  const [selectedFileIds, setSelectedFileIds] = useState<Set<number>>(new Set());
  const [confirmTrashOpen, setConfirmTrashOpen] = useState(false);
  const [detailFile, setDetailFile] = useState<FileRow | null>(null);

  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [kindFilter, setKindFilter] = useState<Kind | "all">("all");
  const [sortBy, setSortBy] = useState<GroupSort>("wasted");

  const [collapsedHashes, setCollapsedHashes] = useState<Set<string>>(new Set());
  const [expandedCopyHashes, setExpandedCopyHashes] = useState<Set<string>>(new Set());

  const [smartMenuOpen, setSmartMenuOpen] = useState(false);
  const smartMenuRef = useRef<HTMLDivElement>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const scanTokenRef = useRef(0);
  const suppressNextReloadRef = useRef(false);

  // Re-render when shared thumbnail cache delivers loaded previews.
  const [, bumpThumbs] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeThumbs(bumpThumbs), []);

  const fetchDuplicates = useCallback(async () => {
    const token = ++scanTokenRef.current;
    setLoading(true);
    setCancelled(false);
    setErrorMsg(null);
    setProgress({
      phase: "scanning",
      done: 0,
      total: 0,
      bytesDone: 0,
      bytesTotal: 0,
      cachedCount: 0,
    });
    try {
      const res = await getDuplicates(null, (p) => {
        if (scanTokenRef.current === token) setProgress(p);
      });
      if (scanTokenRef.current !== token) return;
      if (res.cancelled) {
        setCancelled(true);
        return;
      }
      setGroups(res.groups);
      setDurationMs(typeof res.durationMs === "number" ? res.durationMs : null);
      // Drop selections for any file IDs that no longer exist in results.
      setSelectedFileIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set<number>();
        for (const g of res.groups) for (const f of g.files) if (prev.has(f.id)) valid.add(f.id);
        return valid.size === prev.size ? prev : valid;
      });
    } catch (err) {
      if (scanTokenRef.current !== token) return;
      console.error("Failed to load duplicates:", err);
      setErrorMsg(`Failed to find duplicates: ${errorMessage(err)}`);
    } finally {
      if (scanTokenRef.current === token) {
        setLoading(false);
        setProgress(null);
      }
    }
  }, []);

  useEffect(() => {
    void fetchDuplicates();
    return () => {
      scanTokenRef.current++;
      void cancelDuplicates();
    };
  }, [fetchDuplicates]);

  // Reload if the catalog changed elsewhere (e.g. Undo in toast or History).
  useCatalogChanged(() => {
    if (suppressNextReloadRef.current) {
      suppressNextReloadRef.current = false;
      return;
    }
    void fetchDuplicates();
  });

  // Close Smart Select dropdown on click outside or Escape.
  useEffect(() => {
    if (!smartMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (smartMenuRef.current && !smartMenuRef.current.contains(e.target as Node)) {
        setSmartMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSmartMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [smartMenuOpen]);

  // Precompute lookup maps and summary metrics once per groups change.
  const {
    searchIndex,
    fileById,
    groupHashByFileId,
    hasSizeOnly,
    totalWasted,
    totalExtraCopies,
    kindCounts,
    topFolders,
  } = useMemo(() => {
    const sIdx = new Map<string, string>();
    const fMap = new Map<number, FileRow>();
    const gMap = new Map<number, string>();
    const kCounts = new Map<Kind, { count: number; wasted: number }>();
    let wasted = 0;
    let extra = 0;
    let sizeOnly = false;

    for (const g of groups) {
      sIdx.set(g.hash, buildGroupSearchText(g));
      wasted += g.wasted;
      extra += Math.max(0, g.count - 1);
      if (isSizeOnly(g)) sizeOnly = true;
      const k = groupKind(g);
      const cur = kCounts.get(k) || { count: 0, wasted: 0 };
      cur.count += 1;
      cur.wasted += g.wasted;
      kCounts.set(k, cur);
      for (const f of g.files) {
        fMap.set(f.id, f);
        gMap.set(f.id, g.hash);
      }
    }

    const sortedKinds = Array.from(kCounts.entries()).sort((a, b) => b[1].wasted - a[1].wasted);
    const folders = computeDuplicateFolders(groups).slice(0, 6);

    return {
      searchIndex: sIdx,
      fileById: fMap,
      groupHashByFileId: gMap,
      hasSizeOnly: sizeOnly,
      totalWasted: wasted,
      totalExtraCopies: extra,
      kindCounts: sortedKinds,
      topFolders: folders,
    };
  }, [groups]);

  // Reset kind filter if that kind disappears after pruning/rescan.
  useEffect(() => {
    if (kindFilter !== "all" && !kindCounts.some(([k]) => k === kindFilter)) {
      setKindFilter("all");
    }
  }, [kindFilter, kindCounts]);

  const visibleGroups = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase();
    const list = groups.filter((g) => {
      if (kindFilter !== "all" && groupKind(g) !== kindFilter) return false;
      if (q && !(searchIndex.get(g.hash) || "").includes(q)) return false;
      return true;
    });
    list.sort((a, b) => {
      if (sortBy === "size") return b.size - a.size || b.wasted - a.wasted;
      if (sortBy === "count") return b.count - a.count || b.wasted - a.wasted;
      if (sortBy === "name") {
        return (a.files[0]?.name || "").localeCompare(b.files[0]?.name || "", undefined, {
          numeric: true,
          sensitivity: "base",
        });
      }
      return b.wasted - a.wasted;
    });
    return list;
  }, [groups, deferredFilter, kindFilter, sortBy, searchIndex]);

  const filteredWasted = useMemo(
    () => visibleGroups.reduce((acc, g) => acc + g.wasted, 0),
    [visibleGroups]
  );

  // O(selectedFileIds.size) instead of scanning every group.
  const { selectedBytes, selectedGroupCount, selectedPreview } = useMemo(() => {
    let bytes = 0;
    const groupHashes = new Set<string>();
    const preview: { name: string; size?: number }[] = [];
    for (const id of selectedFileIds) {
      const f = fileById.get(id);
      if (!f) continue;
      bytes += f.size;
      const gh = groupHashByFileId.get(id);
      if (gh) groupHashes.add(gh);
      if (preview.length < 7) preview.push({ name: f.name, size: f.size });
    }
    return {
      selectedBytes: bytes,
      selectedGroupCount: groupHashes.size,
      selectedPreview: preview,
    };
  }, [selectedFileIds, fileById, groupHashByFileId]);

  const selectionPct = totalWasted > 0 ? Math.min(100, (selectedBytes / totalWasted) * 100) : 0;

  const rowVirtualizer = useVirtualizer({
    count: visibleGroups.length,
    getScrollElement: () => parentRef.current,
    initialRect: { width: 800, height: 600 },
    estimateSize: (i) => {
      const g = visibleGroups[i];
      if (!g) return 120;
      if (collapsedHashes.has(g.hash)) return 72;
      const capped = !expandedCopyHashes.has(g.hash) && g.files.length > EXPAND_THRESHOLD;
      const rows = capped ? MAX_COLLAPSED_COPIES + 1 : g.files.length;
      return 62 + rows * 48 + 12;
    },
    overscan: 4,
    getItemKey: (i) => visibleGroups[i]?.hash ?? `group-${i}`,
  });

  // In environments where the scroll container just mounted after loading
  // finished, ensure the virtualizer picks up the element and computes sizes.
  useEffect(() => {
    if (visibleGroups.length > 0 && parentRef.current) {
      rowVirtualizer.measure();
    }
  }, [visibleGroups.length, rowVirtualizer]);

  // Scroll back to top on filter/sort changes.
  useEffect(() => {
    if (parentRef.current) parentRef.current.scrollTop = 0;
  }, [deferredFilter, kindFilter, sortBy]);

  const virtualItems = rowVirtualizer.getVirtualItems();

  // Request at most 1 thumbnail per visible virtualized image group.
  const firstVisIdx = virtualItems.length ? virtualItems[0].index : 0;
  const lastVisIdx = virtualItems.length ? virtualItems[virtualItems.length - 1].index : -1;
  useEffect(() => {
    const ids: number[] = [];
    for (let i = firstVisIdx; i <= lastVisIdx; i++) {
      const g = visibleGroups[i];
      if (!g) continue;
      const candidate = thumbCandidateOf(g);
      if (candidate) ids.push(candidate.id);
    }
    if (ids.length > 0) requestThumbs(ids);
  }, [firstVisIdx, lastVisIdx, visibleGroups]);

  const handleToggleFile = useCallback((group: DupGroup, fileId: number) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) {
        next.delete(fileId);
      } else {
        const checkedInGroup = group.files.filter((f) => next.has(f.id)).length;
        if (checkedInGroup < group.files.length - 1) next.add(fileId);
      }
      return next;
    });
  }, []);

  const handleKeepOnly = useCallback((group: DupGroup, fileId: number) => {
    setSelectedFileIds((prev) => selectKeepOnly(group, fileId, prev));
  }, []);

  const handleKeepOldestInGroup = useCallback((group: DupGroup) => {
    const keep = pickKeeper(group.files, "oldest");
    setSelectedFileIds((prev) => selectKeepOnly(group, keep.id, prev));
  }, []);

  const handleClearGroup = useCallback((group: DupGroup) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      for (const f of group.files) next.delete(f.id);
      return next;
    });
  }, []);

  const handleToggleCollapse = useCallback((hash: string) => {
    setCollapsedHashes((prev) => {
      const next = new Set(prev);
      if (next.has(hash)) next.delete(hash);
      else next.add(hash);
      return next;
    });
  }, []);

  const handleExpandCopies = useCallback((hash: string) => {
    setExpandedCopyHashes((prev) => {
      const next = new Set(prev);
      next.add(hash);
      return next;
    });
  }, []);

  const allVisibleCollapsed =
    visibleGroups.length > 0 && visibleGroups.every((g) => collapsedHashes.has(g.hash));

  const handleToggleCollapseAll = () => {
    if (allVisibleCollapsed) {
      setCollapsedHashes((prev) => {
        const next = new Set(prev);
        for (const g of visibleGroups) next.delete(g.hash);
        return next;
      });
    } else {
      setCollapsedHashes((prev) => {
        const next = new Set(prev);
        for (const g of visibleGroups) next.add(g.hash);
        return next;
      });
    }
  };

  const handleApplyStrategy = (strategy: KeepStrategy) => {
    setSelectedFileIds(selectByStrategy(visibleGroups, strategy));
    setSmartMenuOpen(false);
  };

  const handleSelectInFolder = (folder: string) => {
    setSelectedFileIds((prev) => selectInFolder(visibleGroups, folder, prev));
    setSmartMenuOpen(false);
  };

  const handleStopScan = () => {
    scanTokenRef.current++;
    setLoading(false);
    setProgress(null);
    setCancelled(true);
    void cancelDuplicates();
  };

  const handleTrashSelected = async () => {
    const ids = Array.from(selectedFileIds);
    if (ids.length === 0) return;
    setIsTrashing(true);
    try {
      const report = await trashFiles(ids);
      const summary = describeReport("Moved to safe trash:", report);
      if (report.failed > 0) {
        toast.error(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      } else {
        toast.success(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      }

      setConfirmTrashOpen(false);
      setSelectedFileIds(new Set());

      if (report.failed === 0 && report.skipped === 0 && report.ok > 0) {
        // Optimistically remove trashed copies without re-scanning disk.
        setGroups((prev) => pruneTrashedFromGroups(prev, new Set(ids)));
        suppressNextReloadRef.current = true;
        notifyCatalogChanged();
      } else {
        notifyCatalogChanged();
        await fetchDuplicates();
      }
    } catch (err) {
      const msg = `Trash failed: ${errorMessage(err)}`;
      setErrorMsg(msg);
      toast.error(msg);
      setConfirmTrashOpen(false);
    } finally {
      setIsTrashing(false);
    }
  };

  const hasActiveFilters = filter.trim().length > 0 || kindFilter !== "all";
  const progressPct = (() => {
    if (!progress) return null;
    if (progress.phase === "hashing" && progress.bytesTotal > 0) {
      return Math.min(100, Math.round((progress.bytesDone / progress.bytesTotal) * 100));
    }
    if (progress.total > 0) {
      return Math.min(100, Math.round((progress.done / progress.total) * 100));
    }
    return null;
  })();

  return (
    <div id="page-duplicates" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200 relative">
      {/* Top Metrics & Actions Bar */}
      <div className="px-4 py-2.5 border-b border-neutral-800 bg-neutral-900/50 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 shrink-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <Copy className="w-4 h-4 text-emerald-400 shrink-0" />
            <h2 className="text-sm font-semibold text-neutral-100">Exact duplicates</h2>
          </div>

          {groups.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
              <span className="px-2 py-0.5 rounded-full bg-emerald-950/70 border border-emerald-800/70 text-emerald-300 font-semibold">
                {formatBytes(totalWasted)} recoverable
              </span>
              <span className="text-neutral-400">
                {groups.length.toLocaleString()} {groups.length === 1 ? "set" : "sets"}
              </span>
              <span className="text-neutral-600" aria-hidden="true">·</span>
              <span className="text-neutral-400">
                {totalExtraCopies.toLocaleString()} extra {totalExtraCopies === 1 ? "copy" : "copies"}
              </span>
              {durationMs !== null && durationMs > 0 && (
                <>
                  <span className="text-neutral-600 hidden sm:inline" aria-hidden="true">·</span>
                  <span className="text-[11px] text-neutral-500 hidden sm:inline">
                    {durationMs < 1000 ? `${durationMs} ms` : `${(durationMs / 1000).toFixed(1)}s`}
                  </span>
                </>
              )}
            </div>
          )}

          {hasSizeOnly && (
            <span
              className="px-2 py-0.5 rounded-full bg-amber-950/70 border border-amber-800/70 text-[11px] text-amber-300"
              title="The desktop app compares actual file contents (BLAKE3)."
            >
              Preview: matched by size only
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Smart Select Dropdown */}
          <div className="relative" ref={smartMenuRef}>
            <button
              type="button"
              onClick={() => setSmartMenuOpen((o) => !o)}
              disabled={visibleGroups.length === 0}
              aria-haspopup="menu"
              aria-expanded={smartMenuOpen}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-xs font-medium text-neutral-200 disabled:opacity-40 transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              <span>Smart select</span>
              <ChevronDown className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${smartMenuOpen ? "rotate-180" : ""}`} />
            </button>

            {smartMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-1.5 w-64 rounded-xl border border-neutral-700 bg-neutral-900 shadow-2xl py-1.5 z-30 text-xs"
              >
                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  Auto-select copies
                </div>
                {STRATEGY_ITEMS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => handleApplyStrategy(item.id)}
                    className="w-full px-3 py-1.5 text-left hover:bg-neutral-800 transition-colors cursor-pointer"
                  >
                    <div className="font-medium text-neutral-200">{item.label}</div>
                    <div className="text-[11px] text-neutral-500">{item.hint}</div>
                  </button>
                ))}

                {topFolders.length > 0 && (
                  <>
                    <div className="my-1.5 border-t border-neutral-800" />
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                      By folder (keeps at least 1 copy)
                    </div>
                    {topFolders.map((item) => (
                      <button
                        key={item.folder}
                        type="button"
                        role="menuitem"
                        onClick={() => handleSelectInFolder(item.folder)}
                        className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-neutral-800 transition-colors cursor-pointer"
                        title={`Select duplicates in ${item.folder}`}
                      >
                        <span className="truncate font-mono text-[11px] text-neutral-300">
                          {item.folder}
                        </span>
                        <span className="shrink-0 text-[10px] text-neutral-500 tabular-nums">
                          {item.removableFiles} · {formatBytes(item.removableBytes)}
                        </span>
                      </button>
                    ))}
                  </>
                )}

                {selectedFileIds.size > 0 && (
                  <>
                    <div className="my-1.5 border-t border-neutral-800" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSelectedFileIds(new Set());
                        setSmartMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left text-red-400 hover:bg-red-950/40 transition-colors cursor-pointer"
                    >
                      Clear selection ({selectedFileIds.size.toLocaleString()})
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleToggleCollapseAll}
            disabled={visibleGroups.length === 0}
            title={allVisibleCollapsed ? "Expand all groups" : "Collapse all groups"}
            aria-label={allVisibleCollapsed ? "Expand all groups" : "Collapse all groups"}
            className="p-1.5 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100 disabled:opacity-40 transition-colors cursor-pointer"
          >
            {allVisibleCollapsed ? (
              <ChevronsUpDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronsDownUp className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void fetchDuplicates()}
            disabled={loading}
            title="Re-check for duplicates"
            aria-label="Re-check for duplicates"
            className="p-1.5 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100 disabled:opacity-40 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Filter, Kind Pills & Sort Bar */}
      {groups.length > 0 && (
        <div className="px-4 py-2 border-b border-neutral-800/80 bg-neutral-950 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none" />
              <input
                data-page-filter
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && filter) {
                    e.stopPropagation();
                    setFilter("");
                  }
                }}
                placeholder="Filter by name, path, ext…"
                className="w-56 pl-8 pr-7 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-200 placeholder:text-neutral-500 focus:outline-none focus:border-emerald-500/70 transition-colors"
              />
              {filter ? (
                <button
                  type="button"
                  onClick={() => setFilter("")}
                  aria-label="Clear filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : (
                <kbd className="hidden sm:inline-flex items-center px-1 py-px rounded border border-neutral-700 bg-neutral-800 text-[10px] font-mono text-neutral-500 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                  /
                </kbd>
              )}
            </div>

            {kindCounts.length > 1 && (
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by file type">
                <button
                  type="button"
                  onClick={() => setKindFilter("all")}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                    kindFilter === "all"
                      ? "bg-emerald-950/70 border-emerald-800/80 text-emerald-300"
                      : "bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200 hover:border-neutral-700"
                  }`}
                >
                  All ({groups.length})
                </button>
                {kindCounts.map(([k, info]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKindFilter(kindFilter === k ? "all" : k)}
                    title={`${KIND_LABELS[k]}: ${formatBytes(info.wasted)} recoverable`}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                      kindFilter === k
                        ? "bg-emerald-950/70 border-emerald-800/80 text-emerald-300"
                        : "bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200 hover:border-neutral-700"
                    }`}
                  >
                    {KIND_LABELS[k]} ({info.count})
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hasActiveFilters && (
              <span className="text-[11px] text-neutral-400 tabular-nums hidden sm:inline">
                {visibleGroups.length.toLocaleString()} shown · {formatBytes(filteredWasted)}
              </span>
            )}
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as GroupSort)}
              aria-label="Sort duplicate sets"
              className="py-1.5 px-2.5 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-300 focus:outline-none focus:border-emerald-500/70 cursor-pointer"
            >
              <option value="wasted">Most space wasted</option>
              <option value="size">Largest files</option>
              <option value="count">Most copies</option>
              <option value="name">Name (A–Z)</option>
            </select>
          </div>
        </div>
      )}

      {/* Slim non-blocking progress strip when re-checking with existing results */}
      {loading && groups.length > 0 && progress && (
        <div className="px-4 py-2 border-b border-emerald-900/50 bg-emerald-950/25 flex items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
            <span className="text-emerald-200 truncate">{phaseLabel(progress.phase)}</span>
            {progressPct !== null && (
              <div className="hidden sm:flex items-center gap-2 w-40 shrink-0">
                <div className="h-1.5 flex-1 rounded-full bg-neutral-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 rounded-full transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <span className="text-[11px] font-mono text-emerald-300 tabular-nums w-9 text-right">
                  {progressPct}%
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={handleStopScan}
            className="flex items-center gap-1 px-2 py-1 rounded-md border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-[11px] text-neutral-200 transition-colors cursor-pointer shrink-0"
          >
            <Square className="w-3 h-3" />
            Stop
          </button>
        </div>
      )}

      {/* Error Notice */}
      {errorMsg && (
        <div className="mx-3 mt-3 px-3 py-2 rounded-lg border bg-red-950/60 border-red-800 text-red-200 text-xs flex items-center justify-between gap-3 shrink-0">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            aria-label="Dismiss error"
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex min-h-0 px-3 pt-3 overflow-hidden">
        {loading && groups.length === 0 ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="w-full max-w-md rounded-2xl border border-neutral-800 bg-neutral-900/70 p-6 flex flex-col items-center text-center gap-4 shadow-lg">
              <div className="w-11 h-11 rounded-xl bg-emerald-950/70 border border-emerald-800/70 flex items-center justify-center text-emerald-400">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-neutral-100">
                  {progress ? phaseLabel(progress.phase) : "Scanning for duplicates…"}
                </h3>
                <p className="text-xs text-neutral-400">
                  Only files that share a size are inspected, and hashes are cached for instant re-checks.
                </p>
              </div>

              <div className="w-full space-y-1.5">
                <div className="h-2 w-full rounded-full bg-neutral-800 overflow-hidden">
                  {progressPct !== null ? (
                    <div
                      className="h-full bg-emerald-500 rounded-full transition-all duration-150"
                      style={{ width: `${progressPct}%` }}
                    />
                  ) : (
                    <div className="h-full w-1/3 bg-emerald-500/80 rounded-full animate-pulse" />
                  )}
                </div>
                {progress && (
                  <div className="flex items-center justify-between text-[11px] font-mono text-neutral-400 tabular-nums">
                    <span>
                      {progress.total > 0
                        ? `${progress.done.toLocaleString()} / ${progress.total.toLocaleString()} files`
                        : "Preparing…"}
                    </span>
                    <span>
                      {progress.bytesTotal > 0
                        ? `${formatBytes(progress.bytesDone)} / ${formatBytes(progress.bytesTotal)}`
                        : progress.cachedCount > 0
                        ? `${progress.cachedCount.toLocaleString()} cached`
                        : ""}
                    </span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleStopScan}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-neutral-700 bg-neutral-800 hover:bg-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
              >
                <Square className="w-3 h-3" />
                Stop scan
              </button>
            </div>
          </div>
        ) : cancelled && groups.length === 0 ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="flex flex-col items-center text-center gap-3 max-w-sm">
              <div className="w-11 h-11 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center justify-center text-neutral-400">
                <Copy className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-semibold text-neutral-200">Duplicate scan stopped</h3>
              <p className="text-xs text-neutral-500">
                Progress made so far was saved, so running the scan again picks up faster.
              </p>
              <button
                type="button"
                onClick={() => void fetchDuplicates()}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Scan again
              </button>
            </div>
          </div>
        ) : groups.length === 0 ? (
          <Empty
            title="No duplicate files found"
            description="No files in your catalog share identical content."
            icon={Copy}
          />
        ) : visibleGroups.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-neutral-500 p-6">
            <span>
              No duplicate sets match{" "}
              {filter.trim() ? `“${filter.trim()}”` : "the selected filter"}.
            </span>
            <button
              type="button"
              onClick={() => {
                setFilter("");
                setKindFilter("all");
              }}
              className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
            >
              Reset filters
            </button>
          </div>
        ) : (
          <div ref={parentRef} className="flex-1 min-h-0 overflow-auto pr-1 pb-4 text-xs select-none">
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {virtualItems.map((virtualRow) => {
                const group = visibleGroups[virtualRow.index];
                if (!group) return null;
                const thumbCand = thumbCandidateOf(group);
                const thumbUrl = thumbCand ? getCachedThumb(thumbCand.id) : null;
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={rowVirtualizer.measureElement}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${virtualRow.start}px)`,
                      paddingBottom: "12px",
                    }}
                  >
                    <GroupCard
                      group={group}
                      selected={selectedFileIds}
                      collapsed={collapsedHashes.has(group.hash)}
                      expandedAllCopies={expandedCopyHashes.has(group.hash)}
                      thumbUrl={thumbUrl}
                      onToggleFile={handleToggleFile}
                      onKeepOnly={handleKeepOnly}
                      onKeepOldestInGroup={handleKeepOldestInGroup}
                      onClearGroup={handleClearGroup}
                      onToggleCollapse={handleToggleCollapse}
                      onExpandCopies={handleExpandCopies}
                      onInspect={setDetailFile}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Sticky Bottom Action Bar */}
      {selectedFileIds.size > 0 && (
        <div
          role="region"
          aria-label="Selected duplicates"
          className="px-4 py-2.5 border-t border-red-900/50 bg-neutral-900/95 backdrop-blur-xs flex flex-wrap items-center justify-between gap-3 text-xs shrink-0 shadow-[0_-8px_24px_-12px_rgba(0,0,0,0.45)]"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
            <span className="font-semibold text-neutral-100 tabular-nums">
              {selectedFileIds.size.toLocaleString()}{" "}
              {selectedFileIds.size === 1 ? "copy" : "copies"} across{" "}
              {selectedGroupCount.toLocaleString()}{" "}
              {selectedGroupCount === 1 ? "set" : "sets"}
            </span>
            <span className="text-emerald-400 font-semibold tabular-nums">
              Frees {formatBytes(selectedBytes)}
            </span>
            <div className="hidden md:flex items-center gap-2 w-28" title={`${Math.round(selectionPct)}% of recoverable space`}>
              <div className="h-1.5 flex-1 rounded-full bg-neutral-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-150"
                  style={{ width: `${selectionPct}%` }}
                />
              </div>
              <span className="text-[10px] font-mono text-neutral-500 tabular-nums">
                {Math.round(selectionPct)}%
              </span>
            </div>
            <span className="hidden sm:inline text-[11px] text-neutral-500">
              At least 1 copy kept per set
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSelectedFileIds(new Set())}
              disabled={isTrashing}
              className="px-3 py-1.5 rounded-lg text-neutral-300 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setConfirmTrashOpen(true)}
              disabled={isTrashing}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-medium shadow-sm transition-colors cursor-pointer disabled:opacity-60"
            >
              {isTrashing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              Move to safe trash
            </button>
          </div>
        </div>
      )}

      <Confirm
        open={confirmTrashOpen}
        title="Move duplicates to safe trash"
        description={`Move ${selectedFileIds.size.toLocaleString()} duplicate ${
          selectedFileIds.size === 1 ? "copy" : "copies"
        } (${formatBytes(
          selectedBytes
        )}) to Arkiv's safe trash? At least one copy of every file is always kept, and you can undo this from the notification or History.`}
        confirmLabel="Move to trash"
        isDestructive
        itemsCount={selectedFileIds.size}
        itemsPreview={selectedPreview}
        onConfirm={() => void handleTrashSelected()}
        onCancel={() => setConfirmTrashOpen(false)}
      />

      <FileDetailModal
        file={detailFile}
        onClose={() => setDetailFile(null)}
      />
    </div>
  );
};
