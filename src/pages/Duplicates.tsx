import React, { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CheckSquare, Copy, ExternalLink, Folder, RefreshCw, Search, Trash2, X } from "lucide-react";
import { errorMessage, getDuplicates, openFile, revealFile, trashFiles } from "../api";
import { Confirm } from "../components/Confirm";
import { Empty } from "../components/Empty";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { DupGroup, FileRow } from "../types";

type GroupSort = "wasted" | "size" | "count";

/** Folder part of a file's location (for display). */
const folderOf = (f: FileRow) => {
  const p = (f.parentPath || "").replace(/^\/+|\/+$/g, "");
  return p ? `/${p}` : "/";
};

/** The copy to keep when auto-selecting: oldest file, then shortest path. */
const pickKeeper = (files: FileRow[]): FileRow =>
  [...files].sort(
    (a, b) => a.mtimeNs - b.mtimeNs || a.relPath.length - b.relPath.length || a.id - b.id
  )[0];

interface GroupCardProps {
  group: DupGroup;
  selected: Set<number>;
  onToggle: (group: DupGroup, fileId: number) => void;
}

/** Browser preview can't read file contents, so its groups only share a size. */
const isSizeOnly = (g: DupGroup) => g.hash.startsWith("size-");

/** One duplicate set. Memoised so selecting in one group doesn't re-render the others' rows. */
const GroupCard = memo(function GroupCard({ group, selected, onToggle }: GroupCardProps) {
  const checkedCount = group.files.reduce((n, f) => n + (selected.has(f.id) ? 1 : 0), 0);
  const names = new Set(group.files.map((f) => f.name));
  const title = group.files[0]?.name || "Duplicate file";

  return (
    <div className="p-3 bg-neutral-900/60 border border-neutral-800 rounded-lg">
      {/* Group header */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pb-2 mb-1 border-b border-neutral-800/80 text-[11px] text-neutral-400">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold text-neutral-200 truncate" title={title}>
            {title}
          </span>
          <span className="shrink-0 text-neutral-500">
            {isSizeOnly(group)
              ? `${group.count} files of the same size (contents not compared)`
              : `${group.count} identical ${group.count === 1 ? "file" : "files"}`}
            {names.size > 1 && ` · ${names.size} different names`}
          </span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span>Size each: {formatBytes(group.size)}</span>
          <span className="text-emerald-400 font-semibold">Wasting: {formatBytes(group.wasted)}</span>
        </div>
      </div>

      {/* Copies */}
      <div className="divide-y divide-neutral-800/50">
        {group.files.map((file) => {
          const isChecked = selected.has(file.id);
          // At least one copy of every set must stay unselected.
          const isLastUnchecked = !isChecked && checkedCount >= group.files.length - 1;
          const Icon = getKindIcon(file.kind);
          const fullPath = file.absPath || file.relPath;

          return (
            <div
              key={file.id}
              onClick={() => !isLastUnchecked && onToggle(group, file.id)}
              className={`flex items-center gap-3 py-1.5 px-2 rounded transition-colors ${
                isLastUnchecked ? "cursor-default" : "cursor-pointer"
              } ${isChecked ? "bg-red-950/30 text-red-200" : "hover:bg-neutral-800/50"}`}
            >
              <input
                type="checkbox"
                checked={isChecked}
                disabled={isLastUnchecked}
                onClick={(e) => e.stopPropagation()}
                onChange={() => onToggle(group, file.id)}
                title={
                  isLastUnchecked
                    ? "At least one copy must be kept"
                    : "Select this copy for removal"
                }
                className="w-3.5 h-3.5 shrink-0 rounded border-neutral-700 bg-neutral-800 text-red-500 focus:ring-0 focus:ring-offset-0 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
              />
              <Icon className="w-4 h-4 text-neutral-500 shrink-0" />

              <div className="min-w-0 flex-1" title={fullPath}>
                <div className="truncate font-sans text-xs font-medium text-neutral-200">
                  {file.name}
                  {isLastUnchecked && (
                    <span className="ml-2 px-1.5 py-px rounded bg-emerald-950/70 border border-emerald-800/70 text-[10px] text-emerald-300 font-normal">
                      kept
                    </span>
                  )}
                </div>
                <div className="truncate text-[11px] text-neutral-500">{folderOf(file)}</div>
              </div>

              <span className="hidden sm:block shrink-0 text-[11px] text-neutral-400 tabular-nums">
                {formatDate(file.mtimeNs)}
              </span>
              <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  title="Open file"
                  onClick={() => openFile(file.id)}
                  className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Show in folder"
                  onClick={() => revealFile(file.id)}
                  className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800"
                >
                  <Folder className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
},
// Only re-render when this group's own selection changed.
(prev, next) =>
  prev.group === next.group &&
  prev.onToggle === next.onToggle &&
  prev.group.files.every((f) => prev.selected.has(f.id) === next.selected.has(f.id)));

export const Duplicates: React.FC = () => {
  const [groups, setGroups] = useState<DupGroup[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  const [selectedFileIds, setSelectedFileIds] = useState<Set<number>>(new Set());
  const [confirmTrashOpen, setConfirmTrashOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [sortBy, setSortBy] = useState<GroupSort>("wasted");

  const parentRef = useRef<HTMLDivElement>(null);

  const fetchDuplicates = async (reset = true) => {
    if (reset) setLoading(true);
    else setIsLoadingMore(true);
    try {
      const res = await getDuplicates(reset ? null : cursor);
      if (reset) setGroups(res.groups);
      else setGroups((prev) => [...prev, ...res.groups]);
      setCursor(res.cursor);
    } catch (err) {
      console.error("Failed to load duplicates:", err);
      setNotice({ text: `Failed to find duplicates: ${errorMessage(err)}`, error: true });
    } finally {
      setLoading(false);
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    fetchDuplicates(true);
  }, []);

  const visibleGroups = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase();
    const list = q
      ? groups.filter((g) =>
          g.files.some(
            (f) => f.name.toLowerCase().includes(q) || f.relPath.toLowerCase().includes(q)
          )
        )
      : groups.slice();
    list.sort((a, b) => {
      if (sortBy === "size") return b.size - a.size;
      if (sortBy === "count") return b.count - a.count || b.wasted - a.wasted;
      return b.wasted - a.wasted;
    });
    return list;
  }, [groups, deferredFilter, sortBy]);

  const totalWasted = useMemo(() => groups.reduce((acc, g) => acc + g.wasted, 0), [groups]);

  const selectedBytes = useMemo(() => {
    if (selectedFileIds.size === 0) return 0;
    let bytes = 0;
    for (const g of groups) {
      for (const f of g.files) if (selectedFileIds.has(f.id)) bytes += g.size;
    }
    return bytes;
  }, [groups, selectedFileIds]);

  // Heights vary with the number of copies, so every group is measured after
  // render instead of assuming a fixed size (this caused cards to overlap).
  const rowVirtualizer = useVirtualizer({
    count: cursor !== null ? visibleGroups.length + 1 : visibleGroups.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => {
      const g = visibleGroups[i];
      return g ? 58 + g.files.length * 41 + 12 : 48;
    },
    overscan: 4,
    getItemKey: (i) => visibleGroups[i]?.hash ?? `loader-${i}`,
  });

  // Filtering/sorting changes the layout: start from the top again.
  useEffect(() => {
    parentRef.current?.scrollTo({ top: 0 });
  }, [deferredFilter, sortBy]);

  const virtualItems = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1];
    if (!last) return;
    if (last.index >= visibleGroups.length - 1 && cursor !== null && !isLoadingMore) {
      fetchDuplicates(false);
    }
  }, [virtualItems, visibleGroups.length, cursor, isLoadingMore]);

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

  /** Select every copy except the oldest one, in all sets currently shown. */
  const handleAutoSelect = () => {
    const next = new Set<number>();
    for (const g of visibleGroups) {
      const keep = pickKeeper(g.files);
      for (const f of g.files) if (f.id !== keep.id) next.add(f.id);
    }
    setSelectedFileIds(next);
  };

  const handleTrashSelected = async () => {
    const ids = Array.from(selectedFileIds);
    try {
      const report = await trashFiles(ids);
      const problems =
        report.failed || report.skipped
          ? ` (${report.skipped} skipped, ${report.failed} failed${
              report.messages?.[0] ? ` — ${report.messages[0]}` : ""
            })`
          : "";
      setNotice({
        text: `Moved ${report.ok} duplicate(s) to safe trash${problems}. Undo from Settings › History.`,
        error: report.failed > 0,
      });
    } catch (err) {
      setNotice({ text: `Trash failed: ${errorMessage(err)}`, error: true });
    } finally {
      setConfirmTrashOpen(false);
      setSelectedFileIds(new Set());
      fetchDuplicates(true);
    }
  };

  return (
    <div id="page-duplicates" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200">
      {/* Header */}
      <div className="px-4 py-2 border-b border-neutral-800 bg-neutral-900/50 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Copy className="w-4 h-4 text-emerald-400 shrink-0" />
          <h2 className="text-sm font-semibold text-neutral-100 shrink-0">Exact File Duplicates</h2>
          <span className="text-xs text-neutral-400 tabular-nums truncate">
            {groups.length.toLocaleString()} sets · {formatBytes(totalWasted)} recoverable
          </span>
          {groups.some(isSizeOnly) && (
            <span className="text-[11px] text-amber-300/90 truncate" title="The desktop app compares the actual contents (BLAKE3).">
              Preview: matched by size only
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-neutral-500" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by name or path…"
              className="w-52 pl-7 pr-6 py-1 rounded bg-neutral-900 border border-neutral-700 text-xs text-neutral-200 placeholder:text-neutral-500 focus:outline-none focus:border-neutral-500"
            />
            {filter && (
              <button
                type="button"
                onClick={() => setFilter("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200"
                title="Clear filter"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as GroupSort)}
            className="py-1 px-2 rounded bg-neutral-900 border border-neutral-700 text-xs text-neutral-300 focus:outline-none"
            title="Sort duplicate sets"
          >
            <option value="wasted">Most space wasted</option>
            <option value="size">Largest files</option>
            <option value="count">Most copies</option>
          </select>
          <button
            type="button"
            onClick={handleAutoSelect}
            disabled={visibleGroups.length === 0}
            title="Select every copy except the oldest one in each set shown"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-xs text-neutral-300 disabled:opacity-40"
          >
            <CheckSquare className="w-3.5 h-3.5" />
            Select extra copies
          </button>
          <button
            type="button"
            onClick={() => fetchDuplicates(true)}
            disabled={loading}
            title="Re-check for duplicates"
            className="p-1.5 rounded border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Selection bar */}
      {selectedFileIds.size > 0 && (
        <div className="px-4 py-2 border-b border-red-900/50 bg-red-950/30 flex items-center justify-between gap-3 text-xs shrink-0">
          <span className="text-red-200">
            {selectedFileIds.size.toLocaleString()} copies selected · frees {formatBytes(selectedBytes)}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedFileIds(new Set())}
              className="px-2.5 py-1 rounded text-neutral-300 hover:bg-neutral-800"
            >
              Clear selection
            </button>
            <button
              type="button"
              onClick={() => setConfirmTrashOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1 rounded bg-red-900/80 hover:bg-red-800 border border-red-700 text-red-100 font-medium"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Move to safe trash
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          className={`mx-3 mt-3 px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-3 shrink-0 ${
            notice.error
              ? "bg-red-950/60 border-red-800 text-red-200"
              : "bg-emerald-950/60 border-emerald-800 text-emerald-200"
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* List */}
      <div className="flex-1 flex min-h-0 p-3 overflow-hidden">
        {loading && groups.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-neutral-500">
            <RefreshCw className="w-5 h-5 animate-spin" />
            Comparing file contents… the first check of a large catalog can take a while.
          </div>
        ) : groups.length === 0 ? (
          <Empty
            title="No duplicate files found"
            description="No files in your catalog have identical content."
            icon={Copy}
          />
        ) : visibleGroups.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-xs text-neutral-500">
            No duplicate sets match “{filter}”.
          </div>
        ) : (
          <div ref={parentRef} className="flex-1 min-h-0 overflow-auto pr-1 text-xs select-none">
            <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
              {virtualItems.map((virtualRow) => {
                const group = visibleGroups[virtualRow.index];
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
                    {group ? (
                      <GroupCard group={group} selected={selectedFileIds} onToggle={handleToggleFile} />
                    ) : (
                      <div className="py-3 text-center text-neutral-500">Loading more duplicate sets…</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <Confirm
        open={confirmTrashOpen}
        title="Move duplicates to safe trash"
        description={`Move ${selectedFileIds.size} duplicate copies (${formatBytes(
          selectedBytes
        )}) to Arkiv's safe trash? At least one copy of every file is always kept, and you can undo this from Settings › History.`}
        confirmLabel="Move to trash"
        isDestructive
        onConfirm={handleTrashSelected}
        onCancel={() => setConfirmTrashOpen(false)}
      />
    </div>
  );
};
