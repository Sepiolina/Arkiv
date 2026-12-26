import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { lookAtChosen, useSpaceToLook } from "../quickLook";
import { Overlay } from "../components/Overlay";
import { usePageActive, usePageShown } from "../components/KeepAlive";
import {
  Archive,
  CheckCircle2,
  ChevronDown,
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
  MoreHorizontal,
  PanelRight,
  RefreshCw,
  Search as SearchIcon,
  ShieldCheck,
  Tag as TagIcon,
  Tags,
  Trash2,
  Flame,
  X,
} from "lucide-react";
import {
  addRoot,
  batchRenameFiles,
  browse,
  createArchive,
  createTag,
  deleteTag,
  listDrives,
  listRoots,
  listTags,
  mountDrive,
  moveFiles,
  pickLocalDirectory,
  openFile,
  renameFile,
  revealFile,
  scanRootWithProgress,
  selectiveScan,
  startScan,
  tagFiles,
  trashFiles,
  shredFiles,
  untagFiles,
  updateTag,
  errorMessage,
  isTauri,
} from "../api";
import { FolderStrip } from "../components/FolderStrip";
import { ShredDialog, describeShred } from "../components/ShredDialog";
import { Confirm } from "../components/Confirm";
import { ContextMenu } from "../components/ContextMenu";
import { Empty } from "../components/Empty";
import { ErrorState } from "../components/ErrorState";
import { GridSkeleton, TableSkeleton } from "../components/Skeleton";
import { InspectorPanel } from "../components/InspectorPanel";
import { FileGrid } from "../components/FileGrid";
import { FileTable } from "../components/FileTable";
import { BatchRenameModal } from "../components/BatchRenameModal";
import { BreadcrumbBar } from "../components/BreadcrumbBar";
import { MoveModal } from "../components/MoveModal";
import { RenameModal } from "../components/RenameModal";
import { TagManagerModal } from "../components/TagManagerModal";
import { TagPicker } from "../components/TagPicker";
import { OrganizeModal } from "../components/OrganizeModal";
import { SelectionTagsPopover } from "../components/SelectionTagsPopover";
import { useCatalogChanged, useToast, describeReport } from "../toast";
import { DriveInfo, FileRow, FolderEntry, Report, Root, SortKey, Tag as TagType } from "../types";

interface BrowseProps {
  /** Open a specific folder (e.g. from the Tags page). `nonce` re-triggers the same target. */
  jumpTo?: { volumeId: number; path: string; nonce: number } | null;
  /** Show files with these tags across the whole catalog (Tags page). */
  onShowTagsEverywhere?: (tagIds: number[]) => void;
}

export const Browse: React.FC<BrowseProps> = ({ jumpTo, onShowTagsEverywhere }) => {
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [roots, setRoots] = useState<Root[]>([]);
  const [selectedVolumeId, setSelectedVolumeId] = useState<number>(1);
  const [currentPath, setCurrentPath] = useState<string>("");

  const [files, setFiles] = useState<FileRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const toast = useToast();
  // Details panel: open by default on wide windows, remembered after that.
  const [panelOpen, setPanelOpen] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("arkiv_details_panel");
      if (v !== null) return v === "true";
    } catch {}
    return typeof window !== "undefined" && window.innerWidth >= 1280;
  });
  const togglePanel = () =>
    setPanelOpen((o) => {
      try {
        localStorage.setItem("arkiv_details_panel", String(!o));
      } catch {}
      return !o;
    });
  const [scanMenuOpen, setScanMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [quickFilter, setQuickFilter] = useState<string>("");
  const deferredQuickFilter = useDeferredValue(quickFilter);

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
  const [shredOpen, setShredOpen] = useState(false);
  const [confirmMoveOpen, setConfirmMoveOpen] = useState(false);
  const [pendingMoveDest, setPendingMoveDest] = useState<string>("");
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [archiveName, setArchiveName] = useState("archive.arkiv");
  const [organizeModalOpen, setOrganizeModalOpen] = useState(false);
  const [removeTagsOpen, setRemoveTagsOpen] = useState(false);
  const [selectiveScanModalOpen, setSelectiveScanModalOpen] = useState(false);
  const [selectiveSubpath, setSelectiveSubpath] = useState("");
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  /** Long-running scan status stays in the strip under the toolbar. */
  const showScanStatus = (msg: string, ms = 4000) => {
    setScanMessage(msg);
    setTimeout(() => setScanMessage((cur) => (cur === msg ? null : cur)), ms);
  };
  /** Everything else is a toast; failures (shown longer) use the error style. */
  const flash = (msg: string, ms = 4000) => (ms >= 8000 ? toast.error(msg) : toast.success(msg));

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

  // Drives, folders and tags: at first, and when the user comes back here.
  const volumeRef = useRef(selectedVolumeId);
  volumeRef.current = selectedVolumeId;
  const loadPlaces = async (first: boolean) => {
    try {
      const [allDrives, allRoots, allTags] = await Promise.all([listDrives(), listRoots(), listTags()]);
      setDrives(allDrives);
      setRoots(allRoots);
      setTags(allTags);
      if (first && jumpTo) return;
      // Coming back: stay where the user was, unless that is gone or there was nothing yet.
      const gone = !allDrives.some((d) => d.id === volumeRef.current);
      if (!first && !gone && (roots.length > 0 || allRoots.length === 0)) return;
      // Prefer a volume that actually contains indexed folders.
      const withRoots = allDrives.find((d) => allRoots.some((r) => r.volumeId === d.id));
      const initial = withRoots || allDrives[0];
      if (!initial || initial.id === volumeRef.current) return;
      setSelectedVolumeId(initial.id);
      if (!first) setCurrentPath("");
    } catch (err) {
      flash(`Failed to load volumes: ${errorMessage(err)}`, 8000);
    }
  };
  useEffect(() => {
    void loadPlaces(true);
  }, []);
  usePageShown(() => void loadPlaces(false));

  // Jump requests from other pages (e.g. "open folder" on the Tags page).
  useEffect(() => {
    if (!jumpTo) return;
    setSelectedVolumeId(jumpTo.volumeId);
    setCurrentPath(jumpTo.path.replace(/^\/+|\/+$/g, ""));
  }, [jumpTo?.nonce]);

  // Folder-level listing from the desktop backend (null = derive from files).
  const [folders, setFolders] = useState<FolderEntry[] | null>(null);
  const [dirStats, setDirStats] = useState<{ total: number; bytes: number } | null>(null);
  // Ignore responses from requests that were superseded (fast navigation).
  const requestSeq = useRef(0);

  // Fetch directory files
  const loadFiles = async (reset = true, returning = false) => {
    if (!reset && (isLoadingMore || cursor === null)) return;
    const seq = reset ? ++requestSeq.current : requestSeq.current;
    if (reset) {
      setLoading(true);
      setLoadError(null);
      setLoadMoreError(null);
    } else {
      setIsLoadingMore(true);
      setLoadMoreError(null);
    }

    try {
      const currentCursor = reset ? null : cursor;
      const res = await browse(selectedVolumeId, currentPath, sortKey, currentCursor, sortOrder);
      if (seq !== requestSeq.current) return; // stale
      if (reset) {
        setFiles(res.rows);
        // Files that went away while the user was elsewhere must not stay picked.
        if (returning) {
          const listed = new Set(res.rows.map((f) => f.id));
          setSelectedIds((prev) => new Set([...prev].filter((id) => listed.has(id))));
        }
        setFolders(res.folders ?? null);
        setDirStats(
          typeof res.total === "number" ? { total: res.total, bytes: res.totalBytes ?? 0 } : null
        );
      } else {
        setFiles((prev) => [...prev, ...res.rows]);
      }
      setCursor(res.cursor);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      console.error("Failed to browse files:", err);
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
    loadFiles(true);
  }, [selectedVolumeId, currentPath, sortKey, sortOrder]);

  // An undo (from a toast) changed the catalog: refresh what's on screen.
  useCatalogChanged((returning) => {
    loadFiles(true, returning);
    listTags().then(setTags).catch(() => {});
  });

  const selectedFiles = useMemo(
    () => files.filter((f) => selectedIds.has(f.id)),
    [files, selectedIds]
  );

  // Current filtered file list (respects deferred quick filter and multi-tag filtering)
  const displayedFiles = useMemo(() => {
    let result = files;
    if (deferredQuickFilter.trim()) {
      const q = deferredQuickFilter.trim().toLowerCase();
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
    // The desktop backend already sorts (and pages) in the requested order.
    if (isTauri()) return result;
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
  }, [files, deferredQuickFilter, filterTagIds, filterTagMode, sortKey, sortOrder]);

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

  /** Plain click: select just this file (the details panel follows). */
  const selectOnly = (file: FileRow) => {
    setSelectedIds(new Set([file.id]));
    setLastSelectedId(file.id);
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
  const pageActive = usePageActive();
  useSpaceToLook(() => lookAtChosen(displayedFiles, selectedIds));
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

      if (e.key === "i" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        togglePanel();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        handleSelectAll(true);
      } else if (
        e.key === "F2" &&
        selectedIds.size > 0 &&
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
        !tagPickerOpen &&
        !confirmTrashOpen &&
        !shredOpen &&
        !confirmMoveOpen &&
        !moveModalOpen &&
        !renameModal.open &&
        !batchRenameOpen &&
        !archiveModalOpen &&
        !organizeModalOpen &&
        !selectiveScanModalOpen
      ) {
        e.preventDefault();
        // Shift+Delete: safe delete (shred) instead of the trash.
        if (e.shiftKey && e.key === "Delete") setShredOpen(true);
        else setConfirmTrashOpen(true);
      } else if (
        e.key === "Escape" &&
        selectedIds.size > 0 &&
        !moreMenuOpen &&
        !scanMenuOpen &&
        !removeTagsOpen &&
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
    pageActive,
    displayedFiles,
    selectedIds.size,
    contextMenu.open,
    tagPickerOpen,
    confirmTrashOpen,
    shredOpen,
    confirmMoveOpen,
    moveModalOpen,
    renameModal.open,
    batchRenameOpen,
    archiveModalOpen,
    organizeModalOpen,
    selectiveScanModalOpen,
    moreMenuOpen,
    scanMenuOpen,
    removeTagsOpen,
    panelOpen,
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
    toast.success(`Renamed to "${newName}"`);
  };

  const handleBatchRename = async (operations: Array<{ fileId: number; newName: string }>) => {
    const res = await batchRenameFiles(operations);
    const updatedMap = new Map<number, FileRow>();
    for (const updated of res.updatedFiles) {
      updatedMap.set(updated.id, updated);
    }

    setFiles((prev) => prev.map((f) => updatedMap.get(f.id) || f));

    toast.success(`Renamed ${res.report.ok} ${res.report.ok === 1 ? "file" : "files"}`, { undoBatch: res.report.batch });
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
      toast.success(`${describeReport("Moved", report)} to ${destination || "the drive's top folder"}`, {
        undoBatch: report.ok ? report.batch : undefined,
      });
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
    } catch (err) {
      console.error("Failed to remove tag from file:", err);
    }
  };

  const handleRescan = async () => {
    const volumeRoots = roots.filter((r) => r.volumeId === selectedVolumeId);
    if (volumeRoots.length === 0) {
      flash("Nothing to scan on this drive yet. Use “Add a folder” first.", 6000);
      return;
    }
    setScanMessage(`Scanning…`);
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
      setScanMessage(null);
      toast.success(`Scan finished: ${total.toLocaleString()} files indexed`);
    } catch (e) {
      console.error("Scan error:", e);
      flash(`Scan error: ${errorMessage(e)}`, 8000);
    }
  };

  /** First-run flow: pick a folder, add it to the catalog, scan it, show it. */
  const [addingFolder, setAddingFolder] = useState(false);
  const handleAddFolder = async () => {
    setAddingFolder(true);
    try {
      const dir = await pickLocalDirectory((p) => setScanMessage(`Reading ${p.current}…`));
      setScanMessage(null);
      if (!dir) {
        if (!isTauri()) {
          flash("This browser can't open folders. Use Chrome or Edge, or the desktop app.", 7000);
        }
        return;
      }
      // Browser preview: files are indexed under volume 1; make sure it exists.
      if (!isTauri() && (await listDrives()).length === 0) {
        await mountDrive("/", "This browser");
      }
      const root = await addRoot(dir.path);
      const [d, r] = await Promise.all([listDrives(), listRoots()]);
      setDrives(d);
      setRoots(r);
      setSelectedVolumeId(root.volumeId);
      setCurrentPath("");
      let count = dir.fileCount;
      if (isTauri()) {
        setScanMessage(`Scanning ${dir.name}…`);
        const res = await scanRootWithProgress(root.id, (p) => {
          if (p.done) setScanMessage(`Scanning ${dir.name}: ${p.done.toLocaleString()} files`);
        });
        count = res.scannedFiles;
      }
      setScanMessage(null);
      await loadFiles(true);
      toast.success(`Added “${dir.name}”: ${count.toLocaleString()} files`);
    } catch (e) {
      setScanMessage(null);
      flash(`Couldn't add the folder: ${errorMessage(e)}`, 8000);
    } finally {
      setAddingFolder(false);
    }
  };

  const handleOpenSelectiveScan = (pathOverride?: string) => {
    setSelectiveSubpath(pathOverride !== undefined ? pathOverride : currentPath);
    setSelectiveScanModalOpen(true);
  };

  const handleStartSelectiveScan = async () => {
    const root = roots.find((r) => r.volumeId === selectedVolumeId);
    if (!root) {
      flash("Add a folder on this drive first (Settings › Drives & folders).", 6000);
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
      toast.success(describeReport("Moved", report).replace(/^(Moved \d+ files?)/, "$1 to trash"), {
        undoBatch: report.ok ? report.batch : undefined,
      });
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

  /** Add one tag to some files (details panel). */
  const handleAddTagTo = async (tag: TagType, ids: number[]) => {
    try {
      await tagFiles(ids, tag.id);
    } catch (err) {
      toast.error(`Tagging failed: ${errorMessage(err)}`);
      return;
    }
    const idSet = new Set(ids);
    setFiles((prev) =>
      prev.map((f) => (idSet.has(f.id) ? { ...f, tagIds: Array.from(new Set([...(f.tagIds || []), tag.id])) } : f))
    );
    refreshTags();
  };

  const handleRemoveTagFromSelection = async (tag: TagType, ids: number[]) => {
    try {
      await untagFiles(ids, tag.id);
    } catch (err) {
      flash(`Couldn't remove tag: ${errorMessage(err)}`, 8000);
      return;
    }
    const idSet = new Set(ids);
    setFiles((prev) =>
      prev.map((f) => (idSet.has(f.id) ? { ...f, tagIds: (f.tagIds || []).filter((t) => t !== tag.id) } : f))
    );
    if (ids.length > 1) toast.success(`Removed "${tag.name}" from ${ids.length} files`);
    refreshTags();
  };

  /** Files dragged onto a folder tile: confirm, then move them there. */
  const handleDropOnFolder = (ids: number[], folderPath: string) => {
    if (folderPath === currentPath && ids.every((id) => files.find((f) => f.id === id)?.parentPath === currentPath)) {
      return; // already there
    }
    setSelectedIds(new Set(ids));
    setPendingMoveDest(folderPath);
    setConfirmMoveOpen(true);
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

  // Active volume & directory metrics for breadcrumb navigation
  const activeDrive = drives.find((d) => d.id === selectedVolumeId);

  const subfolders = useMemo(() => {
    if (folders) return folders.map((f) => f.name);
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
  }, [files, currentPath, folders]);

  const totalDirectoryBytes = useMemo(() => {
    if (dirStats) return dirStats.bytes + (folders ? folders.reduce((n, f) => n + f.totalBytes, 0) : 0);
    return files.reduce((acc, f) => acc + (f.size || 0), 0);
  }, [files, dirStats, folders]);

  // Breadcrumbs calculation
  const pathParts = currentPath.split("/").filter(Boolean);

  return (
    <div id="page-browse" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200">
      {/* Toolbar: where you are on the left, view controls on the right */}
      <div className="h-12 px-3 border-b border-neutral-800 flex items-center gap-2 bg-neutral-900/50 shrink-0 relative z-20">
        <div
          id="volume-selector-container"
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-neutral-900 border border-neutral-700/80 hover:border-neutral-600 text-xs min-w-0 max-w-[260px] transition-colors focus-within:border-emerald-500/70"
        >
          <HardDrive className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
          <select
            id="volume-selector-select"
            aria-label="Drive"
            value={selectedVolumeId}
            onChange={(e) => {
              setSelectedVolumeId(Number(e.target.value));
              setCurrentPath("");
            }}
            className="bg-transparent text-neutral-200 font-medium focus:outline-hidden cursor-pointer pr-1 truncate w-full min-w-0"
          >
            {drives.length === 0 ? (
              <option value="" className="bg-neutral-900 text-neutral-400">
                No drives added
              </option>
            ) : (
              drives.map((d) => (
                <option key={d.id} value={d.id} className="bg-neutral-900 text-neutral-200">
                  {(() => {
                    const name = d.label || d.uuid;
                    const mount = (d.mountPath || "").replace(/[\\/]+$/, "");
                    const shown = mount && !name.toLowerCase().includes(mount.toLowerCase()) ? `${name} (${d.mountPath})` : name;
                    return d.connected === false ? `${shown} (not connected)` : shown;
                  })()}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="flex-1" />

        {/* Filter within the current folder */}
        <div className="relative flex items-center">
          <SearchIcon className="w-3.5 h-3.5 absolute left-2 text-neutral-500 pointer-events-none" />
          <input
            type="text"
            data-page-filter
            value={quickFilter}
            onChange={(e) => setQuickFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuickFilter("");
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder="Filter this folder"
            aria-label="Filter this folder by name"
            className="pl-7 pr-12 py-1 text-xs bg-neutral-900 border border-neutral-700/80 rounded-md w-40 lg:w-52 focus:outline-hidden focus:border-emerald-500 transition-colors text-neutral-200 placeholder:text-neutral-500"
          />
          {quickFilter ? (
            <button
              type="button"
              onClick={() => setQuickFilter("")}
              className="absolute right-2 text-neutral-500 hover:text-neutral-300"
              aria-label="Clear filter"
            >
              <X className="w-3 h-3" />
            </button>
          ) : (
            <kbd className="absolute right-2 px-1 rounded border border-neutral-700 text-[11px] text-neutral-500 font-sans pointer-events-none">
              /
            </kbd>
          )}
        </div>

        {/* Tag filter */}
        <div className="relative">
          <button
            type="button"
            id="btn-browse-tag-filter"
            onClick={() => setBrowseTagFilterOpen((prev) => !prev)}
            aria-expanded={browseTagFilterOpen}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors border ${
              filterTagIds.length > 0
                ? "bg-emerald-950/80 border-emerald-700 text-emerald-300"
                : "bg-neutral-900 border-neutral-700/80 text-neutral-300 hover:text-neutral-100 hover:border-neutral-600"
            }`}
            title="Show only files with certain tags"
          >
            <TagIcon className="w-3.5 h-3.5" />
            <span>{filterTagIds.length > 0 ? `Tags · ${filterTagIds.length}` : "Tags"}</span>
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
                title="Show files tagged"
              />
            </div>
          )}
        </div>

        {/* One Scan button; the menu picks how much */}
        <div className="relative">
          <button
            type="button"
            id="btn-scan-menu"
            onClick={() => setScanMenuOpen((o) => !o)}
            aria-expanded={scanMenuOpen}
            aria-haspopup="menu"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-neutral-900 border border-neutral-700/80 hover:border-neutral-600 text-xs font-medium text-neutral-300 hover:text-neutral-100 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Scan</span>
            <ChevronDown className="w-3 h-3 text-neutral-500" />
          </button>
          {scanMenuOpen && (
            <Menu onClose={() => setScanMenuOpen(false)} align="right">
              <MenuItem
                id="btn-scan-full"
                icon={<RefreshCw className="w-3.5 h-3.5" />}
                label="Scan the whole drive"
                hint="Finds new, changed and removed files"
                onClick={() => {
                  setScanMenuOpen(false);
                  handleRescan();
                }}
              />
              <MenuItem
                id="btn-selective-scan"
                icon={<FolderSearch className="w-3.5 h-3.5" />}
                label={currentPath ? `Scan only "${currentPath.split("/").pop()}"` : "Scan one folder…"}
                hint="Faster when only one folder changed"
                onClick={() => {
                  setScanMenuOpen(false);
                  handleOpenSelectiveScan();
                }}
              />
            </Menu>
          )}
        </div>

        <div className="flex items-center bg-neutral-900 rounded-md border border-neutral-700/80 p-0.5" role="group" aria-label="View">
          <button
            type="button"
            onClick={() => setViewMode("table")}
            aria-pressed={viewMode === "table"}
            className={`p-1 rounded ${viewMode === "table" ? "bg-neutral-700 text-emerald-400" : "text-neutral-400 hover:text-neutral-200"}`}
            title="List"
          >
            <List className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode("grid")}
            aria-pressed={viewMode === "grid"}
            className={`p-1 rounded ${viewMode === "grid" ? "bg-neutral-700 text-emerald-400" : "text-neutral-400 hover:text-neutral-200"}`}
            title="Thumbnails"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
          </button>
        </div>
        <button
          type="button"
          onClick={togglePanel}
          aria-pressed={panelOpen}
          title={panelOpen ? "Hide details (i)" : "Show details (i)"}
          className={`p-1.5 rounded-md border transition-colors ${
            panelOpen
              ? "bg-neutral-800 border-neutral-600 text-emerald-400"
              : "bg-neutral-900 border-neutral-700/80 text-neutral-400 hover:text-neutral-200"
          }`}
        >
          <PanelRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Scan progress */}
      {scanMessage && (
        <div role="status" className="h-8 px-4 bg-emerald-950/60 border-b border-emerald-800/70 flex items-center gap-2 text-xs text-emerald-200 shrink-0">
          <RefreshCw className="w-3.5 h-3.5 text-emerald-400 animate-spin" />
          <span className="truncate">{scanMessage}</span>
        </div>
      )}

      {/* Active Tag Filter Bar */}
      {filterTagIds.length > 0 && (
        <div className="h-8 px-4 bg-emerald-950/50 border-b border-emerald-800/80 flex items-center justify-between text-xs text-emerald-200 shrink-0">
          <div className="flex items-center gap-2 overflow-x-auto">
            <span className="text-[12px] text-neutral-400">Filtering by tags:</span>
            {filterTagIds.map((tid) => {
              const tagObj = tags.find((t) => t.id === tid);
              if (!tagObj) return null;
              return (
                <div
                  key={tid}
                  className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-neutral-900 border border-emerald-700 text-[12px] text-emerald-300 shrink-0"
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
                className="tabular-nums px-2 py-0.5 rounded text-[12px] font-medium border bg-neutral-900 border-neutral-700 text-amber-300 hover:text-amber-200 cursor-pointer"
                title={`Currently matching ${filterTagMode === "all" ? "ALL tags (AND)" : "ANY tag (OR)"}`}
              >
                {filterTagMode === "all" ? "Has all of these" : "Has any of these"}
              </button>
            )}
          </div>

          <div className="flex items-center gap-3 ml-2 shrink-0">
            <span className="hidden xl:inline text-[12px] text-neutral-500">In this folder only</span>
            {onShowTagsEverywhere && (
              <button
                type="button"
                id="btn-tags-everywhere"
                onClick={() => onShowTagsEverywhere(filterTagIds)}
                className="text-[12px] font-medium text-emerald-300 hover:text-emerald-100 cursor-pointer"
              >
                Show in all folders
              </button>
            )}
            <button
              type="button"
              onClick={() => setFilterTagIds([])}
              className="text-[12px] text-neutral-400 hover:text-neutral-200 cursor-pointer"
            >
              Clear tags
            </button>
          </div>
        </div>
      )}

      {/* Selection bar: the three things you do most, the rest under More */}
      {selectedIds.size > 0 && (
        <div className="h-10 px-3 bg-emerald-950/40 border-b border-emerald-900/60 flex items-center gap-2 text-xs text-emerald-100 shrink-0">
          <span className="pl-1">
            <span className="font-semibold tabular-nums">{selectedIds.size.toLocaleString()}</span> selected
          </span>
          <button
            type="button"
            onClick={() => handleSelectAll(false)}
            className="px-1.5 py-0.5 rounded text-[12px] text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/60"
            title="Clear selection (Esc)"
          >
            Clear
          </button>

          <div className="flex-1" />

          <div className="relative">
            <BarButton
              id="btn-open-tag-picker"
              icon={<TagIcon className="w-3.5 h-3.5 text-emerald-400" />}
              label="Add tags"
              onClick={() => {
                setMoreMenuOpen(false);
                setRemoveTagsOpen(false);
                setTagPickerOpen((prev) => !prev);
              }}
            />
            {tagPickerOpen && (
              <div className="absolute right-0 top-full mt-2 z-50">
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
                  title={`Tag ${selectedIds.size} ${selectedIds.size === 1 ? "file" : "files"}`}
                />
              </div>
            )}
            {removeTagsOpen && (
              <div className="absolute right-0 top-full mt-2 z-50">
                <SelectionTagsPopover
                  files={files.filter((f) => selectedIds.has(f.id))}
                  tags={tags}
                  onRemove={handleRemoveTagFromSelection}
                  onClose={() => setRemoveTagsOpen(false)}
                />
              </div>
            )}
          </div>
          <BarButton
            id="btn-move-selected"
            icon={<FolderInput className="w-3.5 h-3.5 text-emerald-400" />}
            label="Move"
            onClick={() => setMoveModalOpen(true)}
          />
          <BarButton
            id="btn-organize-selected"
            icon={<FolderPlus className="w-3.5 h-3.5 text-emerald-400" />}
            label="Sort into folders"
            title="Sort into folders by tag, kind, month, extension or size"
            onClick={() => setOrganizeModalOpen(true)}
          />
          <div className="relative">
            <button
              type="button"
              id="btn-more-actions"
              onClick={() => {
                setTagPickerOpen(false);
                setMoreMenuOpen((o) => !o);
              }}
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              aria-label="More actions"
              title="More actions"
              className="p-1.5 rounded-md bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
            {moreMenuOpen && (
              <Menu onClose={() => setMoreMenuOpen(false)} align="right">
                <MenuItem
                  id="btn-batch-rename-selected"
                  icon={<ListOrdered className="w-3.5 h-3.5" />}
                  label={selectedIds.size > 1 ? "Rename with a pattern…" : "Rename…"}
                  shortcut="F2"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    if (selectedIds.size > 1) setBatchRenameOpen(true);
                    else {
                      const f = files.find((x) => selectedIds.has(x.id));
                      if (f) setRenameModal({ open: true, file: f });
                    }
                  }}
                />
                <MenuItem
                  id="btn-remove-tags"
                  icon={<X className="w-3.5 h-3.5" />}
                  label="Remove tags…"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setRemoveTagsOpen(true);
                  }}
                />
                <MenuItem
                  id="btn-shred-selected"
                  icon={<Flame className="w-3.5 h-3.5 text-red-400" />}
                  label="Delete safely (shred)…"
                  shortcut="Shift+Del"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setShredOpen(true);
                  }}
                />
                <MenuItem
                  icon={<Archive className="w-3.5 h-3.5" />}
                  label="Pack into an archive…"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setArchiveModalOpen(true);
                  }}
                />
              </Menu>
            )}
          </div>
          <div className="w-px h-5 bg-emerald-900/70 mx-0.5" />
          <button
            type="button"
            id="btn-trash-selected"
            onClick={() => setConfirmTrashOpen(true)}
            title="Move to trash (Del)"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-red-300 hover:bg-red-950/80 border border-transparent hover:border-red-800"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Trash</span>
          </button>
        </div>
      )}

      {activeDrive && activeDrive.connected === false && (
        <div
          role="status"
          className="px-4 py-2 border-b border-neutral-800 bg-neutral-900/70 text-[12px] text-neutral-300 flex items-center gap-2"
        >
          <HardDrive className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
          <span>
            <strong className="font-medium text-neutral-100">{activeDrive.label || "This drive"}</strong> isn't connected.
            You're browsing its catalog: you can search and tag, but opening or moving files needs the drive plugged in
            (any drive letter works).
          </span>
        </div>
      )}

      {/* Breadcrumb Navigation Bar in Main Content Area */}
      <BreadcrumbBar
        currentPath={currentPath}
        volumeLabel={activeDrive?.label || activeDrive?.uuid || "No drive yet"}
        volumeMountPath={activeDrive?.mountPath || "/"}
        onNavigate={(newPath) => setCurrentPath(newPath)}
        filesCount={
          dirStats
            ? dirStats.total + (folders ? folders.reduce((n, f) => n + f.fileCount, 0) : 0)
            : files.length
        }
        totalBytes={totalDirectoryBytes}
        subfolders={subfolders}
        selectedCount={selectedIds.size}
      />

      {/* Main Content Area + details panel */}
      <div className="flex-1 flex min-h-0">
      <div className="flex-1 flex flex-col min-w-0 min-h-0 p-3 overflow-hidden">
        {folders && (
          <FolderStrip
            folders={folders}
            alone={files.length === 0 && folders.length > 0}
            currentPath={currentPath}
            onNavigate={setCurrentPath}
            onDropFiles={handleDropOnFolder}
          />
        )}
        {loadError && files.length > 0 && (
          <div className="mb-2 shrink-0">
            <ErrorState
              compact
              title="Couldn't load files"
              message={loadError}
              onRetry={() => loadFiles(true)}
            />
          </div>
        )}
        {loading && files.length === 0 ? (
          viewMode === "grid" ? <GridSkeleton /> : <TableSkeleton />
        ) : loadError && files.length === 0 ? (
          <ErrorState
            title="Couldn't load files"
            message={loadError}
            onRetry={() => loadFiles(true)}
          />
        ) : files.length === 0 && folders && folders.length > 0 ? (
          <div className="shrink-0 py-3 text-center text-xs text-neutral-500">
            No files directly in this folder. Open one of the folders above.
          </div>
        ) : files.length === 0 && roots.length === 0 ? (
          <Empty
            icon={FolderPlus}
            title="Add your first folder"
            description="Arkiv keeps a catalog of the folders you choose (photos, documents, a whole USB drive) so you can browse, tag, search and find duplicates, even when the drive is unplugged."
            action={{
              label: addingFolder ? "Adding…" : "Add a folder",
              onClick: handleAddFolder,
              primary: true,
              disabled: addingFolder,
            }}
            note="Your files are only read. Nothing is moved, renamed or deleted unless you ask."
          />
        ) : files.length === 0 ? (
          <Empty
            title="Nothing cataloged here yet"
            description="Scan to add the files in this drive's cataloged folders."
            action={{
              label: "Scan now",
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
              onRowClick={selectOnly}
              onContextMenu={handleContextMenu}
              sortKey={sortKey}
              sortOrder={sortOrder}
              onSort={handleSort}
              hasMore={cursor !== null && !quickFilter.trim() && filterTagIds.length === 0}
              onLoadMore={() => loadFiles(false)}
              isLoadingMore={isLoadingMore}
              loadMoreError={loadMoreError}
              onRetryLoadMore={() => {
                setLoadMoreError(null);
                loadFiles(false);
              }}
              refreshing={loading}
              showFolder={false}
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
              onRowClick={selectOnly}
              onContextMenu={handleContextMenu}
              hasMore={cursor !== null && !quickFilter.trim() && filterTagIds.length === 0}
              onLoadMore={() => loadFiles(false)}
              isLoadingMore={isLoadingMore}
              loadMoreError={loadMoreError}
              onRetryLoadMore={() => {
                setLoadMoreError(null);
                loadFiles(false);
              }}
              refreshing={loading}
              onOpenFolder={(path) => setCurrentPath(path)}
            />
          );
        })()}
      </div>
      {panelOpen && (
        <InspectorPanel
          files={selectedFiles}
          tags={tags}
          onAddTag={handleAddTagTo}
          onRemoveTag={handleRemoveTagFromSelection}
          onCreateTag={async (name, category) => {
            const t = await createTag(name, category, null);
            await refreshTags();
            return t;
          }}
          onOpenFolder={(f) => setCurrentPath(f.parentPath || "")}
          onRename={(f) => setRenameModal({ open: true, file: f })}
          onTrash={(ids) => {
            setSelectedIds(new Set(ids));
            setConfirmTrashOpen(true);
          }}
          onClose={togglePanel}
        />
      )}
      </div>

      {/* Confirm Bulk Deletion Modal */}
      <Confirm
        open={confirmTrashOpen}
        title={selectedIds.size > 1 ? `Move ${selectedIds.size} files to trash?` : "Move this file to trash?"}
        description="They go to Arkiv's safe trash on the same drive. You can undo right after, or restore them later from Settings › History."
        confirmLabel={selectedIds.size > 1 ? `Trash ${selectedIds.size} files` : "Trash file"}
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

      <ShredDialog
        open={shredOpen}
        title={selectedIds.size === 1 ? "Delete this file safely?" : `Delete ${selectedIds.size.toLocaleString()} files safely?`}
        items={files.filter((f) => selectedIds.has(f.id)).map((f) => ({ name: f.name, size: f.size }))}
        run={(method, onProgress) => shredFiles(Array.from(selectedIds), method, onProgress)}
        onClose={() => setShredOpen(false)}
        onDone={(r) => {
          setShredOpen(false);
          setSelectedIds(new Set());
          setLastSelectedId(null);
          if (r.files) toast.success(describeShred(r));
          if (r.failed.length) flash(`${r.failed.length} not deleted. ${r.failed[0][0]}: ${r.failed[0][1]}`, 9000);
          loadFiles(true);
        }}
      />

      {/* Confirm Bulk Move Modal */}
      <Confirm
        open={confirmMoveOpen}
        title={selectedIds.size > 1 ? `Move ${selectedIds.size} files?` : "Move this file?"}
        description={`To ${pendingMoveDest || "the top of the drive"}. You can undo right after.`}
        confirmLabel={selectedIds.size > 1 ? `Move ${selectedIds.size} files` : "Move file"}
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
        <Overlay aria-label="Create archive">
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
        </Overlay>
      )}

      {/* Organize (sort into folders) */}
      <OrganizeModal
        open={organizeModalOpen}
        files={files.filter((f) => selectedIds.has(f.id))}
        tags={tags}
        defaultMode={files.some((f) => selectedIds.has(f.id) && (f.tagIds || []).length > 0) ? "ByTag" : "ByKind"}
        preferredTagIds={filterTagIds}
        onClose={() => setOrganizeModalOpen(false)}
        onDone={(report) => {
          setOrganizeModalOpen(false);
          toast.success(describeReport("Sorted", report), { undoBatch: report.ok ? report.batch : undefined });
          setSelectedIds(new Set());
          loadFiles(true);
        }}
      />

      {/* Selective Folder Scan Modal */}
      {selectiveScanModalOpen && (
        <Overlay aria-label="Scan one folder">
          <div className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4 shadow-xl">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-neutral-800 border border-neutral-700 flex items-center justify-center text-emerald-400">
                <FolderSearch className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-neutral-100">Selective Folder Scan</h3>
                <p className="text-[12px] text-neutral-400">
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
                <div className="tabular-nums text-[11px] text-neutral-500 uppercase tracking-wider">
                  Quick Picks:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectiveSubpath("")}
                    className="tabular-nums px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-[12px] text-neutral-300"
                  >
                    / (Root)
                  </button>
                  {currentPath && (
                    <button
                      type="button"
                      onClick={() => setSelectiveSubpath(currentPath)}
                      className="tabular-nums px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-[12px] text-emerald-400"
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
                        className="tabular-nums px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-[12px] text-neutral-400"
                      >
                        {f.name}
                      </button>
                    ))}
                </div>
              </div>

              <div className="p-2.5 rounded-lg bg-neutral-950/80 border border-neutral-800 text-[12px] text-neutral-400 flex items-center gap-2">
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
        </Overlay>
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
            ...(folders ? folders.map((f) => f.path) : []),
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
        onViewDetails={(file) => {
          selectOnly(file);
          if (!panelOpen) togglePanel();
        }}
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

// ---------- Small building blocks for the toolbars ----------

const BarButton: React.FC<{ id?: string; icon: React.ReactNode; label: string; title?: string; onClick: () => void }> = ({
  id,
  icon,
  label,
  title,
  onClick,
}) => (
  <button
    type="button"
    id={id}
    onClick={onClick}
    title={title}
    className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-200 text-xs font-medium transition-colors"
  >
    {icon}
    <span>{label}</span>
  </button>
);

/** Small dropdown menu; closes on outside click and Escape. */
const Menu: React.FC<{ onClose: () => void; align?: "left" | "right"; children: React.ReactNode }> = ({
  onClose,
  align = "left",
  children,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose();
    };
    // Escape closes just this menu; stopping it keeps the page from also clearing the selection.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="menu"
      className={`menu-in absolute top-full mt-1.5 z-50 min-w-[230px] p-1 rounded-lg border border-neutral-700 bg-neutral-900 shadow-2xl ${
        align === "right" ? "right-0" : "left-0"
      }`}
    >
      {children}
    </div>
  );
};

const MenuItem: React.FC<{
  id?: string;
  icon: React.ReactNode;
  label: string;
  hint?: string;
  shortcut?: string;
  onClick: () => void;
}> = ({ id, icon, label, hint, shortcut, onClick }) => (
  <button
    type="button"
    role="menuitem"
    id={id}
    onClick={onClick}
    className="w-full flex items-start gap-2.5 px-2.5 py-1.5 rounded-md text-left text-xs text-neutral-200 hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-hidden"
  >
    <span className="mt-0.5 text-neutral-400">{icon}</span>
    <span className="flex-1 min-w-0">
      <span className="block">{label}</span>
      {hint && <span className="block text-[12px] text-neutral-500">{hint}</span>}
    </span>
    {shortcut && <kbd className="mt-0.5 text-[11px] text-neutral-500 font-sans">{shortcut}</kbd>}
  </button>
);
