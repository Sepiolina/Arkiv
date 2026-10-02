import React, { useEffect, useMemo, useState } from "react";
import {
  Archive,
  CheckCircle2,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  HardDrive,
  LayoutGrid,
  List,
  ListOrdered,
  RefreshCw,
  Search as SearchIcon,
  ShieldCheck,
  Tag as TagIcon,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import {
  applyOrganize,
  batchRenameFiles,
  browse,
  createArchive,
  createTag,
  deleteTag,
  listDrives,
  listRoots,
  listTags,
  moveFiles,
  openFile,
  planOrganize,
  renameFile,
  revealFile,
  scanRootWithProgress,
  selectiveScan,
  startScan,
  tagFiles,
  trashFiles,
  untagFiles,
  updateTag,
  errorMessage,
} from "../api";
import { Confirm } from "../components/Confirm";
import { ContextMenu } from "../components/ContextMenu";
import { Empty } from "../components/Empty";
import { FileDetailModal } from "../components/FileDetailModal";
import { FileGrid } from "../components/FileGrid";
import { FileTable } from "../components/FileTable";
import { BatchRenameModal } from "../components/BatchRenameModal";
import { BreadcrumbBar } from "../components/BreadcrumbBar";
import { MoveModal } from "../components/MoveModal";
import { RenameModal } from "../components/RenameModal";
import { TagManagerModal } from "../components/TagManagerModal";
import { TagPicker } from "../components/TagPicker";
import { DriveInfo, FileRow, Report, Root, SortKey, Tag as TagType } from "../types";

/** Short user-facing summary of a backend operation report. */
const describeReport = (verb: string, r: Report): string => {
  const parts = [`${verb} ${r.ok} file(s)`];
  if (r.skipped) parts.push(`${r.skipped} skipped`);
  if (r.failed) parts.push(`${r.failed} failed`);
  let msg = parts.join(", ");
  if (r.messages && r.messages.length > 0 && (r.failed || r.skipped)) {
    msg += ` — ${r.messages[0]}`;
  }
  return msg;
};

export const Browse: React.FC = () => {
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [roots, setRoots] = useState<Root[]>([]);
  const [selectedVolumeId, setSelectedVolumeId] = useState<number>(1);
  const [currentPath, setCurrentPath] = useState<string>("");

  const [files, setFiles] = useState<FileRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [detailFile, setDetailFile] = useState<FileRow | null>(null);
  const [quickFilter, setQuickFilter] = useState<string>("");

  const [viewMode, setViewMode] = useState<"table" | "grid">("table");
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [lastSelectedId, setLastSelectedId] = useState<number | null>(null);
  const [tags, setTags] = useState<TagType[]>([]);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);

  // Dialogs
  const [confirmTrashOpen, setConfirmTrashOpen] = useState(false);
  const [confirmMoveOpen, setConfirmMoveOpen] = useState(false);
  const [pendingMoveDest, setPendingMoveDest] = useState<string>("");
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [archiveName, setArchiveName] = useState("archive.arkiv");
  const [organizeModalOpen, setOrganizeModalOpen] = useState(false);
  const [organizeMode, setOrganizeMode] = useState("kind");
  const [organizeDest, setOrganizeDest] = useState("/organized");
  const [selectiveScanModalOpen, setSelectiveScanModalOpen] = useState(false);
  const [selectiveSubpath, setSelectiveSubpath] = useState("");
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const flash = (msg: string, ms = 4000) => {
    setScanMessage(msg);
    setTimeout(() => setScanMessage((cur) => (cur === msg ? null : cur)), ms);
  };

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
  const [batchRenameOpen, setBatchRenameOpen] = useState(false);

  // Folder multi-tag filter state
  const [filterTagIds, setFilterTagIds] = useState<number[]>([]);
  const [filterTagMode, setFilterTagMode] = useState<"any" | "all">("any");
  const [browseTagFilterOpen, setBrowseTagFilterOpen] = useState(false);

  // Initial loads
  useEffect(() => {
    const fetchInit = async () => {
      try {
        const [allDrives, allRoots, allTags] = await Promise.all([
          listDrives(),
          listRoots(),
          listTags(),
        ]);
        setDrives(allDrives);
        setRoots(allRoots);
        setTags(allTags);
        // Prefer a volume that actually contains indexed folders.
        const withRoots = allDrives.find((d) => allRoots.some((r) => r.volumeId === d.id));
        const initial = withRoots || allDrives[0];
        if (initial) {
          setSelectedVolumeId(initial.id);
        }
      } catch (err) {
        flash(`Failed to load volumes: ${errorMessage(err)}`, 8000);
      }
    };
    fetchInit();
  }, []);

  // Fetch directory files
  const loadFiles = async (reset = true) => {
    if (reset) {
      setLoading(true);
    } else {
      setIsLoadingMore(true);
    }

    try {
      const currentCursor = reset ? null : cursor;
      const res = await browse(selectedVolumeId, currentPath, sortKey, currentCursor);
      if (reset) {
        setFiles(res.rows);
      } else {
        setFiles((prev) => [...prev, ...res.rows]);
      }
      setCursor(res.cursor);
    } catch (err) {
      console.error("Failed to browse files:", err);
      flash(`Failed to load files: ${errorMessage(err)}`, 8000);
    } finally {
      setLoading(false);
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    setSelectedIds(new Set());
    setLastSelectedId(null);
    loadFiles(true);
  }, [selectedVolumeId, currentPath, sortKey]);

  // Current filtered file list (respects quick filter and multi-tag filtering)
  const displayedFiles = useMemo(() => {
    let result = files;
    if (quickFilter.trim()) {
      const q = quickFilter.trim().toLowerCase();
      result = result.filter((f) => f.name.toLowerCase().includes(q));
    }
    if (filterTagIds.length > 0) {
      result = result.filter((f) => {
        const fileTags = f.tagIds || [];
        if (filterTagMode === "all") {
          return filterTagIds.every((tid) => fileTags.includes(tid));
        } else {
          return filterTagIds.some((tid) => fileTags.includes(tid));
        }
      });
    }
    const dir = sortOrder === "asc" ? 1 : -1;
    const byName = (a: FileRow, b: FileRow) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    const sorted = [...result].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "size":
          cmp = a.size - b.size;
          break;
        case "modified":
          cmp = a.mtimeNs - b.mtimeNs;
          break;
        case "kind":
          cmp = (a.kind || "").localeCompare(b.kind || "");
          break;
        case "ext":
          cmp = (a.ext || "").localeCompare(b.ext || "", undefined, { sensitivity: "base" });
          break;
        default:
          cmp = 0;
      }
      if (cmp === 0) cmp = byName(a, b);
      return cmp * dir;
    });
    return sorted;
  }, [files, quickFilter, filterTagIds, filterTagMode, sortKey, sortOrder]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortOrder("asc");
    }
  };

  const handleToggleSelect = (id: number, isShift?: boolean) => {
    if (isShift && lastSelectedId !== null) {
      const fromIndex = displayedFiles.findIndex((f) => f.id === lastSelectedId);
      const toIndex = displayedFiles.findIndex((f) => f.id === id);

      if (fromIndex !== -1 && toIndex !== -1) {
        const start = Math.min(fromIndex, toIndex);
        const end = Math.max(fromIndex, toIndex);
        const rangeFiles = displayedFiles.slice(start, end + 1);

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

  const handleSelectAll = (select: boolean) => {
    if (select) {
      setSelectedIds(new Set(displayedFiles.map((f) => f.id)));
      if (displayedFiles.length > 0) {
        setLastSelectedId(displayedFiles[0].id);
      }
    } else {
      setSelectedIds(new Set());
      setLastSelectedId(null);
    }
  };

  // Keyboard shortcut listener for Ctrl+A and Escape
  useEffect(() => {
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
        e.key === "F2" &&
        selectedIds.size > 0 &&
        !detailFile &&
        !tagPickerOpen &&
        !confirmTrashOpen &&
        !confirmMoveOpen &&
        !moveModalOpen &&
        !renameModal.open &&
        !batchRenameOpen &&
        !archiveModalOpen &&
        !organizeModalOpen &&
        !selectiveScanModalOpen
      ) {
        e.preventDefault();
        if (selectedIds.size > 1) {
          setBatchRenameOpen(true);
        } else {
          const firstId = Array.from(selectedIds)[0];
          const target = files.find((f) => f.id === firstId);
          if (target) {
            setRenameModal({ open: true, file: target });
          }
        }
      } else if (
        (e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || e.ctrlKey))) &&
        selectedIds.size > 0 &&
        !detailFile &&
        !tagPickerOpen &&
        !confirmTrashOpen &&
        !confirmMoveOpen &&
        !moveModalOpen &&
        !renameModal.open &&
        !batchRenameOpen &&
        !archiveModalOpen &&
        !organizeModalOpen &&
        !selectiveScanModalOpen
      ) {
        e.preventDefault();
        setConfirmTrashOpen(true);
      } else if (
        e.key === "Escape" &&
        selectedIds.size > 0 &&
        !detailFile &&
        !tagPickerOpen &&
        !confirmTrashOpen &&
        !confirmMoveOpen &&
        !moveModalOpen &&
        !renameModal.open &&
        !batchRenameOpen &&
        !archiveModalOpen &&
        !organizeModalOpen &&
        !selectiveScanModalOpen
      ) {
        handleSelectAll(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    displayedFiles,
    selectedIds.size,
    contextMenu.open,
    detailFile,
    tagPickerOpen,
    confirmTrashOpen,
    confirmMoveOpen,
    moveModalOpen,
    renameModal.open,
    batchRenameOpen,
    archiveModalOpen,
    organizeModalOpen,
    selectiveScanModalOpen,
  ]);

  const handleContextMenu = (file: FileRow, e: React.MouseEvent) => {
    // If target file is not in selectedIds, select ONLY this file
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
    setScanMessage(`Renamed to "${newName}"`);
    setTimeout(() => setScanMessage(null), 3500);
  };

  const handleBatchRename = async (operations: Array<{ fileId: number; newName: string }>) => {
    const res = await batchRenameFiles(operations);
    const updatedMap = new Map<number, FileRow>();
    for (const updated of res.updatedFiles) {
      updatedMap.set(updated.id, updated);
    }

    setFiles((prev) => prev.map((f) => updatedMap.get(f.id) || f));
    if (detailFile && updatedMap.has(detailFile.id)) {
      setDetailFile(updatedMap.get(detailFile.id)!);
    }

    setScanMessage(
      `Batch renamed ${res.report.ok} file(s). You can undo this action anytime from Settings.`
    );
    setTimeout(() => setScanMessage(null), 4000);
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
      flash(
        `${describeReport("Moved", report)} → "${destination || "volume root"}". Undo from Settings › History.`,
        6000
      );
      loadFiles(true);
    } catch (err) {
      console.error("Failed to move files:", err);
      flash(`Move failed: ${errorMessage(err)}`, 8000);
    } finally {
      setConfirmMoveOpen(false);
      setPendingMoveDest("");
    }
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

  const handleRescan = async () => {
    const volumeRoots = roots.filter((r) => r.volumeId === selectedVolumeId);
    if (volumeRoots.length === 0) {
      flash("No indexed folders on this volume yet. Add a folder in Settings › Roots first.", 6000);
      return;
    }
    setScanMessage(`Scanning volume contents...`);
    let total = 0;
    try {
      for (const root of volumeRoots) {
        const res = await scanRootWithProgress(root.id, (progress) => {
          if (progress.done !== undefined && progress.done > 0) {
            setScanMessage(`Scanning ${root.alias || root.relPath}: ${progress.done} files (${progress.current})`);
          }
        });
        total += res.scannedFiles;
      }
      await loadFiles(true);
      flash(`Scan complete: ${total} files indexed.`);
    } catch (e) {
      console.error("Scan error:", e);
      flash(`Scan error: ${errorMessage(e)}`, 8000);
    }
  };

  const handleOpenSelectiveScan = (pathOverride?: string) => {
    setSelectiveSubpath(pathOverride !== undefined ? pathOverride : currentPath);
    setSelectiveScanModalOpen(true);
  };

  const handleStartSelectiveScan = async () => {
    const root = roots.find((r) => r.volumeId === selectedVolumeId);
    if (!root) {
      flash("Add a folder on this volume in Settings › Roots before scanning.", 6000);
      setSelectiveScanModalOpen(false);
      return;
    }
    try {
      await selectiveScan(root.id, selectiveSubpath.trim() || undefined);
      flash(`Selective scan started for path: ${selectiveSubpath || "/"}`, 3500);
    } catch (err) {
      flash(`Scan failed: ${errorMessage(err)}`, 8000);
    } finally {
      setSelectiveScanModalOpen(false);
    }
  };

  const handleTrashSelected = async () => {
    const ids = Array.from(selectedIds);
    try {
      const report = await trashFiles(ids);
      setConfirmTrashOpen(false);
      setSelectedIds(new Set());
      setLastSelectedId(null);
      flash(`${describeReport("Moved to safe trash:", report)}. Undo from Settings › History.`, 6000);
      loadFiles(true);
    } catch (err) {
      console.error("Failed to trash files:", err);
      setConfirmTrashOpen(false);
      flash(`Trash failed: ${errorMessage(err)}`, 8000);
    }
  };

  const refreshTags = async () => {
    const allTags = await listTags();
    setTags(allTags);
  };

  const handleTagSelected = async (tagId: number) => {
    const ids = Array.from(selectedIds);
    try {
      await tagFiles(ids, tagId);
    } catch (err) {
      flash(`Tagging failed: ${errorMessage(err)}`, 8000);
      return;
    }
    const tag = tags.find((t) => t.id === tagId);
    setFiles((prev) =>
      prev.map((f) =>
        selectedIds.has(f.id) ? { ...f, tagIds: Array.from(new Set([...(f.tagIds || []), tagId])) } : f
      )
    );
    flash(`Tagged ${ids.length} files with "${tag?.name || "Tag"}"`, 3500);
    refreshTags();
  };

  const handleMultiTagSelected = async (selectedTagsList: TagType[]) => {
    const ids = Array.from(selectedIds);
    try {
      for (const t of selectedTagsList) {
        await tagFiles(ids, t.id);
      }
    } catch (err) {
      flash(`Tagging failed: ${errorMessage(err)}`, 8000);
      return;
    }
    const added = selectedTagsList.map((t) => t.id);
    setFiles((prev) =>
      prev.map((f) =>
        selectedIds.has(f.id) ? { ...f, tagIds: Array.from(new Set([...(f.tagIds || []), ...added])) } : f
      )
    );
    const tagNames = selectedTagsList.map((t) => t.name).join(", ");
    flash(`Applied ${selectedTagsList.length} tags (${tagNames}) to ${ids.length} files`, 3500);
    refreshTags();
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

  const handleCreateArchive = async () => {
    const ids = Array.from(selectedIds);
    try {
      const outPath = await createArchive(ids, archiveName);
      flash(`Archive created: ${outPath}`, 6000);
      setArchiveModalOpen(false);
    } catch (err) {
      flash(`Archive failed: ${errorMessage(err)}`, 8000);
    }
  };

  const handleApplyOrganize = async () => {
    const ids = Array.from(selectedIds);
    try {
      const plan = await planOrganize(ids, organizeMode, organizeDest);
      const report = await applyOrganize(plan);
      flash(`${describeReport("Organized", report)}. Undo from Settings › History.`, 6000);
      setOrganizeModalOpen(false);
      setSelectedIds(new Set());
      loadFiles(true);
    } catch (err) {
      flash(`Organize failed: ${errorMessage(err)}`, 8000);
    }
  };

  // Active volume & directory metrics for breadcrumb navigation
  const activeDrive = drives.find((d) => d.id === selectedVolumeId);

  const subfolders = useMemo(() => {
    const set = new Set<string>();
    const prefix = currentPath ? `${currentPath.replace(/\/+$/, "")}/` : "";
    for (const f of files) {
      if (f.parentPath) {
        if (f.parentPath.startsWith(prefix) && f.parentPath !== currentPath) {
          const remainder = f.parentPath.slice(prefix.length);
          const firstFolder = remainder.split("/")[0];
          if (firstFolder) set.add(firstFolder);
        }
      }
    }
    return Array.from(set).sort();
  }, [files, currentPath]);

  const totalDirectoryBytes = useMemo(() => {
    return files.reduce((acc, f) => acc + (f.size || 0), 0);
  }, [files]);

  // Breadcrumbs calculation
  const pathParts = currentPath.split("/").filter(Boolean);

  return (
    <div id="page-browse" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200">
      {/* Top Toolbar */}
      <div className="min-h-12 h-auto py-2 px-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-neutral-900/50 shrink-0 relative z-20">
        <div className="flex items-center gap-2 min-w-[200px] sm:min-w-[240px] flex-1 overflow-hidden">
          {/* Volume Selector */}
          <div
            id="volume-selector-container"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-neutral-900 hover:bg-neutral-850 border border-neutral-700/80 hover:border-neutral-600 text-xs min-w-0 shrink max-w-[160px] sm:max-w-[200px] xl:max-w-[240px] transition-colors focus-within:border-emerald-500/70 focus-within:ring-1 focus-within:ring-emerald-500/30"
          >
            <HardDrive className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
            <select
              id="volume-selector-select"
              value={selectedVolumeId}
              onChange={(e) => {
                setSelectedVolumeId(Number(e.target.value));
                setCurrentPath("");
              }}
              className="bg-transparent text-neutral-200 font-medium focus:outline-hidden cursor-pointer pr-1 truncate w-full min-w-0"
            >
              {drives.length === 0 ? (
                <option value="" className="bg-neutral-900 text-neutral-400">
                  No drives mounted
                </option>
              ) : (
                drives.map((d) => (
                  <option key={d.id} value={d.id} className="bg-neutral-900 text-neutral-200">
                    {d.label || d.uuid} {d.mountPath ? `(${d.mountPath})` : ""}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="h-4 w-px bg-neutral-800 mx-0.5 shrink-0" />

          {/* Active Path Label */}
          <div className="flex items-center gap-1.5 text-xs font-mono text-neutral-400 truncate min-w-[60px] flex-1 overflow-hidden">
            <Folder className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
            <span className="text-neutral-300 font-medium truncate">
              /{currentPath || "root"}
            </span>
          </div>
        </div>

        {/* View toggles & actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap min-w-0 max-w-full shrink-0">
          {/* Quick filter within current folder */}
          <div className="relative flex items-center shrink-0">
            <SearchIcon className="w-3.5 h-3.5 absolute left-2 text-neutral-500 pointer-events-none" />
            <input
              type="text"
              value={quickFilter}
              onChange={(e) => setQuickFilter(e.target.value)}
              placeholder="Filter current view..."
              className="pl-7 pr-7 py-1 text-xs bg-neutral-900 border border-neutral-700/80 rounded w-24 sm:w-32 lg:w-36 focus:w-36 sm:focus:w-44 focus:outline-hidden focus:border-emerald-500 transition-all text-neutral-200 placeholder:text-neutral-500"
            />
            {quickFilter && (
              <button
                type="button"
                onClick={() => setQuickFilter("")}
                className="absolute right-2 text-neutral-500 hover:text-neutral-300 cursor-pointer"
                title="Clear filter"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Folder Tag Filter Dropdown */}
          <div className="relative shrink-0">
            <button
              type="button"
              id="btn-browse-tag-filter"
              onClick={() => setBrowseTagFilterOpen((prev) => !prev)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer border shrink-0 ${
                filterTagIds.length > 0
                  ? "bg-emerald-950/80 border-emerald-700 text-emerald-300"
                  : "bg-neutral-800 hover:bg-neutral-750 border-neutral-700 text-neutral-300 hover:text-neutral-100"
              }`}
              title="Filter folder contents by tags (multi-tag support)"
            >
              <TagIcon className="w-3 h-3 text-emerald-400 shrink-0" />
              <span>{filterTagIds.length > 0 ? `Tags (${filterTagIds.length})` : "Tags"}</span>
            </button>

            {browseTagFilterOpen && (
              <div className="absolute right-0 top-full mt-2 z-50">
                <TagPicker
                  tags={tags}
                  multiSelect={true}
                  allowEmptyApply={true}
                  selectedTagIds={filterTagIds}
                  onApplyMultiTags={(selectedTags) => {
                    setFilterTagIds(selectedTags.map((t) => t.id));
                    setBrowseTagFilterOpen(false);
                  }}
                  onCreateTag={handleCreateTagDirectly}
                  onOpenManager={() => {
                    setBrowseTagFilterOpen(false);
                    setTagManagerOpen(true);
                  }}
                  onClose={() => setBrowseTagFilterOpen(false)}
                  title="Filter by Tags"
                />
              </div>
            )}
          </div>

          <button
            type="button"
            id="btn-scan-full"
            onClick={handleRescan}
            title="Scan root volume"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-300 transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3 shrink-0" />
            <span className="hidden sm:inline">Scan Drive</span>
            <span className="sm:hidden">Scan</span>
          </button>

          <button
            type="button"
            id="btn-selective-scan"
            onClick={() => handleOpenSelectiveScan()}
            title="Selective scan a specific folder on this drive"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer shrink-0"
          >
            <FolderSearch className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">{currentPath ? `Scan "${currentPath.split("/").pop()}"` : "Selective Scan"}</span>
            <span className="md:hidden">{currentPath ? "Scan" : "Selective"}</span>
          </button>

          <div className="flex items-center bg-neutral-800 rounded border border-neutral-700 p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`p-1 rounded ${viewMode === "table" ? "bg-neutral-700 text-emerald-400" : "text-neutral-400 hover:text-neutral-200"}`}
              title="Table view"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`p-1 rounded ${viewMode === "grid" ? "bg-neutral-700 text-emerald-400" : "text-neutral-400 hover:text-neutral-200"}`}
              title="Grid view"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Scan status feedback banner */}
      {scanMessage && (
        <div className="h-8 px-4 bg-emerald-950/80 border-b border-emerald-800 flex items-center justify-between text-xs text-emerald-300 shrink-0 animate-in fade-in duration-150">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            <span>{scanMessage}</span>
          </div>
        </div>
      )}

      {/* Active Tag Filter Bar */}
      {filterTagIds.length > 0 && (
        <div className="h-8 px-4 bg-emerald-950/50 border-b border-emerald-800/80 flex items-center justify-between text-xs text-emerald-200 shrink-0 animate-in fade-in duration-150">
          <div className="flex items-center gap-2 overflow-x-auto">
            <span className="text-[11px] text-neutral-400">Filtering by tags:</span>
            {filterTagIds.map((tid) => {
              const tagObj = tags.find((t) => t.id === tid);
              if (!tagObj) return null;
              return (
                <div
                  key={tid}
                  className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-neutral-900 border border-emerald-700 text-[11px] text-emerald-300 shrink-0"
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: tagObj.color || "#10b981" }}
                  />
                  <span>{tagObj.name}</span>
                  <button
                    type="button"
                    onClick={() => setFilterTagIds((prev) => prev.filter((id) => id !== tid))}
                    className="hover:text-emerald-100 p-0.5 cursor-pointer"
                    title={`Remove ${tagObj.name} filter`}
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              );
            })}

            {filterTagIds.length > 1 && (
              <button
                type="button"
                id="btn-toggle-browse-tag-mode"
                onClick={() => setFilterTagMode((prev) => (prev === "all" ? "any" : "all"))}
                className="px-2 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider font-semibold border bg-neutral-900 border-neutral-700 text-amber-300 hover:text-amber-200 cursor-pointer"
                title={`Currently matching ${filterTagMode === "all" ? "ALL tags (AND)" : "ANY tag (OR)"}`}
              >
                {filterTagMode === "all" ? "Match: ALL (AND)" : "Match: ANY (OR)"}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setFilterTagIds([])}
            className="text-[11px] text-neutral-400 hover:text-neutral-200 ml-2 cursor-pointer shrink-0"
          >
            Clear tags
          </button>
        </div>
      )}

      {/* Batch Actions Bar (when items are selected) */}
      {selectedIds.size > 0 && (
        <div className="h-10 px-4 bg-emerald-950/40 border-b border-emerald-900/60 flex items-center justify-between text-xs text-emerald-200 shrink-0 animate-in fade-in duration-100">
          <div className="flex items-center gap-2">
            <span className="font-semibold tabular-nums">{selectedIds.size}</span> items selected
            <button
              type="button"
              onClick={() => handleSelectAll(false)}
              className="text-neutral-400 hover:text-neutral-200 ml-1 text-[11px] underline cursor-pointer"
            >
              Clear
            </button>
          </div>
          <div className="flex items-center gap-2">
            {/* Batch Rename Button */}
            <button
              type="button"
              id="btn-batch-rename-selected"
              onClick={() => setBatchRenameOpen(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-850 border border-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer transition-colors"
              title="Batch rename selected files with numbering patterns, prefixes, suffixes, or replacements"
            >
              <ListOrdered className="w-3.5 h-3.5 text-emerald-400" />
              <span>Batch Rename</span>
            </button>

            {/* Categorized Tag selector popover */}
            <div className="relative">
              <button
                type="button"
                id="btn-open-tag-picker"
                onClick={() => setTagPickerOpen((prev) => !prev)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-850 border border-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer transition-colors"
              >
                <TagIcon className="w-3.5 h-3.5 text-emerald-400" />
                <span>Tag Files ({tags.length})</span>
              </button>

              {tagPickerOpen && (
                <div className="absolute left-0 top-full mt-2 z-50">
                  <TagPicker
                    tags={tags}
                    multiSelect={true}
                    onSelectTag={(t) => {
                      handleTagSelected(t.id);
                      setTagPickerOpen(false);
                    }}
                    onApplyMultiTags={(selectedTags) => {
                      handleMultiTagSelected(selectedTags);
                      setTagPickerOpen(false);
                    }}
                    onCreateTag={handleCreateTagDirectly}
                    onOpenManager={() => {
                      setTagPickerOpen(false);
                      setTagManagerOpen(true);
                    }}
                    onClose={() => setTagPickerOpen(false)}
                    title={`Tag ${selectedIds.size} Selected Files`}
                  />
                </div>
              )}
            </div>

            {/* Move Files Button */}
            <button
              type="button"
              id="btn-move-selected"
              onClick={() => setMoveModalOpen(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-850 border border-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer transition-colors"
            >
              <FolderInput className="w-3.5 h-3.5 text-emerald-400" />
              <span>Move</span>
            </button>

            <button
              type="button"
              onClick={() => setOrganizeModalOpen(true)}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 transition-colors"
            >
              <FolderPlus className="w-3 h-3" />
              <span>Organize</span>
            </button>

            <button
              type="button"
              onClick={() => setArchiveModalOpen(true)}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 transition-colors"
            >
              <Archive className="w-3 h-3" />
              <span>Archive</span>
            </button>

            <button
              type="button"
              id="btn-trash-selected"
              onClick={() => setConfirmTrashOpen(true)}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-red-950/80 hover:bg-red-900 border border-red-800 text-red-300 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Trash</span>
            </button>
          </div>
        </div>
      )}

      {/* Breadcrumb Navigation Bar in Main Content Area */}
      <BreadcrumbBar
        currentPath={currentPath}
        volumeLabel={activeDrive?.label || activeDrive?.uuid || "Storage Volume"}
        volumeMountPath={activeDrive?.mountPath || "/"}
        onNavigate={(newPath) => setCurrentPath(newPath)}
        filesCount={files.length}
        totalBytes={totalDirectoryBytes}
        subfolders={subfolders}
        selectedCount={selectedIds.size}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex min-h-0 p-3 overflow-hidden">
        {loading ? (
          <div className="flex-1 flex items-center justify-center text-xs text-neutral-500">
            Reading file catalog...
          </div>
        ) : files.length === 0 ? (
          <Empty
            title="Folder is empty"
            description="No cataloged files match this location. Run a scan to discover files on your drive."
            action={{
              label: "Start Scan",
              onClick: handleRescan,
            }}
          />
        ) : (() => {
          if (displayedFiles.length === 0) {
            return (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 text-neutral-400">
                <SearchIcon className="w-8 h-8 text-neutral-600" />
                <p className="text-xs">
                  {quickFilter || filterTagIds.length > 0
                    ? "No files matching your active search/tag filters"
                    : "No files in this folder"}
                </p>
                {(quickFilter || filterTagIds.length > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickFilter("");
                      setFilterTagIds([]);
                    }}
                    className="px-2.5 py-1 text-xs text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            );
          }

          return viewMode === "table" ? (
            <FileTable
              files={displayedFiles}
              tags={tags}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              onSelectAll={handleSelectAll}
              onRowClick={(file) => setDetailFile(file)}
              onContextMenu={handleContextMenu}
              sortKey={sortKey}
              sortOrder={sortOrder}
              onSort={handleSort}
              hasMore={cursor !== null && !quickFilter.trim() && filterTagIds.length === 0}
              onLoadMore={() => loadFiles(false)}
              isLoadingMore={isLoadingMore}
              onTrashSingle={(id) => {
                setSelectedIds(new Set([id]));
                setConfirmTrashOpen(true);
              }}
              onOpenFolder={(path) => setCurrentPath(path)}
            />
          ) : (
            <FileGrid
              files={displayedFiles}
              tags={tags}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              onRowClick={(file) => setDetailFile(file)}
              onContextMenu={handleContextMenu}
              hasMore={cursor !== null && !quickFilter.trim() && filterTagIds.length === 0}
              onLoadMore={() => loadFiles(false)}
              isLoadingMore={isLoadingMore}
              onOpenFolder={(path) => setCurrentPath(path)}
            />
          );
        })()}
      </div>

      {/* Confirm Bulk Deletion Modal */}
      <Confirm
        open={confirmTrashOpen}
        title={selectedIds.size > 1 ? `Confirm Bulk Deletion (${selectedIds.size} files)` : "Confirm Deletion"}
        description={`Are you sure you want to move ${selectedIds.size} selected file${
          selectedIds.size > 1 ? "s" : ""
        } to safe trash? This will remove the files from their current location. You can undo this action anytime from Settings.`}
        confirmLabel={selectedIds.size > 1 ? `Delete ${selectedIds.size} Files` : "Delete File"}
        cancelLabel="Cancel"
        isDestructive
        iconType="destructive"
        itemsCount={selectedIds.size}
        itemsPreview={files
          .filter((f) => selectedIds.has(f.id))
          .map((f) => ({ name: f.name, size: f.size }))}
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
          .map((f) => ({ name: f.name, size: f.size }))}
        onConfirm={handleExecuteMove}
        onCancel={() => {
          setConfirmMoveOpen(false);
          setPendingMoveDest("");
        }}
      />

      {/* Archive Modal */}
      {archiveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs select-none">
          <div className="w-full max-w-sm bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-semibold text-neutral-100">Create Compressed Archive</h3>
            <p className="text-xs text-neutral-400">
              Package {selectedIds.size} files into a portable tar archive.
            </p>
            <input
              type="text"
              value={archiveName}
              onChange={(e) => setArchiveName(e.target.value)}
              className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 focus:outline-hidden"
              placeholder="archive.tar.gz"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setArchiveModalOpen(false)}
                className="px-3 py-1.5 rounded text-xs bg-neutral-800 text-neutral-300 hover:bg-neutral-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateArchive}
                className="px-3 py-1.5 rounded text-xs bg-emerald-600 text-white hover:bg-emerald-500 font-medium"
              >
                Create
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Organize Modal */}
      {organizeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs select-none">
          <div className="w-full max-w-sm bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-semibold text-neutral-100">Plan Organization</h3>
            <div className="space-y-2">
              <label className="text-xs text-neutral-400 block">Sort into folders by:</label>
              <select
                value={organizeMode}
                onChange={(e) => setOrganizeMode(e.target.value)}
                className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200"
              >
                <option value="kind">Kind (Documents, Images, etc.)</option>
                <option value="date">Modified Year-Month</option>
                <option value="ext">Extension</option>
              </select>
            </div>
            <div className="space-y-2">
              <label className="text-xs text-neutral-400 block">Target destination:</label>
              <input
                type="text"
                value={organizeDest}
                onChange={(e) => setOrganizeDest(e.target.value)}
                className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOrganizeModalOpen(false)}
                className="px-3 py-1.5 rounded text-xs bg-neutral-800 text-neutral-300 hover:bg-neutral-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApplyOrganize}
                className="px-3 py-1.5 rounded text-xs bg-emerald-600 text-white hover:bg-emerald-500 font-medium"
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Selective Folder Scan Modal */}
      {selectiveScanModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs select-none">
          <div className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4 shadow-xl">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-neutral-800 border border-neutral-700 flex items-center justify-center text-emerald-400">
                <FolderSearch className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-neutral-100">Selective Folder Scan</h3>
                <p className="text-[11px] text-neutral-400">
                  Targeted incremental indexing for a specific directory
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-neutral-400 block mb-1">Target Volume / Root:</label>
                <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 text-xs text-neutral-200">
                  <HardDrive className="w-3.5 h-3.5 text-neutral-400" />
                  <span>
                    {drives.find((d) => d.id === selectedVolumeId)?.label ||
                      `Volume ${selectedVolumeId}`}
                  </span>
                </div>
              </div>

              <div>
                <label className="text-xs text-neutral-400 block mb-1">Folder Subpath to Scan:</label>
                <input
                  type="text"
                  id="input-selective-subpath"
                  value={selectiveSubpath}
                  onChange={(e) => setSelectiveSubpath(e.target.value)}
                  placeholder="e.g. Photos/2026 or leave empty for root"
                  className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 font-mono focus:outline-hidden focus:border-emerald-500"
                />
              </div>

              {/* Quick path selectors */}
              <div className="space-y-1.5">
                <div className="text-[10px] text-neutral-500 uppercase tracking-wider font-mono">
                  Quick Picks:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectiveSubpath("")}
                    className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-[11px] text-neutral-300 font-mono"
                  >
                    / (Root)
                  </button>
                  {currentPath && (
                    <button
                      type="button"
                      onClick={() => setSelectiveSubpath(currentPath)}
                      className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-[11px] text-emerald-400 font-mono"
                    >
                      {currentPath} (Current)
                    </button>
                  )}
                  {files
                    .filter((f) => f.kind === null || !f.ext)
                    .slice(0, 4)
                    .map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() =>
                          setSelectiveSubpath(currentPath ? `${currentPath}/${f.name}` : f.name)
                        }
                        className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-[11px] text-neutral-400 font-mono"
                      >
                        {f.name}
                      </button>
                    ))}
                </div>
              </div>

              <div className="p-2.5 rounded-lg bg-neutral-950/80 border border-neutral-800 text-[11px] text-neutral-400 flex items-center gap-2">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Arkiv's home directory and active storage location are automatically exempted from this scan.</span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-neutral-800">
              <button
                type="button"
                onClick={() => setSelectiveScanModalOpen(false)}
                className="px-3 py-1.5 rounded text-xs bg-neutral-800 text-neutral-300 hover:bg-neutral-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                id="btn-confirm-selective-scan"
                onClick={handleStartSelectiveScan}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded text-xs bg-emerald-600 text-white hover:bg-emerald-500 font-medium cursor-pointer"
              >
                <FolderSearch className="w-3.5 h-3.5" />
                <span>Start Selective Scan</span>
              </button>
            </div>
          </div>
        </div>
      )}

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
        onNavigateToFolder={(folder) => setCurrentPath(folder)}
      />

      {/* Move Files Modal */}
      <MoveModal
        open={moveModalOpen}
        onClose={() => setMoveModalOpen(false)}
        selectedFiles={files.filter((f) => selectedIds.has(f.id))}
        currentPath={currentPath}
        availableFolders={Array.from(
          new Set([
            ...roots.map((r) => r.alias || r.relPath),
            ...files.map((f) => f.parentPath).filter(Boolean),
          ])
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
        onRename={(file) => {
          if (selectedIds.size > 1) {
            setBatchRenameOpen(true);
          } else {
            setRenameModal({ open: true, file });
          }
        }}
        onMove={() => setMoveModalOpen(true)}
        onDelete={() => setConfirmTrashOpen(true)}
        onTag={() => setTagPickerOpen(true)}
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

      {/* Batch Rename Modal */}
      <BatchRenameModal
        open={batchRenameOpen}
        files={files.filter((f) => selectedIds.has(f.id))}
        onClose={() => setBatchRenameOpen(false)}
        onConfirmBatchRename={handleBatchRename}
      />
    </div>
  );
};
