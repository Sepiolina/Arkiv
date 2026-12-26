import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lookAtChosen, useSpaceToLook } from "../quickLook";
import { usePageActive } from "../components/KeepAlive";
import {
  Archive,
  Filter,
  Folder,
  FolderInput,
  LayoutGrid,
  List,
  Loader2,
  Search as SearchIcon,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import {
  createArchive,
  createTag,
  deleteTag,
  listDrives,
  listTags,
  moveFiles,
  openFile,
  renameFile,
  revealFile,
  search,
  searchFolders,
  tagFiles,
  trashFiles,
  untagFiles,
  updateTag,
  errorMessage,
  isTauri,
} from "../api";
import { formatBytes, sortFileRows } from "../format";
import { describeReport, notifyCatalogChanged, useCatalogChanged, useToast } from "../toast";
import { Confirm } from "../components/Confirm";
import { ContextMenu } from "../components/ContextMenu";
import { Empty } from "../components/Empty";
import { ErrorState } from "../components/ErrorState";
import { GridSkeleton, TableSkeleton } from "../components/Skeleton";
import { FileDetailModal } from "../components/FileDetailModal";
import { FileGrid } from "../components/FileGrid";
import { FileTable } from "../components/FileTable";
import { Marked } from "../components/Marked";
import { MoveModal } from "../components/MoveModal";
import { RenameModal } from "../components/RenameModal";
import { TagManagerModal } from "../components/TagManagerModal";
import { TagPicker } from "../components/TagPicker";
import { DriveInfo, FileRow, Filters, FolderHit, Kind, SortKey, Tag as TagType } from "../types";

const KIND_NAMES: Record<string, string> = {
  all: "All",
  image: "Images",
  video: "Videos",
  audio: "Audio",
  pdf: "PDFs",
  doc: "Docs",
  archive: "Archives",
  code: "Code",
  other: "Other",
};

const NO_FILTERS: Filters = {
  kind: null,
  ext: null,
  minSize: null,
  maxSize: null,
  modifiedAfter: null,
  tagId: null,
  tagIds: [],
  tagMode: "any",
  untagged: false,
  volumeId: null,
};

const DAY = 86_400_000;
const AGES: [label: string, days: number][] = [
  ["Today", 1],
  ["Past week", 7],
  ["Past month", 31],
  ["Past year", 366],
];

const SORTS: [label: string, key: SortKey, order: "asc" | "desc"][] = [
  ["Best match", "best", "asc"],
  ["Name", "name", "asc"],
  ["Newest", "modified", "desc"],
  ["Oldest", "modified", "asc"],
  ["Biggest", "size", "desc"],
  ["Smallest", "size", "asc"],
];

const pill = (on: boolean) =>
  `px-2 py-0.5 rounded text-[12px] font-medium transition-colors cursor-pointer ${
    on
      ? "bg-emerald-950 border border-emerald-800 text-emerald-300"
      : "bg-neutral-800/80 hover:bg-neutral-800 border border-neutral-700 text-neutral-400"
  }`;
const picker = (on: boolean) =>
  `px-2 py-0.5 rounded border text-[12px] focus:outline-hidden focus:border-emerald-500 cursor-pointer ${
    on ? "bg-emerald-950 border-emerald-800 text-emerald-300" : "bg-neutral-900 border-neutral-700 text-neutral-300"
  }`;

export const Search: React.FC<{
  /** Text to search for, from elsewhere in the app. */
  preset?: { text: string; nonce: number } | null;
  onOpenFolder?: (volumeId: number, path: string) => void;
}> = ({ preset, onOpenFolder }) => {
  const toast = useToast();
  const [query, setQuery] = useState(preset?.text ?? "");
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  /** Days back, or 0 for any time. */
  const [age, setAge] = useState(0);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [folders, setFolders] = useState<FolderHit[]>([]);
  /** What the list on screen was searched with, and whether it only comes close. */
  const [shown, setShown] = useState({ query: "", close: false });

  const [files, setFiles] = useState<FileRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<"table" | "grid">("table");
  const [sortKey, setSortKey] = useState<SortKey>("best");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [lastSelectedId, setLastSelectedId] = useState<number | null>(null);
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [confirmMoveOpen, setConfirmMoveOpen] = useState(false);
  const [pendingMoveDest, setPendingMoveDest] = useState("");
  const [detailFile, setDetailFile] = useState<FileRow | null>(null);
  const [tags, setTags] = useState<TagType[]>([]);
  const [tagFilterPickerOpen, setTagFilterPickerOpen] = useState(false);
  const [batchTagPickerOpen, setBatchTagPickerOpen] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [confirmTrashOpen, setConfirmTrashOpen] = useState(false);

  // Context Menu & Rename States
  const [contextMenu, setContextMenu] = useState<{
    open: boolean;
    x: number;
    y: number;
    targetFile: FileRow | null;
  }>({ open: false, x: 0, y: 0, targetFile: null });

  const [renameModal, setRenameModal] = useState<{
    open: boolean;
    file: FileRow | null;
  }>({ open: false, file: null });

  useEffect(() => {
    listTags().then(setTags);
    listDrives().then(setDrives).catch(() => {});
  }, []);

  // Ignore responses from searches that were superseded by a newer one.
  const requestSeq = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNextReloadRef = useRef(false);

  const executeSearch = async (reset = true, queryOverride?: string, returning = false) => {
    if (!reset && (isLoadingMore || cursor === null)) return;
    const seq = reset ? ++requestSeq.current : requestSeq.current;
    const activeQuery = queryOverride !== undefined ? queryOverride : query;
    if (reset) {
      setLoading(true);
      setLoadError(null);
      setLoadMoreError(null);
    } else {
      setIsLoadingMore(true);
      setLoadMoreError(null);
    }

    try {
      if (reset) {
        // Folders are a help on the side: the files don't wait for them.
        const plain = !filters.kind && !filters.untagged && !filters.tagIds?.length && !filters.minSize && !filters.modifiedAfter;
        const looking = activeQuery.trim() && plain ? searchFolders(activeQuery, filters.volumeId) : Promise.resolve([]);
        void looking.catch(() => []).then((found) => {
          if (seq === requestSeq.current) setFolders(found);
        });
      }
      const res = await search(activeQuery, filters, sortKey, reset ? null : cursor, sortOrder);
      if (seq !== requestSeq.current) return; // stale
      // The desktop backend returns pages already in the requested order.
      const order = (rows: FileRow[]) => {
        if (isTauri() || (sortKey === "best" && activeQuery.trim())) return rows;
        return sortFileRows(rows, sortKey, sortOrder);
      };
      if (reset) {
        setFiles(order(res.rows));
        setShown({ query: activeQuery.trim(), close: !!res.close });
        // Files that went away while the user was elsewhere must not stay picked.
        if (returning) {
          const listed = new Set(res.rows.map((f) => f.id));
          setSelectedIds((prev) => new Set([...prev].filter((id) => listed.has(id))));
        }
        setTotalCount(typeof res.total === "number" ? res.total : null);
      } else {
        setFiles((prev) => order([...prev, ...res.rows]));
      }
      setCursor(res.cursor);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      console.error("Search failed:", err);
      const msg = errorMessage(err);
      if (reset) {
        setLoadError(msg);
      } else {
        setLoadMoreError(msg);
      }
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    setSelectedIds(new Set());
    setLastSelectedId(null);
    executeSearch(true);
  }, [filters, sortKey]);

  // Live debounced search as the user types (skips initial mount).
  const firstQueryRun = useRef(true);
  useEffect(() => {
    if (firstQueryRun.current) {
      firstQueryRun.current = false;
      return;
    }
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      executeSearch(true, query);
    }, 180);
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [query]);

  // Sync automatically when an Undo or another page modifies the catalog.
  useCatalogChanged((returning) => {
    const own = suppressNextReloadRef.current;
    suppressNextReloadRef.current = false;
    if (own && !returning) return;
    void executeSearch(true, undefined, returning);
    void refreshTags();
    listDrives().then(setDrives).catch(() => {});
  });

  // Asked for from Ctrl+K.
  useEffect(() => {
    if (!preset) return;
    setQuery(preset.text);
    setSortKey("best");
    setSortOrder("asc");
    setAge(0);
    setFilters(NO_FILTERS);
  }, [preset]);

  const selectedBytes = useMemo(() => {
    if (selectedIds.size === 0) return 0;
    let sum = 0;
    for (const f of files) if (selectedIds.has(f.id)) sum += f.size;
    return sum;
  }, [files, selectedIds]);

  // Direction changed: the desktop backend re-sorts all pages; the browser
  // preview re-orders what it has.
  const firstOrderRun = useRef(true);
  useEffect(() => {
    if (firstOrderRun.current) {
      firstOrderRun.current = false;
      return;
    }
    if (sortKey === "best") return;
    if (isTauri()) executeSearch(true);
    else setFiles((prev) => sortFileRows(prev, sortKey, sortOrder));
  }, [sortOrder]);

  const handleToggleSelect = (id: number, isShift?: boolean) => {
    if (isShift && lastSelectedId !== null) {
      const fromIndex = files.findIndex((f) => f.id === lastSelectedId);
      const toIndex = files.findIndex((f) => f.id === id);

      if (fromIndex !== -1 && toIndex !== -1) {
        const start = Math.min(fromIndex, toIndex);
        const end = Math.max(fromIndex, toIndex);
        const rangeFiles = files.slice(start, end + 1);

        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const f of rangeFiles) {
            next.add(f.id);
          }
          return next;
        });
        return;
      }
    }

    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        if (lastSelectedId === id) {
          setLastSelectedId(null);
        }
      } else {
        next.add(id);
        setLastSelectedId(id);
      }
      return next;
    });
  };

  const handleAddTagToDetail = async (fileId: number, tagId: number) => {
    try {
      await tagFiles([fileId], tagId);
      setFiles((prev) =>
        prev.map((f) =>
          f.id === fileId
            ? { ...f, tagIds: Array.from(new Set([...(f.tagIds || []), tagId])) }
            : f
        )
      );
      setDetailFile((prev) =>
        prev && prev.id === fileId
          ? { ...prev, tagIds: Array.from(new Set([...(prev.tagIds || []), tagId])) }
          : prev
      );
    } catch (err) {
      console.error("Failed to add tag to file:", err);
    }
  };

  const handleRemoveTagFromDetail = async (fileId: number, tagId: number) => {
    try {
      await untagFiles([fileId], tagId);
      setFiles((prev) =>
        prev.map((f) =>
          f.id === fileId
            ? { ...f, tagIds: (f.tagIds || []).filter((id) => id !== tagId) }
            : f
        )
      );
      setDetailFile((prev) =>
        prev && prev.id === fileId
          ? { ...prev, tagIds: (prev.tagIds || []).filter((id) => id !== tagId) }
          : prev
      );
    } catch (err) {
      console.error("Failed to remove tag from file:", err);
    }
  };

  const handleSelectAll = (select: boolean) => {
    if (select) {
      setSelectedIds(new Set(files.map((f) => f.id)));
      if (files.length > 0) {
        setLastSelectedId(files[0].id);
      }
    } else {
      setSelectedIds(new Set());
      setLastSelectedId(null);
    }
  };

  // Keyboard shortcut listener for Ctrl+A and Escape
  const pageActive = usePageActive();
  useSpaceToLook(() => lookAtChosen(files, selectedIds));
  useEffect(() => {
    if (!pageActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      if (contextMenu.open) {
        setContextMenu((prev) => ({ ...prev, open: false }));
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        handleSelectAll(true);
      } else if (
        (e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || e.ctrlKey))) &&
        selectedIds.size > 0 &&
        !detailFile &&
        !batchTagPickerOpen &&
        !confirmTrashOpen &&
        !confirmMoveOpen &&
        !moveModalOpen &&
        !renameModal.open
      ) {
        e.preventDefault();
        setConfirmTrashOpen(true);
      } else if (
        e.key === "Escape" &&
        selectedIds.size > 0 &&
        !detailFile &&
        !batchTagPickerOpen &&
        !confirmTrashOpen &&
        !confirmMoveOpen &&
        !moveModalOpen &&
        !renameModal.open
      ) {
        handleSelectAll(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    pageActive,
    files,
    selectedIds.size,
    contextMenu.open,
    detailFile,
    batchTagPickerOpen,
    confirmTrashOpen,
    confirmMoveOpen,
    moveModalOpen,
    renameModal.open,
  ]);

  const handleContextMenu = (file: FileRow, e: React.MouseEvent) => {
    setSelectedIds((prev) => {
      if (prev.has(file.id)) {
        return prev;
      }
      setLastSelectedId(file.id);
      return new Set([file.id]);
    });

    setContextMenu({
      open: true,
      x: e.clientX,
      y: e.clientY,
      targetFile: file,
    });
  };

  const handleConfirmRename = async (fileId: number, newName: string) => {
    const updated = await renameFile(fileId, newName);
    setFiles((prev) => prev.map((f) => (f.id === fileId ? updated : f)));
    if (detailFile && detailFile.id === fileId) {
      setDetailFile(updated);
    }
    toast.success(`Renamed to "${newName}"`);
    suppressNextReloadRef.current = true;
    notifyCatalogChanged();
  };

  const handleRequestMove = async (destination: string) => {
    setPendingMoveDest(destination);
    setMoveModalOpen(false);
    setConfirmMoveOpen(true);
  };

  const handleExecuteMove = async () => {
    const ids = Array.from(selectedIds);
    const destination = pendingMoveDest;
    try {
      const report = await moveFiles(ids, destination);
      setConfirmMoveOpen(false);
      setSelectedIds(new Set());
      setLastSelectedId(null);
      const summary = describeReport(`Moved to "${destination || "root"}":`, report);
      if (report.failed > 0) {
        toast.error(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      } else {
        toast.success(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      }
      suppressNextReloadRef.current = true;
      notifyCatalogChanged();
      await executeSearch(true);
    } catch (err) {
      console.error("Move failed:", err);
      toast.error(`Move failed: ${errorMessage(err)}`);
    } finally {
      setConfirmMoveOpen(false);
      setPendingMoveDest("");
    }
  };

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortOrder("asc");
    }
  };

  const handleTrashSelected = async () => {
    const ids = Array.from(selectedIds);
    try {
      const report = await trashFiles(ids);
      setConfirmTrashOpen(false);
      setSelectedIds(new Set());
      setLastSelectedId(null);
      const summary = describeReport("Moved to safe trash:", report);
      if (report.failed > 0) {
        toast.error(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      } else {
        toast.success(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      }
      suppressNextReloadRef.current = true;
      notifyCatalogChanged();
      await executeSearch(true);
    } catch (err) {
      console.error("Trash failed:", err);
      toast.error(`Trash failed: ${errorMessage(err)}`);
      setConfirmTrashOpen(false);
    }
  };

  const refreshTags = async () => {
    const allTags = await listTags();
    setTags(allTags);
  };

  const handleCreateTagDirectly = async (
    name: string,
    category: string | null,
    color: string | null
  ) => {
    const created = await createTag(name, category, color);
    await refreshTags();
    return created;
  };

  const handleUpdateTag = async (
    id: number,
    name: string,
    category: string | null,
    color: string | null
  ) => {
    const updated = await updateTag(id, name, category, color);
    await refreshTags();
    return updated;
  };

  const handleDeleteTag = async (id: number) => {
    await deleteTag(id);
    await refreshTags();
  };

  const handleBatchTag = async (tagId: number) => {
    const ids = Array.from(selectedIds);
    try {
      await tagFiles(ids, tagId);
      const tag = tags.find((t) => t.id === tagId);
      toast.success(`Tagged ${ids.length} ${ids.length === 1 ? "file" : "files"} with "${tag?.name || "Tag"}"`);
      await refreshTags();
    } catch (err) {
      toast.error(`Tagging failed: ${errorMessage(err)}`);
    }
  };

  const handleBatchMultiTag = async (selectedTagsList: TagType[]) => {
    const ids = Array.from(selectedIds);
    try {
      for (const t of selectedTagsList) {
        await tagFiles(ids, t.id);
      }
      const tagNames = selectedTagsList.map((t) => t.name).join(", ");
      toast.success(`Applied ${selectedTagsList.length} tags (${tagNames}) to ${ids.length} ${ids.length === 1 ? "file" : "files"}`);
      await refreshTags();
    } catch (err) {
      toast.error(`Tagging failed: ${errorMessage(err)}`);
    }
  };

  const handleRemoveFilterTag = (tagIdToRemove: number) => {
    setFilters((prev) => {
      const nextTagIds = (prev.tagIds || []).filter((id) => id !== tagIdToRemove);
      return {
        ...prev,
        tagIds: nextTagIds,
        tagId: nextTagIds[0] || null,
      };
    });
  };

  const handleClearAllFilterTags = () => {
    setFilters((prev) => ({
      ...prev,
      tagIds: [],
      tagId: null,
    }));
  };

  const handleToggleTagMode = () => {
    setFilters((prev) => ({
      ...prev,
      tagMode: prev.tagMode === "all" ? "any" : "all",
    }));
  };

  const isFiltered =
    filters.kind !== null ||
    filters.minSize !== null ||
    filters.modifiedAfter !== null ||
    filters.volumeId !== null ||
    !!filters.untagged ||
    (filters.tagIds?.length ?? 0) > 0;
  const hasActiveFilters = isFiltered || query.trim().length > 0;

  const handleResetFilters = () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    setQuery("");
    setAge(0);
    setFilters(NO_FILTERS);
  };

  const kinds: (Kind | "all")[] = ["all", "image", "video", "audio", "pdf", "doc", "archive", "code", "other"];

  return (
    <div id="page-search" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200">
      {/* Top Search Bar */}
      <div className="p-4 border-b border-neutral-800 bg-neutral-900/40 space-y-3 shrink-0">
        <div className="flex items-center gap-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
              void executeSearch(true, query);
            }}
            className="flex-1 relative flex items-center"
          >
            <SearchIcon className="w-4 h-4 text-neutral-500 absolute left-3 pointer-events-none" />
            <input
              data-page-filter
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
                  setQuery("");
                  void executeSearch(true, "");
                }
              }}
              placeholder="Search file and folder names, in any order…"
              title={"Words can be in any order.\n\"two words\" stay together, -word leaves files out, *.pdf finds by ending."}
              className="w-full pl-9 pr-9 py-2 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500 transition-colors"
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
                  setQuery("");
                  void executeSearch(true, "");
                }}
                className="absolute right-2.5 text-neutral-500 hover:text-neutral-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-px rounded border border-neutral-700 bg-neutral-800 text-[11px] font-mono text-neutral-500 absolute right-2.5 pointer-events-none">
                /
              </kbd>
            )}
          </form>

          {/* View Mode Toggle */}
          <div className="flex items-center bg-neutral-800 rounded border border-neutral-700 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`p-1.5 rounded ${viewMode === "table" ? "bg-neutral-700 text-emerald-400" : "text-neutral-400 hover:text-neutral-200"}`}
              title="Table view"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`p-1.5 rounded ${viewMode === "grid" ? "bg-neutral-700 text-emerald-400" : "text-neutral-400 hover:text-neutral-200"}`}
              title="Grid view"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <div className="flex items-center gap-1.5 text-neutral-400 mr-1">
            <Filter className="w-3 h-3 text-neutral-500" />
            <span>Kind:</span>
          </div>
          {kinds.map((k) => {
            const isActive = (k === "all" && filters.kind === null) || filters.kind === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() =>
                  setFilters((prev) => ({
                    ...prev,
                    kind: k === "all" ? null : (k as Kind),
                  }))
                }
                className={pill(isActive)}
              >
                {KIND_NAMES[k] ?? k}
              </button>
            );
          })}

          {/* Min size & Untagged filters */}
          <select
            aria-label="Minimum file size"
            value={filters.minSize ?? ""}
            onChange={(e) =>
              setFilters((prev) => ({
                ...prev,
                minSize: e.target.value ? Number(e.target.value) : null,
              }))
            }
            className={picker(filters.minSize !== null)}
          >
            <option value="">Any size</option>
            <option value={1024 * 1024}>≥ 1 MB</option>
            <option value={10 * 1024 * 1024}>≥ 10 MB</option>
            <option value={100 * 1024 * 1024}>≥ 100 MB</option>
            <option value={1024 * 1024 * 1024}>≥ 1 GB</option>
          </select>

          <select
            aria-label="Changed"
            value={age}
            onChange={(e) => {
              const days = Number(e.target.value);
              setAge(days);
              setFilters((prev) => ({ ...prev, modifiedAfter: days ? Date.now() - days * DAY : null }));
            }}
            className={picker(age > 0)}
          >
            <option value={0}>Any time</option>
            {AGES.map(([label, days]) => (
              <option key={days} value={days}>
                {label}
              </option>
            ))}
          </select>

          {drives.length > 1 && (
            <select
              aria-label="Drive"
              value={filters.volumeId ?? ""}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, volumeId: e.target.value ? Number(e.target.value) : null }))
              }
              className={`max-w-[11rem] ${picker(filters.volumeId !== null)}`}
            >
              <option value="">All drives</option>
              {drives.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label || d.mountPath}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            aria-pressed={!!filters.untagged}
            onClick={() =>
              setFilters((prev) => ({
                ...prev,
                untagged: !prev.untagged,
              }))
            }
            className={pill(!!filters.untagged)}
          >
            Untagged
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="text-[12px] text-emerald-400 hover:text-emerald-300 font-medium px-1 cursor-pointer"
            >
              Reset filters
            </button>
          )}

          {/* Categorized Multi-Tag filter controls */}
          <div className="ml-auto relative flex flex-wrap items-center gap-1.5">
            {/* Active Tag Chips */}
            {(filters.tagIds || []).map((tid) => {
              const tagObj = tags.find((t) => t.id === tid);
              if (!tagObj) return null;
              return (
                <div
                  key={tid}
                  className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-950/80 border border-emerald-800 text-xs text-emerald-300"
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: tagObj.color || "#10b981" }}
                  />
                  <span className="font-medium text-[12px] truncate max-w-[130px]">
                    {tagObj.category ? `${tagObj.category} • ` : ""}
                    {tagObj.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRemoveFilterTag(tid)}
                    className="text-emerald-400 hover:text-emerald-100 p-0.5 cursor-pointer ml-0.5"
                    title={`Remove ${tagObj.name} filter`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}

            {/* Mode Toggle (AND / OR) when 2+ tags selected */}
            {(filters.tagIds || []).length > 1 && (
              <button
                type="button"
                id="btn-toggle-tag-mode"
                onClick={handleToggleTagMode}
                className="tabular-nums px-2 py-0.5 rounded text-[12px] font-medium border transition-colors cursor-pointer bg-neutral-800 hover:bg-neutral-750 border-neutral-700 text-amber-300 hover:text-amber-200"
                title={`Currently matching ${filters.tagMode === "all" ? "ALL tags (AND)" : "ANY tag (OR)"}. Click to toggle.`}
              >
                {filters.tagMode === "all" ? "Has all of these" : "Has any of these"}
              </button>
            )}

            {/* Clear All Tags */}
            {(filters.tagIds || []).length > 0 && (
              <button
                type="button"
                id="btn-clear-all-tag-filters"
                onClick={handleClearAllFilterTags}
                className="text-[12px] text-neutral-400 hover:text-neutral-200 px-1 py-0.5 cursor-pointer"
                title="Clear all tag filters"
              >
                Clear tags
              </button>
            )}

            {/* Filter by Tags button */}
            <button
              type="button"
              id="btn-open-search-tag-filter"
              onClick={() => setTagFilterPickerOpen((prev) => !prev)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors cursor-pointer border ${
                (filters.tagIds || []).length > 0
                  ? "bg-neutral-800 border-neutral-700 text-neutral-200 hover:text-neutral-100"
                  : "bg-neutral-800/80 hover:bg-neutral-800 border-neutral-700 text-neutral-300"
              }`}
            >
              <TagIcon className="w-3 h-3 text-emerald-400" />
              <span>
                {(filters.tagIds || []).length > 0
                  ? `Filter by Tags (${(filters.tagIds || []).length})`
                  : "Filter by Tag..."}
              </span>
            </button>

            {tagFilterPickerOpen && (
              <div className="absolute right-0 top-full mt-2 z-50">
                <TagPicker
                  tags={tags}
                  multiSelect={true}
                  allowEmptyApply={true}
                  selectedTagIds={filters.tagIds || []}
                  onApplyMultiTags={(selectedTags) => {
                    const ids = selectedTags.map((t) => t.id);
                    setFilters((prev) => ({
                      ...prev,
                      tagIds: ids,
                      tagId: ids[0] || null,
                    }));
                    setTagFilterPickerOpen(false);
                  }}
                  onCreateTag={handleCreateTagDirectly}
                  onOpenManager={() => {
                    setTagFilterPickerOpen(false);
                    setTagManagerOpen(true);
                  }}
                  onClose={() => setTagFilterPickerOpen(false)}
                  title="Filter by Tags"
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Batch Actions Bar */}
      {selectedIds.size > 0 && (
        <div className="h-10 px-4 bg-emerald-950/40 border-b border-emerald-900/60 flex items-center justify-between text-xs text-emerald-200 shrink-0">
          <div className="flex items-center gap-2 tabular-nums">
            <span className="font-semibold">{selectedIds.size}</span>
            <span>{selectedIds.size === 1 ? "file" : "files"} selected</span>
            <span className="text-neutral-500">·</span>
            <span className="tabular-nums text-emerald-300">{formatBytes(selectedBytes)}</span>
            <button
              type="button"
              onClick={() => handleSelectAll(false)}
              className="text-neutral-400 hover:text-neutral-200 ml-1 text-[12px] underline cursor-pointer"
            >
              Clear
            </button>
          </div>
          <div className="flex items-center gap-2">
            {/* Batch Tagging */}
            <div className="relative">
              <button
                type="button"
                id="btn-open-search-batch-tag"
                onClick={() => setBatchTagPickerOpen((prev) => !prev)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-850 border border-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer transition-colors"
              >
                <TagIcon className="w-3 h-3 text-emerald-400" />
                <span>Tag</span>
              </button>

              {batchTagPickerOpen && (
                <div className="absolute right-0 top-full mt-2 z-50">
                  <TagPicker
                    tags={tags}
                    multiSelect={true}
                    onSelectTag={(t) => {
                      handleBatchTag(t.id);
                      setBatchTagPickerOpen(false);
                    }}
                    onApplyMultiTags={(selectedTags) => {
                      handleBatchMultiTag(selectedTags);
                      setBatchTagPickerOpen(false);
                    }}
                    onCreateTag={handleCreateTagDirectly}
                    onOpenManager={() => {
                      setBatchTagPickerOpen(false);
                      setTagManagerOpen(true);
                    }}
                    onClose={() => setBatchTagPickerOpen(false)}
                    title={`Tag ${selectedIds.size} Selected Files`}
                  />
                </div>
              )}
            </div>

            {/* Move Button */}
            <button
              type="button"
              id="btn-search-move-selected"
              onClick={() => setMoveModalOpen(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-850 border border-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer transition-colors"
            >
              <FolderInput className="w-3.5 h-3.5 text-emerald-400" />
              <span>Move</span>
            </button>

            <button
              type="button"
              id="btn-search-trash-selected"
              onClick={() => setConfirmTrashOpen(true)}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-red-950/80 hover:bg-red-900 border border-red-800 text-red-300 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Trash</span>
            </button>
          </div>
        </div>
      )}

      {/* What was found, and in which order */}
      {!loadError && totalCount !== null && totalCount > 0 && (
        <div className="px-4 pt-2 space-y-2 shrink-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-neutral-500 tabular-nums">
            {shown.close && (
              <span role="status" className="text-amber-300">
                Nothing matches “{shown.query}” exactly. These come close.
              </span>
            )}
            <span>
              {totalCount.toLocaleString()} {totalCount === 1 ? "file" : "files"} found
              {files.length < totalCount && ` · showing ${files.length.toLocaleString()} (scroll for more)`}
            </span>
            <label className="ml-auto flex items-center gap-1.5">
              <span>Order</span>
              <select
                aria-label="Order"
                value={SORTS.some(([, k, o]) => k === sortKey && o === sortOrder) ? `${sortKey}:${sortOrder}` : ""}
                onChange={(e) => {
                  const [key, order] = e.target.value.split(":") as [SortKey, "asc" | "desc"];
                  setSortKey(key);
                  setSortOrder(order);
                }}
                className={picker(false)}
              >
                {!SORTS.some(([, k, o]) => k === sortKey && o === sortOrder) && <option value="">As in the list</option>}
                {SORTS.map(([label, key, order]) => (
                  <option key={label} value={`${key}:${order}`}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      )}
      {folders.length > 0 && onOpenFolder && (
        <div className="px-4 pt-2 flex items-center gap-1.5 overflow-x-auto shrink-0" aria-label="Folders found">
          {folders.map((f) => (
            <button
              key={`${f.volumeId}:${f.path}`}
              type="button"
              onClick={() => onOpenFolder(f.volumeId, f.path)}
              title={`Open this folder: ${f.path}`}
              className="flex items-center gap-1.5 shrink-0 max-w-[16rem] px-2.5 py-1 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 hover:border-neutral-700 text-[12px] text-neutral-200 transition-colors cursor-pointer"
            >
              <Folder className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
              <span className="truncate">
                <Marked text={f.name} query={shown.query} />
              </span>
              <span className="text-neutral-500 tabular-nums">{f.fileCount.toLocaleString()}</span>
            </button>
          ))}
        </div>
      )}

      {/* Results Container */}
      <div className="flex-1 flex flex-col min-h-0 p-3 overflow-hidden">
        {loadError && files.length > 0 && (
          <div className="mb-2 shrink-0">
            <ErrorState
              compact
              title="Couldn't load files"
              message={loadError}
              onRetry={() => executeSearch(true)}
            />
          </div>
        )}
        {loading && files.length === 0 ? (
          viewMode === "grid" ? <GridSkeleton /> : <TableSkeleton />
        ) : loadError && files.length === 0 ? (
          <ErrorState
            title="Couldn't load files"
            message={loadError}
            onRetry={() => executeSearch(true)}
          />
        ) : files.length === 0 ? (
          <Empty
            title={query.trim() ? `Nothing found for “${query.trim()}”` : "No files here"}
            description={
              isFiltered
                ? "Some filters are on. Without them there may be more."
                : query.trim()
                  ? "Try fewer or shorter words. The order doesn't matter, and neither do capitals or accents."
                  : "Add a folder or a drive in the Library first."
            }
            action={
              isFiltered
                ? {
                    label: "Search without filters",
                    onClick: () => {
                      setAge(0);
                      setFilters(NO_FILTERS);
                    },
                  }
                : undefined
            }
          />
        ) : viewMode === "table" ? (
          <FileTable
            files={files}
            tags={tags}
            selectedIds={selectedIds}
            onToggleSelect={handleToggleSelect}
            onSelectAll={handleSelectAll}
            onRowClick={(file) => setDetailFile(file)}
            onContextMenu={handleContextMenu}
            sortKey={sortKey}
            sortOrder={sortOrder}
            onSort={handleSort}
            hasMore={cursor !== null}
            onLoadMore={() => executeSearch(false)}
            isLoadingMore={isLoadingMore}
            loadMoreError={loadMoreError}
            onRetryLoadMore={() => {
              setLoadMoreError(null);
              executeSearch(false);
            }}
            refreshing={loading}
            query={shown.close ? undefined : shown.query}
            onOpenFolder={(path, file) => onOpenFolder?.(file.volumeId, path)}
            onTrashSingle={(id) => {
              setSelectedIds(new Set([id]));
              setConfirmTrashOpen(true);
            }}
          />
        ) : (
          <FileGrid
            files={files}
            tags={tags}
            selectedIds={selectedIds}
            onToggleSelect={handleToggleSelect}
            onRowClick={(file) => setDetailFile(file)}
            onContextMenu={handleContextMenu}
            hasMore={cursor !== null}
            onLoadMore={() => executeSearch(false)}
            isLoadingMore={isLoadingMore}
            loadMoreError={loadMoreError}
            onRetryLoadMore={() => {
              setLoadMoreError(null);
              executeSearch(false);
            }}
            refreshing={loading}
            query={shown.close ? undefined : shown.query}
          />
        )}
      </div>

      {/* Confirm Bulk Deletion Modal */}
      <Confirm
        open={confirmTrashOpen}
        title={selectedIds.size > 1 ? `Confirm Bulk Deletion (${selectedIds.size} files)` : "Confirm Deletion"}
        description={`Are you sure you want to move ${selectedIds.size} selected file${
          selectedIds.size > 1 ? "s" : ""
        } to safe trash? This will remove the files from their current location. You can undo this anytime from the notification or History.`}
        confirmLabel={selectedIds.size > 1 ? `Delete ${selectedIds.size} Files` : "Delete File"}
        cancelLabel="Cancel"
        isDestructive
        iconType="destructive"
        itemsCount={selectedIds.size}
        itemsPreview={files
          .filter((f) => selectedIds.has(f.id))
          .map((f) => ({ name: f.name, size: f.size, file: f }))}
        onConfirm={handleTrashSelected}
        onCancel={() => setConfirmTrashOpen(false)}
      />

      {/* Confirm Bulk Move Modal */}
      <Confirm
        open={confirmMoveOpen}
        title={selectedIds.size > 1 ? `Confirm Bulk Move (${selectedIds.size} files)` : "Confirm Move"}
        description={`Are you sure you want to move ${selectedIds.size} selected file${
          selectedIds.size > 1 ? "s" : ""
        } to "${pendingMoveDest || "root"}"? This will update the catalog location for all selected files to prevent accidental data displacement.`}
        confirmLabel={selectedIds.size > 1 ? `Move ${selectedIds.size} Files` : "Move File"}
        cancelLabel="Cancel"
        iconType="move"
        destination={pendingMoveDest}
        itemsCount={selectedIds.size}
        itemsPreview={files
          .filter((f) => selectedIds.has(f.id))
          .map((f) => ({ name: f.name, size: f.size, file: f }))}
        onConfirm={handleExecuteMove}
        onCancel={() => {
          setConfirmMoveOpen(false);
          setPendingMoveDest("");
        }}
      />

      {/* Tag Manager Modal */}
      <TagManagerModal
        isOpen={tagManagerOpen}
        tags={tags}
        onClose={() => setTagManagerOpen(false)}
        onCreateTag={handleCreateTagDirectly}
        onUpdateTag={handleUpdateTag}
        onDeleteTag={handleDeleteTag}
        onRefresh={refreshTags}
      />

      {/* File Detail Modal */}
      <FileDetailModal
        file={detailFile}
        onClose={() => setDetailFile(null)}
        tags={tags}
        onAddTag={handleAddTagToDetail}
        onRemoveTag={handleRemoveTagFromDetail}
        onTrash={(fileId) => {
          setSelectedIds(new Set([fileId]));
          setDetailFile(null);
          setConfirmTrashOpen(true);
        }}
      />

      {/* Move Files Modal */}
      <MoveModal
        open={moveModalOpen}
        onClose={() => setMoveModalOpen(false)}
        selectedFiles={files.filter((f) => selectedIds.has(f.id))}
        availableFolders={Array.from(
          new Set(files.map((f) => f.parentPath).filter(Boolean))
        )}
        onConfirmMove={handleRequestMove}
      />

      {/* Right-click Context Menu */}
      <ContextMenu
        open={contextMenu.open}
        position={{ x: contextMenu.x, y: contextMenu.y }}
        onClose={() => setContextMenu((prev) => ({ ...prev, open: false }))}
        targetFile={contextMenu.targetFile}
        selectedCount={selectedIds.size}
        onViewDetails={(file) => setDetailFile(file)}
        onRename={(file) => setRenameModal({ open: true, file })}
        onMove={() => setMoveModalOpen(true)}
        onDelete={() => setConfirmTrashOpen(true)}
        onTag={() => setBatchTagPickerOpen(true)}
        onOpen={(file) => openFile(file.id)}
        onReveal={(file) => revealFile(file.id)}
      />

      {/* Rename File Modal */}
      <RenameModal
        open={renameModal.open}
        file={renameModal.file}
        onClose={() => setRenameModal({ open: false, file: null })}
        onConfirmRename={handleConfirmRename}
      />
    </div>
  );
};
