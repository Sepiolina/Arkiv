import { CatalogSecurityPanel } from "../components/CatalogSecurityPanel";
import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  Database,
  Download,
  Edit2,
  ExternalLink,
  FileType,
  Folder,
  FolderCog,
  FolderLock,
  FolderOpen,
  FolderPlus,
  FolderTree,
  HardDrive,
  HardDriveDownload,
  Info,
  Layers,
  Lock,
  Moon,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Sun,
  Tag as TagIcon,
  Trash2,
  Upload,
  Usb,
  X,
} from "lucide-react";
import {
  addCustomExemptPath,
  addRoot,
  applyOrganize,
  browse,
  createArchive,
  createTag,
  deleteTag,
  eject,
  exportDatabaseBackup,
  extractArchive,
  getConfig,
  getStorageEstimate,
  getStorageInfo,
  importDatabaseBackup,
  indexFilesFromInput,
  listBatches,
  listDrives,
  listRoots,
  listTags,
  mountDrive,
  openAppDirectory,
  openDirectory,
  pickLocalDirectory,
  pickStorageFolder,
  planOrganize,
  removeCustomExemptPath,
  removeRoot,
  scanRootWithProgress,
  scanSystemDrives,
  searchFiles,
  setConfig,
  setExemptSelfHomeDir,
  startScan,
  trashFiles,
  undoBatch,
  unmountDrive,
  updateStorageLocation,
  updateTag,
  verifyRoot,
  errorMessage,
  isTauri,
} from "../api";
import { useTheme } from "../context/ThemeContext";
import { Confirm } from "../components/Confirm";
import { TagManagerModal } from "../components/TagManagerModal";
import { formatBytes, formatDate } from "../format";
import {
  BatchInfo,
  Config,
  DriveInfo,
  FileRow,
  OrganizeMode,
  PlanItem,
  Report,
  Root,
  ScanProgress,
  StorageInfo,
  Tag,
  VerifyReport,
} from "../types";

export const Settings: React.FC = () => {
  const { theme, toggleTheme } = useTheme();
  type SettingsTab = "storage" | "drives" | "tags" | "organizer" | "archive" | "system" | "all";
  const [activeTab, setActiveTab] = useState<SettingsTab>("storage");

  const [config, setConfigState] = useState<Config>({
    portable: false,
    dataDir: "data",
    theme: "dark",
    autoScanOnMount: false,
    exemptSelfHomeDir: true,
    customHomeDir: null,
    customExemptPaths: [".arkiv_thumbs", ".arkiv_cache.json", "node_modules", ".git"],
  });

  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [customStoragePathInput, setCustomStoragePathInput] = useState<string>("data");
  const [isSavingStorage, setIsSavingStorage] = useState(false);
  const [newCustomExemptInput, setNewCustomExemptInput] = useState<string>("");
  const [customHomeDirInput, setCustomHomeDirInput] = useState<string>("");

  const [roots, setRoots] = useState<Root[]>([]);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [isScanningDrives, setIsScanningDrives] = useState(false);
  const [customMountPath, setCustomMountPath] = useState("");
  const [customMountLabel, setCustomMountLabel] = useState("");
  const [isMounting, setIsMounting] = useState(false);
  const [scanMessage, setScanMessage] = useState<Record<number, string>>({});
  const [rootScanProgress, setRootScanProgress] = useState<Record<number, ScanProgress | null>>({});
  const [indexingProgress, setIndexingProgress] = useState<ScanProgress | null>(null);

  // Real disk and browser storage metrics
  const [storageEstimate, setStorageEstimate] = useState<{
    quota: number;
    usage: number;
    available: number;
  } | null>(null);

  // Real cataloged files for organizer, trash, and archive
  const [catalogFiles, setCatalogFiles] = useState<FileRow[]>([]);
  const [selectedOrganizeFileIds, setSelectedOrganizeFileIds] = useState<number[]>([]);
  const [organizeSelectionMode, setOrganizeSelectionMode] = useState<"all" | "selected">("all");
  const [selectedTrashFileIds, setSelectedTrashFileIds] = useState<number[]>([]);
  const [selectedArchiveFileIds, setSelectedArchiveFileIds] = useState<number[]>([]);
  const [archiveSelectionMode, setArchiveSelectionMode] = useState<"all" | "selected">("all");

  // Hidden native folder and file input refs
  const folderInputRef = useRef<HTMLInputElement>(null);
  const rootFolderInputRef = useRef<HTMLInputElement>(null);
  const dbImportInputRef = useRef<HTMLInputElement>(null);

  const [tags, setTags] = useState<Tag[]>([]);
  const [batches, setBatches] = useState<BatchInfo[]>([]);

  // User-created categories persisted in localStorage
  const [customCategories, setCustomCategories] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("arkiv_tag_categories");
      return saved ? JSON.parse(saved) : ["Artists", "Projects", "Clients", "Locations"];
    } catch {
      return ["Artists", "Projects", "Clients", "Locations"];
    }
  });

  const [settingsNotice, setSettingsNotice] = useState<{ text: string; type: "error" | "info" } | null>(null);

  // Root add input
  const [newRootPath, setNewRootPath] = useState("");
  // Tag add inputs & management
  const [newTagName, setNewTagName] = useState("");
  const [newTagCategory, setNewTagCategory] = useState("");
  const [newTagColor, setNewTagColor] = useState("#10b981");
  const [activeTagCategory, setActiveTagCategory] = useState<string>("ALL");
  const [tagSearchQuery, setTagSearchQuery] = useState("");
  const [tagManagerModalOpen, setTagManagerModalOpen] = useState(false);
  const [editingTagId, setEditingTagId] = useState<number | null>(null);
  const [editTagName, setEditTagName] = useState("");
  const [editTagCategory, setEditTagCategory] = useState("");
  const [editTagColor, setEditTagColor] = useState("");

  // Archive creation inputs
  const [createFileIdsInput, setCreateFileIdsInput] = useState("");
  const [createOutPath, setCreateOutPath] = useState("");
  const [createPassword, setCreatePassword] = useState("");
  const [isCreatingArchive, setIsCreatingArchive] = useState(false);
  const [createArchiveResult, setCreateArchiveResult] = useState<string | null>(null);

  // Archive extract inputs
  const [archivePath, setArchivePath] = useState("");
  const [extractDest, setExtractDest] = useState("");
  const [extractPassword, setExtractPassword] = useState("");
  const [isExtractingArchive, setIsExtractingArchive] = useState(false);
  const [extractArchiveResult, setExtractArchiveResult] = useState<string | null>(null);

  // Organize state
  const [organizeMode, setOrganizeMode] = useState<OrganizeMode>("ByKind");
  const [organizeDest, setOrganizeDest] = useState("");
  const [organizePlan, setOrganizePlan] = useState<PlanItem[] | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [organizeReport, setOrganizeReport] = useState<Report | null>(null);

  // Trash files state
  const [trashIdsInput, setTrashIdsInput] = useState("");
  const [isTrashing, setIsTrashing] = useState(false);
  const [trashReport, setTrashReport] = useState<Report | null>(null);

  // Verification status
  const [verifyStatus, setVerifyStatus] = useState<Record<number, VerifyReport | string>>({});

  // Confirm dialogs
  const [confirmRemoveRoot, setConfirmRemoveRoot] = useState<number | null>(null);
  const [confirmUndoBatch, setConfirmUndoBatch] = useState<string | null>(null);

  useEffect(() => {
    loadAll();
  }, []);

  const loadAll = async () => {
    try {
      const [c, r, t, b, d, est, filesRes, sInfo] = await Promise.all([
        getConfig(),
        listRoots(),
        listTags(),
        listBatches(20),
        listDrives(),
        getStorageEstimate(),
        searchFiles().catch(() => ({ rows: [] })),
        getStorageInfo().catch(() => null),
      ]);
      setConfigState(c);
      setCustomStoragePathInput(c.dataDir || "data");
      setCustomHomeDirInput(c.customHomeDir || "");
      if (sInfo) setStorageInfo(sInfo);
      setRoots(r);
      setTags(t);
      setBatches(b);
      setDrives(d);
      if (est) setStorageEstimate(est);
      if (filesRes && filesRes.rows) setCatalogFiles(filesRes.rows);
    } catch (err) {
      console.error("Failed to load settings:", err);
    }
  };

  const handleTogglePortableMode = async () => {
    try {
      const nextPortable = !config.portable;
      const res = await updateStorageLocation(config.dataDir, nextPortable, config.customHomeDir);
      setConfigState(res.config);
      setStorageInfo(res.storageInfo);
      setSettingsNotice({
        text: nextPortable
          ? "Portable mode on: the catalog, index and thumbnails are saved next to the app (e.g. on your USB drive)."
          : "Portable mode off: data is saved in the standard app data folder again.",
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 5000);
    } catch (err) {
      setSettingsNotice({ text: `Failed to toggle portable mode: ${String(err)}`, type: "error" });
    }
  };

  const handleApplyStorageLocation = async (pathToApply?: string) => {
    const targetPath = (pathToApply || customStoragePathInput).trim();
    if (!targetPath) return;
    setIsSavingStorage(true);
    try {
      const res = await updateStorageLocation(targetPath, config.portable, config.customHomeDir);
      setConfigState(res.config);
      setStorageInfo(res.storageInfo);
      setCustomStoragePathInput(res.config.dataDir);
      setSettingsNotice({
        text: `Data folder changed to "${targetPath}"`,
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 5000);
    } catch (err) {
      setSettingsNotice({ text: `Failed to update storage location: ${String(err)}`, type: "error" });
    } finally {
      setIsSavingStorage(false);
    }
  };

  const handlePickStorageFolderInteractive = async () => {
    try {
      const picked = await pickStorageFolder();
      if (picked) {
        setCustomStoragePathInput(picked);
        await handleApplyStorageLocation(picked);
      }
    } catch (err) {
      console.warn("Folder picker error:", err);
    }
  };

  const handleSaveCustomHomeDir = async () => {
    try {
      const trimmed = customHomeDirInput.trim() || null;
      const res = await updateStorageLocation(config.dataDir, config.portable, trimmed);
      setConfigState(res.config);
      setStorageInfo(res.storageInfo);
      setSettingsNotice({
        text: trimmed
          ? `App folder set to "${trimmed}"`
          : "App folder reset to the detected location",
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 4000);
    } catch (err) {
      setSettingsNotice({ text: `Failed to set home directory: ${String(err)}`, type: "error" });
    }
  };

  const handleToggleExemptSelfHomeDir = async () => {
    try {
      const nextExempt = config.exemptSelfHomeDir === false;
      const res = await setExemptSelfHomeDir(nextExempt);
      setConfigState(res.config);
      setStorageInfo(res.storageInfo);
      setSettingsNotice({
        text: nextExempt
          ? "Arkiv's own folders are now skipped when scanning."
          : "Arkiv's own folders are no longer skipped. Scanning a whole drive may now catalog Arkiv's data too.",
        type: nextExempt ? "info" : "error",
      });
      setTimeout(() => setSettingsNotice(null), 5000);
    } catch (err) {
      setSettingsNotice({ text: `Failed to toggle exemption: ${String(err)}`, type: "error" });
    }
  };

  const handleAddCustomExemption = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = newCustomExemptInput.trim();
    if (!p) return;
    try {
      const res = await addCustomExemptPath(p);
      setConfigState(res.config);
      setStorageInfo(res.storageInfo);
      setNewCustomExemptInput("");
      setSettingsNotice({
        text: `"${p}" will be skipped when scanning`,
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 4000);
    } catch (err) {
      setSettingsNotice({ text: `Failed to add exempt path: ${String(err)}`, type: "error" });
    }
  };

  const handleRemoveCustomExemption = async (p: string) => {
    try {
      const res = await removeCustomExemptPath(p);
      setConfigState(res.config);
      setStorageInfo(res.storageInfo);
      setSettingsNotice({
        text: `"${p}" will be scanned again`,
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 3000);
    } catch (err) {
      setSettingsNotice({ text: `Failed to remove exempt path: ${String(err)}`, type: "error" });
    }
  };

  const handleOpenAppDirectory = async () => {
    try {
      const targetDir = await openAppDirectory();
      const resolved = targetDir || storageInfo?.homeDir || "/app";

      // Also copy path to clipboard if available
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        navigator.clipboard.writeText(resolved).catch(() => {});
      }

      setSettingsNotice({
        text: `Opened "${resolved}" (path copied to the clipboard)`,
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 6000);
    } catch (err) {
      setSettingsNotice({
        text: `Couldn't open the app folder: ${String(err)}`,
        type: "error",
      });
      setTimeout(() => setSettingsNotice(null), 5000);
    }
  };

  const handleOpenDirectory = async (dirPath: string) => {
    const cleanPath = dirPath.trim();
    if (!cleanPath) return;
    try {
      await openDirectory(cleanPath);

      if (typeof navigator !== "undefined" && navigator.clipboard) {
        navigator.clipboard.writeText(cleanPath).catch(() => {});
      }

      setSettingsNotice({
        text: `Opened "${cleanPath}"`,
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 5000);
    } catch (err) {
      setSettingsNotice({
        text: `Couldn't open "${cleanPath}": ${String(err)}`,
        type: "error",
      });
      setTimeout(() => setSettingsNotice(null), 5000);
    }
  };

  const handleToggleAutoScan = async () => {
    const updated = { ...config, autoScanOnMount: !config.autoScanOnMount };
    setConfigState(updated);
    await setConfig(updated);
  };

  const handleToggleTheme = () => {
    toggleTheme();
  };

  const handleScanDrives = async () => {
    setIsScanningDrives(true);
    try {
      const found = await scanSystemDrives();
      setDrives(found);
      const est = await getStorageEstimate();
      if (est) setStorageEstimate(est);
      setSettingsNotice({
        text: `Found ${found.length} drive${found.length === 1 ? "" : "s"}`,
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 4000);
    } catch (err) {
      console.error("Failed to scan drives:", err);
      setSettingsNotice({ text: `Drive detection failed: ${errorMessage(err)}`, type: "error" });
    } finally {
      setIsScanningDrives(false);
    }
  };

  const handlePickRealDriveFolder = async () => {
    setIsScanningDrives(true);
    try {
      const dir = await pickLocalDirectory();
      if (dir) {
        const est = await getStorageEstimate();
        if (est) setStorageEstimate(est);
        await mountDrive(
          dir.path,
          dir.name,
          est ? est.quota : undefined,
          est ? est.available : undefined
        );
        const updatedDrives = await listDrives();
        setDrives(updatedDrives);
        const filesRes = await searchFiles();
        if (filesRes && filesRes.rows) setCatalogFiles(filesRes.rows);
        setSettingsNotice({
          text: `Added and scanned "${dir.name}": ${dir.fileCount} files, ${formatBytes(dir.totalSize)}`,
          type: "info",
        });
        setTimeout(() => setSettingsNotice(null), 5000);
      } else if (!isTauri()) {
        folderInputRef.current?.click();
      }
    } catch (err) {
      if (isTauri()) {
        setSettingsNotice({ text: `Could not add drive: ${errorMessage(err)}`, type: "error" });
      } else {
        console.warn("Folder picker fallback:", err);
        folderInputRef.current?.click();
      }
    } finally {
      setIsScanningDrives(false);
    }
  };

  const handleFolderInputUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const firstRel = fileList[0].webkitRelativePath || fileList[0].name;
    const topDir = firstRel.split("/")[0] || "SelectedFolder";
    const res = indexFilesFromInput(fileList);
    const est = await getStorageEstimate();
    if (est) setStorageEstimate(est);
    await mountDrive(`/${topDir}`, topDir, est?.quota, est?.available);
    const updatedDrives = await listDrives();
    setDrives(updatedDrives);
    const filesRes = await searchFiles();
    if (filesRes && filesRes.rows) setCatalogFiles(filesRes.rows);
    setSettingsNotice({
      text: `Added "${topDir}": ${res.count} files, ${formatBytes(res.totalSize)}`,
      type: "info",
    });
    setTimeout(() => setSettingsNotice(null), 5000);
  };

  const handlePickRealRootFolder = async () => {
    try {
      const dir = await pickLocalDirectory((progress) => {
        setIndexingProgress(progress);
      });
      setIndexingProgress(null);
      if (dir && isTauri()) {
        const root = await addRoot(dir.path);
        setRoots(await listRoots());
        setSettingsNotice({ text: `Added "${dir.name}" — scanning…`, type: "info" });
        setTimeout(() => setSettingsNotice(null), 4000);
        await handleStartScanRoot(root.id);
        return;
      }
      if (dir) {
        await addRoot(dir.path);
        const r = await listRoots();
        setRoots(r);
        const filesRes = await searchFiles();
        if (filesRes && filesRes.rows) setCatalogFiles(filesRes.rows);
        setSettingsNotice({
          text: `Added folder "${dir.name}" (${dir.path}): ${dir.fileCount} files`,
          type: "info",
        });
        setTimeout(() => setSettingsNotice(null), 4000);
      } else if (!isTauri()) {
        rootFolderInputRef.current?.click();
      }
    } catch (err) {
      setIndexingProgress(null);
      if (isTauri()) {
        setSettingsNotice({ text: `Could not add folder: ${errorMessage(err)}`, type: "error" });
      } else {
        rootFolderInputRef.current?.click();
      }
    }
  };

  const handleRootFolderInputUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const firstRel = fileList[0].webkitRelativePath || fileList[0].name;
    const topDir = firstRel.split("/")[0] || "SelectedRoot";
    indexFilesFromInput(fileList);
    await addRoot(`/${topDir}`);
    const r = await listRoots();
    setRoots(r);
    const filesRes = await searchFiles();
    if (filesRes && filesRes.rows) setCatalogFiles(filesRes.rows);
    setSettingsNotice({
      text: `Added folder "${topDir}": ${fileList.length} files`,
      type: "info",
    });
    setTimeout(() => setSettingsNotice(null), 4000);
  };

  const handleExportDatabase = () => {
    try {
      const dataStr = exportDatabaseBackup();
      const blob = new Blob([dataStr], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `arkiv_backup_${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setSettingsNotice({
        text: "Backup saved as a JSON file",
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 4000);
    } catch (err) {
      console.error("Export error:", err);
    }
  };

  const handleImportDatabase = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (evt) => {
      const content = evt.target?.result as string;
      if (content) {
        const ok = importDatabaseBackup(content);
        if (ok) {
          await loadAll();
          setSettingsNotice({
            text: "Backup restored: catalog, drives, tags and settings",
            type: "info",
          });
          setTimeout(() => setSettingsNotice(null), 5000);
        } else {
          setSettingsNotice({
            text: "Couldn't restore: that file is not an Arkiv backup",
            type: "error",
          });
        }
      }
    };
    reader.readAsText(file);
  };

  const handleMountCustomDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customMountPath.trim() || isMounting) return;
    setIsMounting(true);
    try {
      const path = customMountPath.trim();
      const label = customMountLabel.trim() || `Volume (${path})`;
      const est = await getStorageEstimate();
      await mountDrive(path, label, est?.quota, est?.available);
      setCustomMountPath("");
      setCustomMountLabel("");
      const updatedDrives = await listDrives();
      setDrives(updatedDrives);
      setSettingsNotice({
        text: `Added drive "${label}" (${path}). Click "+ Add as Catalog Root" to scan it.`,
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 5000);
    } catch (err) {
      setSettingsNotice({
        text: `Couldn't add the drive: ${errorMessage(err)}`,
        type: "error",
      });
    } finally {
      setIsMounting(false);
    }
  };

  const handleUnmountDrive = async (driveId: number) => {
    try {
      await unmountDrive(driveId);
      const updatedDrives = await listDrives();
      setDrives(updatedDrives);
      setSettingsNotice({
        text: "Drive removed from the catalog",
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 3000);
    } catch (err) {
      console.error("Failed to unmount:", err);
      setSettingsNotice({ text: `Unmount failed: ${errorMessage(err)}`, type: "error" });
    }
  };

  const handleAddDriveAsRoot = async (mountPath: string) => {
    try {
      await addRoot(mountPath);
      const r = await listRoots();
      setRoots(r);
      setSettingsNotice({
        text: `Added "${mountPath}" to the cataloged folders`,
        type: "info",
      });
      setTimeout(() => setSettingsNotice(null), 4000);
    } catch (err) {
      console.error("Failed to add root:", err);
      setSettingsNotice({ text: `Could not add folder: ${errorMessage(err)}`, type: "error" });
    }
  };

  const handleStartScanRoot = async (rootId: number) => {
    setScanMessage((prev) => ({ ...prev, [rootId]: "Scanning root directory..." }));
    try {
      const result = await scanRootWithProgress(rootId, (progress) => {
        setRootScanProgress((prev) => ({ ...prev, [rootId]: progress }));
      });
      setScanMessage((prev) => ({
        ...prev,
        [rootId]: `Scan complete: ${result.scannedFiles} files (${formatBytes(result.totalBytes)}) indexed in ${result.durationMs}ms`,
      }));
      setTimeout(() => {
        setRootScanProgress((prev) => {
          const next = { ...prev };
          delete next[rootId];
          return next;
        });
      }, 5000);
      loadAll();
    } catch (err) {
      setScanMessage((prev) => ({ ...prev, [rootId]: `Scan failed: ${errorMessage(err)}` }));
    }
  };

  const handleDeleteCategoryInSettings = (catToDelete: string) => {
    if (!catToDelete || catToDelete === "ALL") return;
    const count = tags.filter((t) => (t.category || "").trim() === catToDelete).length;
    if (count > 0) {
      setSettingsNotice({
        text: `Can't delete "${catToDelete}": it still has ${count} tag${count === 1 ? "" : "s"}. Delete them or move them to another category first.`,
        type: "error",
      });
      return;
    }

    const next = customCategories.filter((c) => c !== catToDelete);
    setCustomCategories(next);
    try {
      localStorage.setItem("arkiv_tag_categories", JSON.stringify(next));
    } catch (err) {
      console.warn(err);
    }
    if (activeTagCategory === catToDelete) {
      setActiveTagCategory("ALL");
    }
    setSettingsNotice({
      text: `Deleted category "${catToDelete}"`,
      type: "info",
    });
    setTimeout(() => {
      setSettingsNotice((curr) => (curr?.text.includes(catToDelete) ? null : curr));
    }, 4000);
  };

  const handleAddRoot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRootPath.trim()) return;
    try {
      const root = await addRoot(newRootPath.trim());
      setNewRootPath("");
      setRoots(await listRoots());
      if (isTauri()) {
        await handleStartScanRoot(root.id);
      }
    } catch (err) {
      setSettingsNotice({ text: `Could not add folder: ${errorMessage(err)}`, type: "error" });
    }
  };

  const handleRemoveRoot = async () => {
    if (confirmRemoveRoot === null) return;
    try {
      await removeRoot(confirmRemoveRoot);
      setRoots(await listRoots());
    } catch (err) {
      setSettingsNotice({ text: `Could not remove folder: ${errorMessage(err)}`, type: "error" });
    } finally {
      setConfirmRemoveRoot(null);
    }
  };

  const handleVerifyRoot = async (rootId: number) => {
    setVerifyStatus((prev) => ({ ...prev, [rootId]: "Verifying BLAKE3 checksums..." }));
    try {
      const res = await verifyRoot(rootId);
      setVerifyStatus((prev) => ({ ...prev, [rootId]: res }));
    } catch (err) {
      setVerifyStatus((prev) => ({ ...prev, [rootId]: `Verification failed: ${errorMessage(err)}` }));
    }
  };

  const refreshTags = async () => {
    const t = await listTags();
    setTags(t);
  };

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim()) return;
    await createTag(newTagName.trim(), newTagCategory.trim() || null, newTagColor);
    setNewTagName("");
    await refreshTags();
  };

  const handleCreateTagDirectly = async (
    name: string,
    category: string | null,
    color: string | null
  ) => {
    const res = await createTag(name, category, color);
    await refreshTags();
    return res;
  };

  const handleUpdateTag = async (
    id: number,
    name: string,
    category: string | null,
    color: string | null
  ) => {
    const res = await updateTag(id, name, category, color);
    await refreshTags();
    return res;
  };

  const handleDeleteTag = async (id: number) => {
    await deleteTag(id);
    if (editingTagId === id) setEditingTagId(null);
    await refreshTags();
  };

  const handleSaveInlineEdit = async (id: number) => {
    if (!editTagName.trim()) return;
    await handleUpdateTag(id, editTagName.trim(), editTagCategory.trim() || null, editTagColor);
    setEditingTagId(null);
  };

  const handleCreateArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createOutPath.trim()) return;
    const enteredIds = createFileIdsInput
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n));
    const ids =
      archiveSelectionMode === "selected"
        ? Array.from(new Set([...selectedArchiveFileIds, ...enteredIds]))
        : catalogFiles.length > 0
        ? catalogFiles.map((f) => f.id)
        : enteredIds;

    if (ids.length === 0) {
      setCreateArchiveResult("No files selected to archive. Select files from the catalog or enter IDs.");
      return;
    }

    setIsCreatingArchive(true);
    setCreateArchiveResult(null);
    try {
      const res = await createArchive(ids, createOutPath.trim(), createPassword.trim() || null);
      setCreateArchiveResult(res ? `Archive created: ${res}` : "Archive created successfully");
    } catch (err) {
      setCreateArchiveResult(`Creation failed: ${errorMessage(err)}`);
    } finally {
      setIsCreatingArchive(false);
    }
  };

  const handleExtractArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!archivePath.trim() || !extractDest.trim()) return;
    setIsExtractingArchive(true);
    setExtractArchiveResult(null);
    try {
      const res = await extractArchive(archivePath.trim(), extractDest.trim(), extractPassword.trim() || null);
      setExtractArchiveResult(res ? `Extracted to: ${res}` : "Archive extracted successfully");
    } catch (err) {
      setExtractArchiveResult(`Extraction failed: ${errorMessage(err)}`);
    } finally {
      setIsExtractingArchive(false);
    }
  };

  const handlePlanOrganize = async () => {
    setIsPlanning(true);
    setOrganizeReport(null);
    try {
      const ids =
        organizeSelectionMode === "selected" && selectedOrganizeFileIds.length > 0
          ? selectedOrganizeFileIds
          : catalogFiles.map((f) => f.id);

      if (ids.length === 0) {
        setSettingsNotice({
          text: "There are no cataloged files to organize yet. Add and scan a folder first.",
          type: "error",
        });
        setTimeout(() => setSettingsNotice(null), 4500);
        setIsPlanning(false);
        return;
      }

      const plan = await planOrganize(ids, organizeMode, organizeDest.trim() || "data/organized");
      setOrganizePlan(plan);
    } catch (err) {
      console.error("Failed to plan organization:", err);
      setSettingsNotice({ text: `Planning failed: ${errorMessage(err)}`, type: "error" });
    } finally {
      setIsPlanning(false);
    }
  };

  const handleApplyOrganize = async () => {
    if (!organizePlan || organizePlan.length === 0) return;
    setIsApplying(true);
    try {
      const report = await applyOrganize(organizePlan);
      setOrganizeReport(report);
      setOrganizePlan(null);
      const b = await listBatches(20);
      setBatches(b);
    } catch (err) {
      console.error("Failed to apply organization:", err);
      setSettingsNotice({ text: `Organize failed: ${errorMessage(err)}`, type: "error" });
    } finally {
      setIsApplying(false);
    }
  };

  const handleTrashFiles = async (e: React.FormEvent) => {
    e.preventDefault();
    const enteredIds = trashIdsInput
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n));
    const ids = Array.from(new Set([...selectedTrashFileIds, ...enteredIds]));
    if (ids.length === 0) return;

    setIsTrashing(true);
    setTrashReport(null);
    try {
      const report = await trashFiles(ids);
      setTrashReport(report);
      const b = await listBatches(20);
      setBatches(b);
      const filesRes = await searchFiles().catch(() => null);
      if (filesRes && filesRes.rows) setCatalogFiles(filesRes.rows);
      setSelectedTrashFileIds([]);
      setTrashIdsInput("");
    } catch (err) {
      console.error("Failed to trash files:", err);
      setSettingsNotice({ text: `Trash failed: ${errorMessage(err)}`, type: "error" });
    } finally {
      setIsTrashing(false);
    }
  };

  const handleUndoBatch = async () => {
    if (!confirmUndoBatch) return;
    try {
      const report = await undoBatch(confirmUndoBatch);
      const extra = report.failed || report.skipped
        ? ` (${report.skipped} skipped, ${report.failed} failed${report.messages[0] ? ` — ${report.messages[0]}` : ""})`
        : "";
      setSettingsNotice({
        text: `Restored ${report.ok} file(s)${extra}`,
        type: report.failed ? "error" : "info",
      });
      setTimeout(() => setSettingsNotice(null), 6000);
    } catch (err) {
      setSettingsNotice({ text: `Undo failed: ${errorMessage(err)}`, type: "error" });
    } finally {
      setConfirmUndoBatch(null);
      loadAll();
    }
  };

  return (
    <div id="page-settings" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200 overflow-y-auto p-6 space-y-6">
      {/* Hidden File Inputs for Native Folder Picking and Database Restore */}
      <input
        type="file"
        ref={folderInputRef}
        onChange={handleFolderInputUpload}
        className="hidden"
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        multiple
      />
      <input
        type="file"
        ref={rootFolderInputRef}
        onChange={handleRootFolderInputUpload}
        className="hidden"
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        multiple
      />
      <input
        type="file"
        ref={dbImportInputRef}
        onChange={handleImportDatabase}
        accept=".json"
        className="hidden"
      />

      {/* Settings Header with Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-800/80 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Sliders className="w-5 h-5 text-emerald-400" />
            <h2 className="text-base font-semibold text-neutral-100">Settings</h2>
          </div>
          <p className="text-xs text-neutral-400 mt-0.5">
            Drives and folders, tags, sorting, archives and preferences
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            id="settings-theme-toggle-header"
            onClick={handleToggleTheme}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700/80 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
            title="Toggle Dark / Light Theme"
          >
            {theme === "dark" ? (
              <>
                <Moon className="w-3.5 h-3.5 text-emerald-400" />
                <span>Dark</span>
              </>
            ) : (
              <>
                <Sun className="w-3.5 h-3.5 text-amber-500" />
                <span>Light</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleExportDatabase}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700/80 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
            title="Export catalog database as JSON backup"
          >
            <Download className="w-3.5 h-3.5 text-neutral-400" />
            <span>Backup DB</span>
          </button>

          {config.portable && (
            <button
              type="button"
              onClick={eject}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-950/40 hover:bg-amber-900/40 border border-amber-800 text-xs font-medium text-amber-300 transition-colors cursor-pointer"
            >
              <HardDrive className="w-3.5 h-3.5" />
              <span>Safely Eject Drive</span>
            </button>
          )}
        </div>
      </div>

      {/* Global Status/Notice Banner */}
      {settingsNotice && (
        <div
          className={`p-3 rounded-xl text-xs flex items-center justify-between gap-3 shrink-0 ${
            settingsNotice.type === "error"
              ? "bg-red-950/70 border border-red-800 text-red-300"
              : "bg-emerald-950/70 border border-emerald-800 text-emerald-300"
          }`}
        >
          <div className="flex items-center gap-2">
            {settingsNotice.type === "error" ? (
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{settingsNotice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setSettingsNotice(null)}
            className="text-neutral-400 hover:text-neutral-200 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Live Indexing Progress Banner */}
      {indexingProgress && (
        <div className="p-3 rounded-lg bg-emerald-950/70 border border-emerald-700 text-xs text-emerald-200 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <RefreshCw className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
            <span>
              Scanning <strong className="text-white font-mono">{indexingProgress.current}</strong> ({indexingProgress.done} files, {formatBytes(indexingProgress.bytesDone)})
            </span>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-wider bg-emerald-900/80 px-2 py-0.5 rounded text-emerald-300">
            {indexingProgress.phase}
          </span>
        </div>
      )}

      {/* Executive Operational Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <button
          type="button"
          id="metric-storage-location"
          onClick={() => setActiveTab("storage")}
          className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
            activeTab === "storage"
              ? "bg-neutral-900 border-emerald-500/80 ring-1 ring-emerald-500/20"
              : "bg-neutral-900/60 border-neutral-800 hover:border-neutral-700"
          }`}
        >
          <div className="flex items-center justify-between text-neutral-400">
            <span className="text-[11px] font-medium uppercase tracking-wider">Local Storage</span>
            <Usb className={`w-3.5 h-3.5 ${activeTab === "storage" ? "text-emerald-400" : "text-neutral-500"}`} />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-sm font-semibold text-neutral-100 truncate">
              {config.portable ? "Portable USB" : "Local Machine"}
            </span>
          </div>
          <div className="text-[11px] text-neutral-500 truncate mt-0.5 font-mono">
            {storageInfo ? storageInfo.resolvedStoragePath : config.dataDir}
          </div>
        </button>

        <button
          type="button"
          id="metric-self-protection"
          onClick={() => setActiveTab("storage")}
          className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
            activeTab === "storage"
              ? "bg-neutral-900 border-emerald-500/80 ring-1 ring-emerald-500/20"
              : "bg-neutral-900/60 border-neutral-800 hover:border-neutral-700"
          }`}
        >
          <div className="flex items-center justify-between text-neutral-400">
            <span className="text-[11px] font-medium uppercase tracking-wider">Scan protection</span>
            <ShieldCheck className={`w-3.5 h-3.5 ${config.exemptSelfHomeDir !== false ? "text-emerald-400" : "text-amber-500"}`} />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-sm font-semibold text-neutral-100">
              {config.exemptSelfHomeDir !== false ? "Arkiv's folders skipped" : "Not skipping Arkiv's folders"}
            </span>
          </div>
          <div className="text-[11px] text-neutral-500 truncate mt-0.5">
            {storageInfo ? `${storageInfo.exemptedPaths.length} paths skipped when scanning` : "Folders skipped when scanning"}
          </div>
        </button>

        <button
          type="button"
          id="metric-storage-volumes"
          onClick={() => setActiveTab("drives")}
          className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
            activeTab === "drives"
              ? "bg-neutral-900 border-emerald-500/80 ring-1 ring-emerald-500/20"
              : "bg-neutral-900/60 border-neutral-800 hover:border-neutral-700"
          }`}
        >
          <div className="flex items-center justify-between text-neutral-400">
            <span className="text-[11px] font-medium uppercase tracking-wider">Storage Volumes</span>
            <HardDrive className={`w-3.5 h-3.5 ${activeTab === "drives" ? "text-emerald-400" : "text-neutral-500"}`} />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-lg font-semibold text-neutral-100">{drives.length}</span>
            <span className="text-xs text-neutral-400">connected</span>
          </div>
          <div className="text-[11px] text-neutral-500 truncate mt-0.5 font-mono">
            {storageEstimate ? `${formatBytes(storageEstimate.available)} free` : "Hardware API active"}
          </div>
        </button>

        <button
          type="button"
          id="metric-catalog-roots"
          onClick={() => setActiveTab("drives")}
          className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
            activeTab === "drives"
              ? "bg-neutral-900 border-emerald-500/80 ring-1 ring-emerald-500/20"
              : "bg-neutral-900/60 border-neutral-800 hover:border-neutral-700"
          }`}
        >
          <div className="flex items-center justify-between text-neutral-400">
            <span className="text-[11px] font-medium uppercase tracking-wider">Cataloged folders</span>
            <FolderTree className={`w-3.5 h-3.5 ${activeTab === "drives" ? "text-emerald-400" : "text-neutral-500"}`} />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-lg font-semibold text-neutral-100">{roots.length}</span>
            <span className="text-xs text-neutral-400">tracked</span>
          </div>
          <div className="text-[11px] text-neutral-500 truncate mt-0.5">
            {roots.filter((r) => r.mounted).length} online · {catalogFiles.length} files
          </div>
        </button>
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-neutral-900/90 border border-neutral-800 rounded-xl shrink-0 sticky top-0 z-20 backdrop-blur-sm">
        <button
          type="button"
          id="settings-tab-storage"
          onClick={() => setActiveTab("storage")}
          className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            activeTab === "storage"
              ? "bg-neutral-800 text-emerald-300 shadow-xs border border-neutral-700/80"
              : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-850"
          }`}
        >
          <Usb className="w-3.5 h-3.5 text-emerald-400" />
          <span>Storage</span>
          {config.portable && (
            <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-800">
              Portable
            </span>
          )}
        </button>

        <button
          type="button"
          id="settings-tab-drives"
          onClick={() => setActiveTab("drives")}
          className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            activeTab === "drives"
              ? "bg-neutral-800 text-emerald-300 shadow-xs border border-neutral-700/80"
              : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-850"
          }`}
        >
          <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
          <span>Drives & folders</span>
          <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-neutral-800 text-neutral-400">
            {drives.length + roots.length}
          </span>
        </button>

        <button
          type="button"
          id="settings-tab-tags"
          onClick={() => setActiveTab("tags")}
          className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            activeTab === "tags"
              ? "bg-neutral-800 text-emerald-300 shadow-xs border border-neutral-700/80"
              : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-850"
          }`}
        >
          <TagIcon className="w-3.5 h-3.5 text-emerald-400" />
          <span>Tags</span>
          <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-neutral-800 text-neutral-400">
            {tags.length}
          </span>
        </button>

        <button
          type="button"
          id="settings-tab-organizer"
          onClick={() => setActiveTab("organizer")}
          className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            activeTab === "organizer"
              ? "bg-neutral-800 text-emerald-300 shadow-xs border border-neutral-700/80"
              : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-850"
          }`}
        >
          <FolderTree className="w-3.5 h-3.5 text-emerald-400" />
          <span>Sort & trash</span>
        </button>

        <button
          type="button"
          id="settings-tab-archive"
          onClick={() => setActiveTab("archive")}
          className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            activeTab === "archive"
              ? "bg-neutral-800 text-emerald-300 shadow-xs border border-neutral-700/80"
              : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-850"
          }`}
        >
          <Archive className="w-3.5 h-3.5 text-emerald-400" />
          <span>Archives</span>
        </button>

        <button
          type="button"
          id="settings-tab-system"
          onClick={() => setActiveTab("system")}
          className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            activeTab === "system"
              ? "bg-neutral-800 text-emerald-300 shadow-xs border border-neutral-700/80"
              : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-850"
          }`}
        >
          <Sliders className="w-3.5 h-3.5 text-emerald-400" />
          <span>Preferences & history</span>
          {batches.filter((b) => !b.undone).length > 0 && (
            <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-amber-950 text-amber-300 border border-amber-800">
              {batches.filter((b) => !b.undone).length} undo
            </span>
          )}
        </button>

        <button
          type="button"
          id="settings-tab-all"
          onClick={() => setActiveTab("all")}
          className={`ml-auto flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            activeTab === "all"
              ? "bg-neutral-800 text-emerald-300 border border-neutral-700/80"
              : "text-neutral-400 hover:text-neutral-200"
          }`}
          title="Show all sections together"
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Show all</span>
        </button>
      </div>

      {/* ========================================================================= */}
      {/* SECTION: Local Storage Location & Portable USB Mode + Self-Exemption     */}
      {/* ========================================================================= */}
      {(activeTab === "storage" || activeTab === "all") && (
        <div className="space-y-6">
          <CatalogSecurityPanel />
          {/* 1. Local Storage Location & USB Portability */}
          <section id="section-local-storage" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800/80 pb-3">
              <div className="flex items-center gap-2">
                <Usb className="w-4 h-4 text-emerald-400" />
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-200">
                    Data folder & portable mode
                  </h3>
                  <p className="text-[11px] text-neutral-400">
                    Where Arkiv keeps its catalog, settings and thumbnails. Portable mode keeps everything next to the app, for running from a USB drive.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  id="btn-open-app-dir-header"
                  onClick={handleOpenAppDirectory}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-750 border border-neutral-700 text-xs font-medium text-neutral-200 hover:text-emerald-300 transition-colors cursor-pointer"
                  title="Click to open application directory in system file manager"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Open App Directory</span>
                  <ExternalLink className="w-3 h-3 text-neutral-400" />
                </button>

                {(config.portable || storageInfo?.isRemovableUsb) && (
                  <button
                    type="button"
                    onClick={eject}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-950/40 hover:bg-amber-900/40 border border-amber-800 text-xs font-medium text-amber-300 transition-colors cursor-pointer"
                    title="Safely flush SQLite WAL and eject USB drive"
                  >
                    <HardDrive className="w-3.5 h-3.5" />
                    <span>Safely Eject Drive</span>
                  </button>
                )}
              </div>
            </div>

            {/* Current Storage Diagnostics Strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-neutral-950/70 border border-neutral-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-neutral-400 uppercase tracking-wider">Active Storage Path</span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                    storageInfo?.storageWritable
                      ? "bg-emerald-950 text-emerald-400 border border-emerald-800"
                      : "bg-red-950 text-red-400 border border-red-800"
                  }`}>
                    {storageInfo?.storageWritable ? "Writable OK" : "Read-only"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenDirectory(storageInfo?.resolvedStoragePath || config.dataDir)}
                  className="w-full text-left font-mono text-xs text-neutral-200 hover:text-emerald-300 truncate font-semibold transition-colors cursor-pointer flex items-center justify-between gap-1 group"
                  title="Click to open active storage directory in file explorer"
                >
                  <span className="truncate">{storageInfo?.resolvedStoragePath || config.dataDir}</span>
                  <ExternalLink className="w-3 h-3 text-neutral-500 group-hover:text-emerald-400 shrink-0" />
                </button>
                <div className="flex items-center justify-between text-[11px] text-neutral-500 pt-0.5">
                  <span className="truncate">{storageInfo?.storageExists ? "Folder exists" : "Created automatically on first save"}</span>
                  <button
                    type="button"
                    onClick={() => handleOpenDirectory(storageInfo?.resolvedStoragePath || config.dataDir)}
                    className="text-neutral-400 hover:text-emerald-400 font-medium transition-colors cursor-pointer shrink-0 ml-1 flex items-center gap-0.5 text-[10px]"
                  >
                    <span>Open Folder</span>
                  </button>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-neutral-950/70 border border-neutral-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-neutral-400 uppercase tracking-wider">Storage Architecture</span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                    config.portable
                      ? "bg-emerald-950 text-emerald-400 border border-emerald-800"
                      : "bg-neutral-800 text-neutral-300 border border-neutral-700"
                  }`}>
                    {config.portable ? "Portable USB" : "Local Machine"}
                  </span>
                </div>
                <div className="text-xs text-neutral-200 font-semibold truncate">
                  {config.portable ? "Isolated on External Drive" : "Standard Application Directory"}
                </div>
                <div className="text-[11px] text-neutral-500">
                  {config.portable ? "Portable: data stays next to the app" : "Stored in this computer's app data folder"}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-neutral-950/70 border border-neutral-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-neutral-400 uppercase tracking-wider">Media Detection</span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                    storageInfo?.isRemovableUsb
                      ? "bg-emerald-950 text-emerald-400 border border-emerald-800"
                      : "bg-neutral-800 text-neutral-400 border border-neutral-700"
                  }`}>
                    {storageInfo?.isRemovableUsb ? "Removable USB" : "Fixed Disk"}
                  </span>
                </div>
                <div className="text-xs text-neutral-200 font-semibold truncate">
                  {storageInfo?.isRemovableUsb ? "USB Flash Drive / External SSD" : "Internal Hard Drive / SSD"}
                </div>
                <div className="text-[11px] text-neutral-500">
                  {storageEstimate ? `${formatBytes(storageEstimate.available)} free available` : "Ready for indexing"}
                </div>
              </div>
            </div>

            {/* Change Storage Location Form */}
            <div className="space-y-3 pt-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-neutral-200 flex items-center gap-1.5">
                  <FolderCog className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Choose a different data folder</span>
                </label>
              </div>

              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <div className="relative flex-1">
                  <input
                    type="text"
                    id="input-custom-storage-path"
                    value={customStoragePathInput}
                    onChange={(e) => setCustomStoragePathInput(e.target.value)}
                    placeholder="Enter folder path (e.g. data, E:\ArkivData, /Volumes/USB/ArkivData)..."
                    className="w-full px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-700 text-xs font-mono text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
                  />
                </div>

                <button
                  type="button"
                  id="btn-browse-storage-folder"
                  onClick={handlePickStorageFolderInteractive}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer shrink-0"
                  title="Browse folder from computer or USB drive"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Browse Folder on PC / USB</span>
                </button>

                <button
                  type="button"
                  id="btn-apply-storage-path"
                  disabled={isSavingStorage || !customStoragePathInput.trim()}
                  onClick={() => handleApplyStorageLocation()}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer shrink-0"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{isSavingStorage ? "Updating..." : "Apply Storage Path"}</span>
                </button>
              </div>

              {/* Quick Presets */}
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-neutral-400">
                <span className="text-neutral-500">Quick Presets:</span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomStoragePathInput("data");
                    handleApplyStorageLocation("data");
                  }}
                  className={`px-2 py-0.5 rounded border transition-colors cursor-pointer font-mono ${
                    config.dataDir === "data"
                      ? "bg-emerald-950/80 border-emerald-700 text-emerald-300"
                      : "bg-neutral-800/80 border-neutral-700 hover:bg-neutral-700 text-neutral-300"
                  }`}
                  title="Default folder inside application folder"
                >
                  Default (data)
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setCustomStoragePathInput("./arkiv-data");
                    handleApplyStorageLocation("./arkiv-data");
                  }}
                  className={`px-2 py-0.5 rounded border transition-colors cursor-pointer font-mono ${
                    config.dataDir === "./arkiv-data"
                      ? "bg-emerald-950/80 border-emerald-700 text-emerald-300"
                      : "bg-neutral-800/80 border-neutral-700 hover:bg-neutral-700 text-neutral-300"
                  }`}
                  title="Portable folder next to executable"
                >
                  Portable USB (./arkiv-data)
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setCustomStoragePathInput("D:/ArkivData");
                    handleApplyStorageLocation("D:/ArkivData");
                  }}
                  className="px-2 py-0.5 rounded bg-neutral-800/80 border border-neutral-700 hover:bg-neutral-700 text-neutral-300 font-mono transition-colors cursor-pointer"
                  title="External Windows drive"
                >
                  Windows Drive (D:/ArkivData)
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setCustomStoragePathInput("/Volumes/USB/ArkivData");
                    handleApplyStorageLocation("/Volumes/USB/ArkivData");
                  }}
                  className="px-2 py-0.5 rounded bg-neutral-800/80 border border-neutral-700 hover:bg-neutral-700 text-neutral-300 font-mono transition-colors cursor-pointer"
                  title="macOS / Linux External Drive"
                >
                  macOS/Linux (/Volumes/USB/ArkivData)
                </button>
              </div>
            </div>

            {/* Portable USB Mode Switch Card */}
            <div className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800/80 flex flex-wrap items-center justify-between gap-4 mt-2">
              <div className="space-y-1 max-w-xl">
                <div className="flex items-center gap-2">
                  <Usb className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-semibold text-neutral-100">
                    Portable mode
                  </span>
                  {config.portable && (
                    <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800 font-mono">
                      Active
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-neutral-400 leading-relaxed">
                  Settings (<code className="font-mono text-neutral-300">arkiv_config.json</code>), the catalog and thumbnails are kept in a <code className="font-mono text-neutral-300">data</code> folder next to the app. Unplug the USB drive and carry on on another computer; nothing is left behind on this one.
                </p>
              </div>

              <button
                type="button"
                id="toggle-portable-mode"
                onClick={handleTogglePortableMode}
                className={`w-12 h-6 rounded-full p-1 transition-colors cursor-pointer shrink-0 ${
                  config.portable ? "bg-emerald-600" : "bg-neutral-800 border border-neutral-700"
                }`}
                title={config.portable ? "Disable Portable Mode" : "Enable Portable Mode"}
              >
                <div
                  className={`w-4 h-4 rounded-full bg-white transition-transform ${
                    config.portable ? "translate-x-6" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
          </section>

          {/* 2. Home Directory Protection & Scan Exemption */}
          <section id="section-scan-exemption" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800/80 pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-200">
                    Folders skipped when scanning
                  </h3>
                  <p className="text-[11px] text-neutral-400">
                    Keep Arkiv's own files, and anything else you list here, out of the catalog when scanning a whole drive.
                  </p>
                </div>
              </div>

              <div>
                <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                  config.exemptSelfHomeDir !== false
                    ? "bg-emerald-950/80 border-emerald-700 text-emerald-300"
                    : "bg-amber-950/80 border-amber-700 text-amber-300"
                }`}>
                  {config.exemptSelfHomeDir !== false ? "PROTECTION ACTIVE" : "EXEMPTION DISABLED"}
                </span>
              </div>
            </div>

            {/* Master Exemption Toggle Card */}
            <div className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800/80 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1 max-w-xl">
                <div className="flex items-center gap-2">
                  <FolderLock className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-semibold text-neutral-100">
                    Skip Arkiv's own folders
                  </span>
                </div>
                <p className="text-[11px] text-neutral-400 leading-relaxed">
                  Recommended, especially on a USB drive: when you scan the whole drive (e.g. <code className="text-neutral-300 font-mono">E:\</code>), Arkiv skips its app folder, catalog and thumbnail cache instead of cataloging itself.
                </p>
              </div>

              <button
                type="button"
                id="toggle-exempt-self-home"
                onClick={handleToggleExemptSelfHomeDir}
                className={`w-12 h-6 rounded-full p-1 transition-colors cursor-pointer shrink-0 ${
                  config.exemptSelfHomeDir !== false ? "bg-emerald-600" : "bg-neutral-800 border border-neutral-700"
                }`}
                title={config.exemptSelfHomeDir !== false ? "Disable Home Dir Exemption" : "Enable Home Dir Exemption"}
              >
                <div
                  className={`w-4 h-4 rounded-full bg-white transition-transform ${
                    config.exemptSelfHomeDir !== false ? "translate-x-6" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            {/* Detected Home Dir Information Card */}
            <div className="p-3.5 rounded-lg bg-neutral-950/70 border border-neutral-800 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-neutral-300 font-medium">
                  <Folder className="w-3.5 h-3.5 text-emerald-400" />
                  <span>App folder (detected):</span>
                </div>
                <span className="text-[10px] text-neutral-500 font-mono">Auto-detected from runtime</span>
              </div>

              {/* Click to Open App Directory interactive container */}
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <button
                  type="button"
                  id="btn-click-open-app-dir"
                  onClick={handleOpenAppDirectory}
                  className="flex-1 min-w-0 flex items-center justify-between gap-3 p-2.5 rounded-lg bg-neutral-900 hover:bg-neutral-850 border border-neutral-800 hover:border-emerald-500/60 text-left transition-all cursor-pointer group shadow-inner"
                  title="Click to open this application directory in File Explorer / Finder / File Manager"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0 group-hover:scale-110 transition-transform" />
                    <span className="font-mono text-xs text-emerald-300 truncate font-semibold">
                      {storageInfo?.homeDir || "/app"}
                    </span>
                  </div>
                  <span className="flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-sans font-medium text-neutral-400 group-hover:text-emerald-300 bg-neutral-800 group-hover:bg-neutral-750 border border-neutral-700 shrink-0 transition-colors">
                    <span>Click to Open</span>
                    <ExternalLink className="w-3 h-3" />
                  </span>
                </button>

                <button
                  type="button"
                  id="btn-open-app-dir-action"
                  onClick={handleOpenAppDirectory}
                  className="flex items-center gap-1.5 px-3 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 border border-emerald-500/40 text-white font-medium text-xs transition-colors cursor-pointer shrink-0"
                  title="Open application directory directly"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Open Folder</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-neutral-400">
                <span>
                  Use a different app folder:
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={customHomeDirInput}
                    onChange={(e) => setCustomHomeDirInput(e.target.value)}
                    placeholder="Custom home path (optional)..."
                    className="px-2 py-1 rounded bg-neutral-900 border border-neutral-700 text-xs font-mono text-neutral-200 w-56 focus:outline-hidden"
                  />
                  <button
                    type="button"
                    onClick={handleSaveCustomHomeDir}
                    className="px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer"
                  >
                    Save
                  </button>
                  {config.customHomeDir && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomHomeDirInput("");
                        updateStorageLocation(config.dataDir, config.portable, null).then((r) => {
                          setConfigState(r.config);
                          setStorageInfo(r.storageInfo);
                        });
                      }}
                      className="px-2 py-1 rounded bg-red-950 text-red-300 hover:bg-red-900 text-xs font-medium cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Currently Active Exempted Paths List */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-neutral-300 flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Skipped when scanning:</span>
                </span>
                <span className="text-[11px] text-neutral-400 font-mono">
                  {storageInfo ? storageInfo.exemptedPaths.length : 0} items
                </span>
              </div>

              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {storageInfo?.exemptedPaths.map((exPath, idx) => {
                  const isAppHome = exPath === storageInfo.homeDir;
                  const isStorage = exPath === storageInfo.resolvedStoragePath || exPath === config.dataDir;
                  const isInternalCache = exPath === ".arkiv_thumbs" || exPath === ".arkiv_cache.json";
                  const isCustom = !isAppHome && !isStorage && !isInternalCache;

                  return (
                    <div
                      key={`ex-${idx}-${exPath}`}
                      className="flex items-center justify-between p-2 rounded-lg bg-neutral-950 border border-neutral-800 text-xs font-mono"
                    >
                      <div className="flex items-center gap-2 truncate flex-1 min-w-0">
                        <FolderLock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span className="truncate text-neutral-200">{exPath}</span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 ml-2">
                        {isAppHome && (
                          <button
                            type="button"
                            onClick={handleOpenAppDirectory}
                            className="flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border border-emerald-800 transition-colors cursor-pointer"
                            title="Click to open App Directory in system file manager"
                          >
                            <span>App Home</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </button>
                        )}
                        {isStorage && !isAppHome && (
                          <button
                            type="button"
                            onClick={() => handleOpenDirectory(storageInfo.resolvedStoragePath || config.dataDir)}
                            className="flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-blue-950 hover:bg-blue-900 text-blue-300 border border-blue-800 transition-colors cursor-pointer"
                            title="Click to open Storage Directory in system file manager"
                          >
                            <span>Active DB / Storage</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </button>
                        )}
                        {isInternalCache && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-950 text-purple-400 border border-purple-800">
                            Cache & Thumbs
                          </span>
                        )}
                        {isCustom && (
                          <>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-400 border border-neutral-700">
                              Custom Rule
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRemoveCustomExemption(exPath)}
                              className="p-1 rounded text-neutral-400 hover:text-red-400 hover:bg-neutral-800 cursor-pointer transition-colors"
                              title="Remove custom exemption"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Add Custom Exemption Input Form */}
            <form onSubmit={handleAddCustomExemption} className="space-y-2 pt-2 border-t border-neutral-800/80">
              <label className="text-xs font-medium text-neutral-300 block">
                Skip another folder or name
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  id="input-custom-exempt-path"
                  value={newCustomExemptInput}
                  onChange={(e) => setNewCustomExemptInput(e.target.value)}
                  placeholder="e.g. node_modules, .git, Temp, System Volume Information, or folder path..."
                  className="flex-1 px-3 py-1.5 rounded-lg bg-neutral-950 border border-neutral-700 text-xs font-mono text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
                />
                <button
                  type="submit"
                  id="btn-add-custom-exempt"
                  disabled={!newCustomExemptInput.trim()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 disabled:opacity-50 text-xs font-medium text-neutral-200 transition-colors cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Add Exemption</span>
                </button>
              </div>

              {/* Quick Preset Chips for Custom Exemptions */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-400 pt-0.5">
                <span className="text-neutral-500">Quick Add:</span>
                {["node_modules", ".git", "System Volume Information", "$Recycle.Bin", "Temp", "target"].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => {
                      if (!config.customExemptPaths?.includes(chip)) {
                        addCustomExemptPath(chip).then((r) => {
                          setConfigState(r.config);
                          setStorageInfo(r.storageInfo);
                        });
                      }
                    }}
                    className="px-2 py-0.5 rounded bg-neutral-800/70 hover:bg-neutral-700 border border-neutral-700 text-neutral-300 font-mono cursor-pointer transition-colors"
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            </form>
          </section>
        </div>
      )}

      {(activeTab === "drives" || activeTab === "all") && (
        <>
          <section id="section-drives-mount" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800/80 pb-3">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-200">
                Drives
              </h3>
              <p className="text-[11px] text-neutral-400">
                Internal disks, external SSDs and USB sticks whose files you want in the catalog.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              id="btn-pick-real-drive"
              disabled={isScanningDrives}
              onClick={handlePickRealDriveFolder}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer shadow-xs disabled:opacity-50"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Browse Folder/Drive from PC</span>
            </button>
            <button
              type="button"
              id="btn-scan-system-drives"
              disabled={isScanningDrives}
              onClick={handleScanDrives}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isScanningDrives ? "animate-spin" : ""}`} />
              <span>{isScanningDrives ? "Detecting..." : "Detect Connected Drives"}</span>
            </button>
          </div>
        </div>

        {/* Operational Guidance Card */}
        <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800/80 text-[11px] space-y-1.5 text-neutral-400 leading-relaxed">
          <div className="flex items-center gap-1.5 text-neutral-200 font-medium">
            <Info className="w-3.5 h-3.5 text-emerald-400" />
            <span>How to add a drive:</span>
          </div>
          <p>
            1. Click <span className="text-emerald-400 font-medium">Browse Folder/Drive from PC</span> and pick a drive or folder (a USB stick, an external SSD or a folder on this computer).
          </p>
          <p>
            2. Or type its path (for example <code className="text-neutral-300 font-mono">D:\</code>, <code className="text-neutral-300 font-mono">/Volumes/SSD</code>, <code className="text-neutral-300 font-mono">/mnt/storage</code>) and click <span className="text-neutral-200 font-medium">Mount Drive</span>.
          </p>
          <p>
            3. When the drive appears in the list, click <span className="text-emerald-400 font-medium">+ Add as Catalog Root</span> to scan its files.
          </p>
        </div>

        {/* Drives List */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-medium text-neutral-300">
            <span>Connected Storage Volumes ({drives.length})</span>
            {storageEstimate && (
              <span className="text-[11px] text-neutral-400 font-mono">
                Device Storage: {formatBytes(storageEstimate.available)} available / {formatBytes(storageEstimate.quota)} total
              </span>
            )}
          </div>

          {drives.length === 0 ? (
            <div className="p-6 rounded-xl bg-neutral-950/50 border border-neutral-800/80 text-center space-y-3">
              <div className="w-10 h-10 rounded-full bg-neutral-800/80 flex items-center justify-center mx-auto text-neutral-400">
                <HardDrive className="w-5 h-5 text-neutral-500" />
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium text-neutral-200">No drives added yet</p>
                <p className="text-[11px] text-neutral-400 max-w-md mx-auto">
                  Pick a drive or folder on this computer to start cataloging its files.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handlePickRealDriveFolder}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Browse for a folder or drive</span>
                </button>
                <button
                  type="button"
                  onClick={handleScanDrives}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-300 text-xs font-medium cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Detect System Drives</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {drives.map((d) => {
                const isRootTracked = roots.some(
                  (r) => r.relPath === d.mountPath || (d.mountPath && r.relPath.startsWith(d.mountPath))
                );

                return (
                  <div
                    key={d.id}
                    className="p-3.5 rounded-xl bg-neutral-900 border border-neutral-800 space-y-2.5 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 truncate">
                          <HardDrive className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span className="font-semibold text-xs text-neutral-100 truncate">
                            {d.label || "Storage Volume"}
                          </span>
                        </div>
                        <span className="text-[10px] font-mono bg-emerald-950/80 text-emerald-300 border border-emerald-800 px-1.5 py-0.5 rounded">
                          Connected
                        </span>
                      </div>

                      <div className="font-mono text-[11px] text-neutral-400 mt-1 truncate">
                        Mount Path: <span className="text-neutral-200">{d.mountPath || "/"}</span>
                      </div>

                      {/* Storage Bar */}
                      {d.totalBytes ? (
                        <div className="mt-2 space-y-1">
                          <div className="flex justify-between text-[10px] text-neutral-400 font-mono">
                            <span>
                              {formatBytes(d.availableBytes || 0)} available
                            </span>
                            <span>{formatBytes(d.totalBytes)}</span>
                          </div>
                          <div className="w-full h-1.5 rounded-full bg-neutral-800 overflow-hidden">
                            <div
                              className="h-full bg-emerald-500 rounded-full"
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.max(
                                    5,
                                    100 -
                                      Math.round(
                                        ((d.availableBytes || 0) / d.totalBytes) * 100
                                      )
                                  )
                                )}%`,
                              }}
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-800/80">
                      <button
                        type="button"
                        onClick={() => handleAddDriveAsRoot(d.mountPath || "/")}
                        className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                          isRootTracked
                            ? "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                            : "bg-emerald-600/90 hover:bg-emerald-500 text-white"
                        }`}
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        <span>{isRootTracked ? "Already in Catalog" : "+ Add as Catalog Root"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleUnmountDrive(d.id)}
                        className="text-neutral-400 hover:text-red-400 p-1 rounded hover:bg-neutral-800 text-xs transition-colors cursor-pointer"
                        title="Unmount volume"
                      >
                        Eject
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Real Drive & Directory Mount Center (Replaces Mock UI) */}
        <div className="pt-3 border-t border-neutral-800/80 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Real PC Folder / External Drive Picker */}
            <div className="p-3.5 rounded-xl bg-neutral-950/70 border border-neutral-800 space-y-2 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2 text-xs font-medium text-neutral-200">
                  <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Browse & Mount Real Folder or Drive from PC</span>
                </div>
                <p className="text-[11px] text-neutral-400 mt-1 leading-relaxed">
                  Pick a drive or folder on this computer (internal disk, USB stick, external SSD) and its files are cataloged right away.
                </p>
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={handlePickRealDriveFolder}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  <HardDriveDownload className="w-4 h-4" />
                  <span>Browse for a folder or drive</span>
                </button>
              </div>
            </div>

            {/* Real Device Storage & Quota Metrics */}
            <div className="p-3.5 rounded-xl bg-neutral-950/70 border border-neutral-800 space-y-2 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-medium text-neutral-200">
                    <Database className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Space on this device</span>
                  </div>
                  <span className="text-[10px] font-mono text-emerald-400 bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-800/80">
                    Hardware API Active
                  </span>
                </div>
                <div className="mt-2 space-y-1.5 font-mono text-[11px]">
                  <div className="flex justify-between text-neutral-400">
                    <span>Available Free:</span>
                    <span className="text-emerald-300 font-semibold">
                      {storageEstimate ? formatBytes(storageEstimate.available) : "Checking..."}
                    </span>
                  </div>
                  <div className="flex justify-between text-neutral-400">
                    <span>Used Space:</span>
                    <span className="text-neutral-300">
                      {storageEstimate ? formatBytes(storageEstimate.usage) : "Checking..."}
                    </span>
                  </div>
                  <div className="flex justify-between text-neutral-400">
                    <span>Total Quota:</span>
                    <span className="text-neutral-300">
                      {storageEstimate ? formatBytes(storageEstimate.quota) : "Checking..."}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1 border-t border-neutral-800/60">
                <button
                  type="button"
                  onClick={handleExportDatabase}
                  className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium transition-colors cursor-pointer"
                  title="Export catalog database as JSON backup"
                >
                  <Download className="w-3.5 h-3.5 text-neutral-400" />
                  <span>Export DB Backup</span>
                </button>
                <button
                  type="button"
                  onClick={() => dbImportInputRef.current?.click()}
                  className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium transition-colors cursor-pointer"
                  title="Import catalog database from JSON backup"
                >
                  <Upload className="w-3.5 h-3.5 text-neutral-400" />
                  <span>Import DB Backup</span>
                </button>
              </div>
            </div>
          </div>

          {/* Direct OS Mount Path Form */}
          <div className="p-3 rounded-lg bg-neutral-950/40 border border-neutral-800/70 space-y-2">
            <div className="text-xs font-medium text-neutral-300 flex items-center gap-1.5">
              <Usb className="w-3.5 h-3.5 text-neutral-400" />
              <span>Or type a drive path:</span>
            </div>
            <form onSubmit={handleMountCustomDrive} className="flex flex-wrap gap-2 items-center">
              <input
                type="text"
                id="input-custom-mount-path"
                value={customMountPath}
                onChange={(e) => setCustomMountPath(e.target.value)}
                placeholder="OS Path (e.g. D:\Photos, E:\, /mnt/usb, /Volumes/Storage)"
                className="flex-1 min-w-56 px-3 py-1.5 text-xs rounded bg-neutral-800 border border-neutral-700 text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500 font-mono"
              />
              <input
                type="text"
                id="input-custom-mount-label"
                value={customMountLabel}
                onChange={(e) => setCustomMountLabel(e.target.value)}
                placeholder="Volume Label (Optional, e.g. Backup Drive)"
                className="w-48 px-3 py-1.5 text-xs rounded bg-neutral-800 border border-neutral-700 text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
              />
              <button
                type="submit"
                id="btn-mount-custom-drive"
                disabled={isMounting || !customMountPath.trim()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer"
              >
                <Usb className="w-3.5 h-3.5" />
                <span>{isMounting ? "Mounting..." : "+ Mount Path"}</span>
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* Cataloged Root Folders */}
      <section id="section-catalog-roots" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-300">
              Cataloged folders
            </h3>
            <p className="text-[11px] text-neutral-400">
              Folders Arkiv scans, checks for changes and searches for duplicates.
            </p>
          </div>
        </div>

        <form onSubmit={handleAddRoot} className="flex flex-wrap gap-2">
          <input
            type="text"
            value={newRootPath}
            onChange={(e) => setNewRootPath(e.target.value)}
            placeholder="/path/to/folder or relative path (e.g. data/photos)"
            className="flex-1 min-w-56 px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
          />
          <button
            type="button"
            onClick={handlePickRealRootFolder}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>Browse Folder on PC</span>
          </button>
          <button
            type="submit"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white transition-colors cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>Add Root</span>
          </button>
        </form>

        <div className="divide-y divide-neutral-800/80 font-mono text-xs">
          {roots.length === 0 ? (
            <div className="py-4 text-center text-xs text-neutral-500 font-sans">
              No folders yet. Add one from a drive above, or type a folder path.
            </div>
          ) : (
            roots.map((r) => (
              <div key={r.id} className="py-2.5 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-neutral-200 flex items-center gap-2">
                    <span>{r.alias || r.relPath}</span>
                    {r.mounted ? (
                      <span className="text-[10px] text-emerald-400 font-mono bg-emerald-950/60 px-1.5 rounded">
                        mounted
                      </span>
                    ) : (
                      <span className="text-[10px] text-neutral-500 font-mono bg-neutral-800 px-1.5 rounded">
                        offline
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-neutral-500">{r.relPath}</div>
                  {scanMessage[r.id] && (
                    <div className="mt-1 text-[11px] text-emerald-400 font-sans">
                      {scanMessage[r.id]}
                    </div>
                  )}
                  {rootScanProgress[r.id] && (
                    <div className="mt-2 p-2 rounded bg-neutral-900 border border-neutral-800 text-[11px] space-y-1.5 font-sans">
                      <div className="flex items-center justify-between text-neutral-300">
                        <span className="capitalize font-medium text-emerald-400">
                          {rootScanProgress[r.id]?.phase}...
                        </span>
                        <span className="font-mono text-[10px] text-neutral-400">
                          {rootScanProgress[r.id]?.done} / {rootScanProgress[r.id]?.total} files (
                          {formatBytes(rootScanProgress[r.id]?.bytesDone || 0)})
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-neutral-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-150"
                          style={{
                            width: `${
                              rootScanProgress[r.id]?.total
                                ? Math.round(
                                    ((rootScanProgress[r.id]?.done || 0) /
                                      Math.max(1, rootScanProgress[r.id]!.total)) *
                                      100
                                  )
                                : 100
                            }%`,
                          }}
                        />
                      </div>
                      <div className="text-[10px] text-neutral-500 truncate font-mono">
                        {rootScanProgress[r.id]?.current}
                      </div>
                    </div>
                  )}
                  {verifyStatus[r.id] && (
                    <div className="mt-1.5 font-mono text-[11px]">
                      {typeof verifyStatus[r.id] === "string" ? (
                        <span className="text-neutral-400">{verifyStatus[r.id] as string}</span>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="bg-neutral-800 text-neutral-300 px-2 py-0.5 rounded border border-neutral-700">
                            Checked: {(verifyStatus[r.id] as VerifyReport).checked}
                          </span>
                          <span className="bg-emerald-950/80 text-emerald-300 px-2 py-0.5 rounded border border-emerald-800">
                            OK: {(verifyStatus[r.id] as VerifyReport).ok}
                          </span>
                          {(verifyStatus[r.id] as VerifyReport).changed > 0 && (
                            <span className="bg-amber-950/80 text-amber-300 px-2 py-0.5 rounded border border-amber-800">
                              Changed: {(verifyStatus[r.id] as VerifyReport).changed}
                            </span>
                          )}
                          {(verifyStatus[r.id] as VerifyReport).missing > 0 && (
                            <span className="bg-red-950/80 text-red-300 px-2 py-0.5 rounded border border-red-800">
                              Missing: {(verifyStatus[r.id] as VerifyReport).missing}
                            </span>
                          )}
                          {(verifyStatus[r.id] as VerifyReport).unreadable > 0 && (
                            <span className="bg-rose-950/80 text-rose-300 px-2 py-0.5 rounded border border-rose-800">
                              Unreadable: {(verifyStatus[r.id] as VerifyReport).unreadable}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleStartScanRoot(r.id)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs text-emerald-400 font-sans cursor-pointer"
                    title="Scan files in root now"
                  >
                    <Play className="w-3 h-3" />
                    <span>Scan Now</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleVerifyRoot(r.id)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs text-neutral-300 font-sans cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Verify</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRemoveRoot(r.id)}
                    className="p-1 rounded text-neutral-400 hover:text-red-400 hover:bg-neutral-800 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
        </>
      )}

      {/* Tags & Categories Manager */}
      {(activeTab === "tags" || activeTab === "all") && (
      <section id="section-tags-manager" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">
        <div className="flex items-center justify-between border-b border-neutral-800/80 pb-3">
          <div className="flex items-center gap-2">
            <TagIcon className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-200">
                Categorized Tags Manager
              </h3>
              <p className="text-[11px] text-neutral-400">
                Organize tags into categories (e.g. &ldquo;&rdquo; for Work/Personal/Archive, &ldquo;Artists&rdquo; for photo collections, Projects, Clients)
              </p>
            </div>
          </div>

          <button
            type="button"
            id="btn-open-full-tag-manager"
            onClick={() => setTagManagerModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>Full Tag Console</span>
          </button>
        </div>

        {/* Add Tag Form */}
        <form onSubmit={handleCreateTag} className="flex flex-wrap gap-2.5 items-center p-3 bg-neutral-900/80 rounded-lg border border-neutral-800">
          <div className="flex-1 min-w-44">
            <input
              type="text"
              id="settings-input-tag-name"
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder="Tag name (e.g. Claude Monet, Work, Urgent)..."
              className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
            />
          </div>

          <div className="w-44">
            <input
              type="text"
              list="settings-category-options"
              value={newTagCategory}
              onChange={(e) => setNewTagCategory(e.target.value)}
              placeholder="Category (e.g. Artists)..."
              className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
            />
            <datalist id="settings-category-options">
              <option value="">General (Work, Personal, Archive)</option>
              <option value="Artists">Artists</option>
              <option value="Projects">Projects</option>
              <option value="Clients">Clients</option>
              <option value="Locations">Locations</option>
            </datalist>
          </div>

          <div className="flex items-center gap-1">
            <input
              type="color"
              value={newTagColor}
              onChange={(e) => setNewTagColor(e.target.value)}
              className="w-8 h-8 rounded bg-neutral-800 border border-neutral-700 cursor-pointer p-0.5"
              title="Tag Color"
            />
          </div>

          <button
            type="submit"
            id="settings-btn-create-tag"
            disabled={!newTagName.trim()}
            className="flex items-center gap-1 px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Tag</span>
          </button>
        </form>

        {/* Category Filter Pills & Search */}
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 overflow-x-auto text-[11px] pb-1">
              {Array.from(
                new Set([
                  "ALL",
                  "",
                  ...customCategories,
                  ...tags.map((t) => (t.category || "").trim()).filter(Boolean),
                ])
              ).map((cat) => {
                const isActive = activeTagCategory === cat;
                const label = cat === "ALL" ? "All Tags" : cat === "" ? "General" : cat;
                const count =
                  cat === "ALL"
                    ? tags.length
                    : tags.filter((t) => (t.category || "").trim() === cat).length;

                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setActiveTagCategory(cat)}
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                      isActive
                        ? "bg-emerald-950 text-emerald-300 border border-emerald-800"
                        : "bg-neutral-800 text-neutral-400 hover:text-neutral-200 border border-transparent"
                    }`}
                  >
                    <span>{label}</span>
                    <span className="text-[10px] font-mono opacity-80">({count})</span>
                    {cat !== "ALL" && cat !== "" && (
                      count > 0 ? (
                        <span title={`"${cat}" has ${count} tag${count === 1 ? "" : "s"}; delete or move them first`} className="inline-flex items-center">
                          <Lock className="w-2.5 h-2.5 text-neutral-500 shrink-0" />
                        </span>
                      ) : (
                        <span
                          title={`Delete category "${cat}" (it has no tags)`}
                          className="inline-flex items-center hover:opacity-100 opacity-75"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteCategoryInSettings(cat);
                          }}
                        >
                          <Trash2 className="w-2.5 h-2.5 text-red-400 hover:text-red-300 shrink-0 cursor-pointer" />
                        </span>
                      )
                    )}
                  </button>
                );
              })}
            </div>

            <div className="relative w-48">
              <Search className="w-3 h-3 text-neutral-500 absolute left-2.5 top-2 pointer-events-none" />
              <input
                type="text"
                value={tagSearchQuery}
                onChange={(e) => setTagSearchQuery(e.target.value)}
                placeholder="Search tags..."
                className="w-full pl-7 pr-6 py-1 text-xs rounded bg-neutral-800 border border-neutral-700 text-neutral-100 placeholder-neutral-500 focus:outline-hidden"
              />
              {tagSearchQuery && (
                <button
                  type="button"
                  onClick={() => setTagSearchQuery("")}
                  className="absolute right-2 top-1.5 text-neutral-400 hover:text-neutral-200"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* Active Category Status & Delete Action */}
          {activeTagCategory !== "ALL" && activeTagCategory !== "" && (
            <div className="flex flex-wrap items-center justify-between gap-3 p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-neutral-300 font-medium">
                  Category: <span className="text-emerald-400 font-semibold">"{activeTagCategory}"</span>
                </span>
                <span className="text-[11px] text-neutral-400">
                  ({tags.filter((t) => (t.category || "").trim() === activeTagCategory).length} tags)
                </span>
              </div>

              <div>
                {tags.filter((t) => (t.category || "").trim() === activeTagCategory).length > 0 ? (
                  <div
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-amber-950/40 border border-amber-800/60 text-amber-300 text-[11px]"
                    title="Delete or move this category's tags first"
                  >
                    <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>
                      Move or delete its {tags.filter((t) => (t.category || "").trim() === activeTagCategory).length} tags before deleting the category
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleDeleteCategoryInSettings(activeTagCategory)}
                    className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-red-950/60 hover:bg-red-900 border border-red-800 text-red-300 text-xs font-medium cursor-pointer transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete category "{activeTagCategory}"</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Tag Cards Display */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 pt-1 max-h-80 overflow-y-auto pr-1">
          {tags
            .filter((t) => {
              if (activeTagCategory !== "ALL") {
                const c = (t.category || "").trim();
                if (c !== activeTagCategory) return false;
              }
              if (tagSearchQuery.trim()) {
                const q = tagSearchQuery.toLowerCase();
                const matchName = t.name.toLowerCase().includes(q);
                const matchCat = (t.category || "General").toLowerCase().includes(q);
                if (!matchName && !matchCat) return false;
              }
              return true;
            })
            .map((t) => {
              const isEditing = editingTagId === t.id;

              if (isEditing) {
                return (
                  <div
                    key={t.id}
                    className="p-2.5 rounded-lg bg-neutral-800 border border-emerald-500/80 space-y-2 col-span-1 sm:col-span-2"
                  >
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={editTagName}
                        onChange={(e) => setEditTagName(e.target.value)}
                        className="flex-1 px-2 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100"
                        placeholder="Tag name"
                      />
                      <input
                        type="text"
                        list="settings-category-options"
                        value={editTagCategory}
                        onChange={(e) => setEditTagCategory(e.target.value)}
                        className="w-32 px-2 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100"
                        placeholder="Category"
                      />
                      <input
                        type="color"
                        value={editTagColor}
                        onChange={(e) => setEditTagColor(e.target.value)}
                        className="w-7 h-7 rounded bg-neutral-900 border border-neutral-700 cursor-pointer p-0.5"
                      />
                    </div>
                    <div className="flex justify-end gap-1.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setEditingTagId(null)}
                        className="px-2 py-0.5 rounded text-neutral-400 hover:text-neutral-200"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveInlineEdit(t.id)}
                        className="px-2.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={t.id}
                  className="flex items-center justify-between p-2 rounded-lg bg-neutral-800/80 hover:bg-neutral-800 border border-neutral-700/80 text-xs font-medium text-neutral-200 group transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1 truncate">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0 shadow-xs"
                      style={{ backgroundColor: t.color || "#10b981" }}
                    />
                    <div className="truncate">
                      <div className="font-medium text-neutral-100 truncate">{t.name}</div>
                      <div className="text-[10px] text-neutral-400 font-normal truncate">
                        {t.category ? t.category : "General"}
                        {t.count !== undefined ? ` • ${t.count} files` : ""}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTagId(t.id);
                        setEditTagName(t.name);
                        setEditTagCategory(t.category || "");
                        setEditTagColor(t.color || "#10b981");
                      }}
                      title="Edit tag"
                      className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-700"
                    >
                      <Edit2 className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteTag(t.id)}
                      title="Delete tag"
                      className="p-1 rounded text-neutral-400 hover:text-red-400 hover:bg-neutral-700"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
        </div>
      </section>
      )}

      {/* Archive Operations: Create & Extract */}
      {(activeTab === "archive" || activeTab === "all") && (
      <section id="section-archive-engine" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-5">
        <div className="flex items-center justify-between border-b border-neutral-800/80 pb-3">
          <div className="flex items-center gap-2">
            <Archive className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-200">
                Encrypted archives (.arkiv)
              </h3>
              <p className="text-[11px] text-neutral-400">
                ARKIV1 container · tar + zstd level 10 + AES-256-GCM authenticated chunks · Argon2id key derivation
              </p>
            </div>
          </div>
        </div>

        {/* Operational Guidance Card for Archive */}
        <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800/80 text-[11px] space-y-1.5 text-neutral-400 leading-relaxed">
          <div className="flex items-center gap-1.5 text-neutral-200 font-medium">
            <Info className="w-3.5 h-3.5 text-emerald-400" />
            <span>How archives work:</span>
          </div>
          <p>
            • <strong className="text-neutral-300">Create:</strong> choose the files, where to save the archive (e.g. <code className="text-neutral-300 font-mono">data/backup.arkiv</code>) and a password. Without a password the archive is compressed but not encrypted.
          </p>
          <p>
            • <strong className="text-neutral-300">Extract:</strong> give the <code className="text-neutral-300 font-mono">.arkiv</code> file, the folder to extract into, and its password.
          </p>
        </div>

        {/* Create Archive */}
        <div className="space-y-3">
          <div className="text-xs font-medium text-neutral-200 flex items-center justify-between">
            <span>1. Create an archive</span>
            <span className="text-[10px] text-neutral-500 font-mono">Stream: tar → zstd → AES-256-GCM</span>
          </div>

          {/* Real File Selection Mode */}
          <div className="flex items-center justify-between text-xs bg-neutral-950/60 p-2 rounded-lg border border-neutral-800">
            <span className="text-neutral-300 font-medium">Files to include:</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setArchiveSelectionMode("all")}
                className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
                  archiveSelectionMode === "all"
                    ? "bg-emerald-600 text-white font-medium"
                    : "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                }`}
              >
                All Catalog Files ({catalogFiles.length})
              </button>
              <button
                type="button"
                onClick={() => setArchiveSelectionMode("selected")}
                className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
                  archiveSelectionMode === "selected"
                    ? "bg-emerald-600 text-white font-medium"
                    : "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                }`}
              >
                Select Files ({selectedArchiveFileIds.length})
              </button>
            </div>
          </div>

          {archiveSelectionMode === "selected" && (
            <div className="p-2.5 rounded-lg bg-neutral-950/60 border border-neutral-800 max-h-40 overflow-y-auto space-y-1.5">
              {catalogFiles.length === 0 ? (
                <p className="text-xs text-neutral-500 text-center py-2">
                  No cataloged files yet. Add and scan a folder first.
                </p>
              ) : (
                catalogFiles.map((f) => {
                  const isChecked = selectedArchiveFileIds.includes(f.id);
                  return (
                    <label
                      key={f.id}
                      className="flex items-center gap-2 text-xs text-neutral-300 hover:bg-neutral-850 p-1 rounded cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => {
                          setSelectedArchiveFileIds((prev) =>
                            isChecked ? prev.filter((id) => id !== f.id) : [...prev, f.id]
                          );
                        }}
                        className="rounded border-neutral-700 text-emerald-600 focus:ring-0"
                      />
                      <span className="truncate flex-1 font-mono text-[11px]">{f.relPath}</span>
                      <span className="text-[10px] text-neutral-500 font-mono">{formatBytes(f.size)}</span>
                    </label>
                  );
                })
              )}
            </div>
          )}

          <form onSubmit={handleCreateArchive} className="space-y-2">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] text-neutral-400 block mb-1">Save archive as</label>
                <input
                  type="text"
                  value={createOutPath}
                  onChange={(e) => setCreateOutPath(e.target.value)}
                  placeholder="Output path (e.g. data/archives/backup.arkiv)"
                  className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] text-neutral-400 block mb-1">Password (optional)</label>
                <input
                  type="password"
                  value={createPassword}
                  onChange={(e) => setCreatePassword(e.target.value)}
                  placeholder="Encryption password (optional)"
                  className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-neutral-400">
                {archiveSelectionMode === "all"
                  ? `All ${catalogFiles.length} cataloged files will be archived`
                  : `${selectedArchiveFileIds.length} files selected`}
              </span>
              <button
                type="submit"
                id="btn-create-archive"
                disabled={isCreatingArchive || !createOutPath.trim() || (archiveSelectionMode === "selected" && selectedArchiveFileIds.length === 0)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>{isCreatingArchive ? "Compressing & Encrypting..." : "Create Archive"}</span>
              </button>
            </div>
          </form>

          {createArchiveResult && (
            <div className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs text-neutral-300 font-mono">
              {createArchiveResult}
            </div>
          )}
        </div>

        {/* Extract Archive */}
        <div className="space-y-3 pt-3 border-t border-neutral-800/80">
          <div className="text-xs font-medium text-neutral-200 flex items-center justify-between">
            <span>2. Extract an archive</span>
            <span className="text-[10px] text-neutral-500 font-mono">Atomic write to &lt;dest&gt;.tmp</span>
          </div>
          <form onSubmit={handleExtractArchive} className="space-y-2">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <div>
                <label className="text-[11px] text-neutral-400 block mb-1">Archive file (.arkiv)</label>
                <input
                  type="text"
                  value={archivePath}
                  onChange={(e) => setArchivePath(e.target.value)}
                  placeholder="Archive path (e.g. data/backup.arkiv)"
                  className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] text-neutral-400 block mb-1">Extract into folder</label>
                <input
                  type="text"
                  value={extractDest}
                  onChange={(e) => setExtractDest(e.target.value)}
                  placeholder="Destination directory"
                  className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] text-neutral-400 block mb-1">Password</label>
                <input
                  type="password"
                  value={extractPassword}
                  onChange={(e) => setExtractPassword(e.target.value)}
                  placeholder="Decryption password"
                  className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
                />
              </div>
            </div>

            {/* Quick Helpers */}
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-400 pt-1">
              <span>Quick fill:</span>
              <button
                type="button"
                onClick={() => setArchivePath(createOutPath || "data/archives/backup.arkiv")}
                className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-mono cursor-pointer"
              >
                Use Latest Output Archive
              </button>
              <button
                type="button"
                onClick={() => setExtractDest("data/extracted")}
                className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-mono cursor-pointer"
              >
                + data/extracted
              </button>
            </div>

            <div className="flex items-center justify-between pt-1">
              <button
                type="submit"
                id="btn-extract-archive"
                disabled={isExtractingArchive || !archivePath.trim() || !extractDest.trim()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 disabled:opacity-50 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5 text-neutral-400" />
                <span>{isExtractingArchive ? "Decrypting & Extracting..." : "Extract Archive"}</span>
              </button>
            </div>
          </form>

          {extractArchiveResult && (
            <div className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs text-neutral-300 font-mono">
              {extractArchiveResult}
            </div>
          )}
        </div>
      </section>
      )}

      {/* Organize Panel */}
      {(activeTab === "organizer" || activeTab === "all") && (
      <section id="panel-organize" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">
        <div className="flex items-center justify-between border-b border-neutral-800/80 pb-3">
          <div className="flex items-center gap-2">
            <FolderTree className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-200">
                Sort files into folders
              </h3>
              <p className="text-[11px] text-neutral-400">
                Move files into folders by type, date or extension. You see a preview first; nothing moves until you confirm.
              </p>
            </div>
          </div>
          <span className="text-[10px] font-mono bg-neutral-800 text-neutral-400 px-2 py-0.5 rounded border border-neutral-700">
            Atomic Batch OpLog
          </span>
        </div>

        {/* Operational Guidance Card for Organizer */}
        <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800/80 text-[11px] space-y-1.5 text-neutral-400 leading-relaxed">
          <div className="flex items-center gap-1.5 text-neutral-200 font-medium">
            <Info className="w-3.5 h-3.5 text-emerald-400" />
            <span>How it works:</span>
          </div>
          <p>
            1. Choose how to sort: <strong className="text-neutral-300">By kind</strong> (Images, Documents, Videos…), <strong className="text-neutral-300">By date</strong> (one folder per month, YYYY-MM) or <strong className="text-neutral-300">By extension</strong> (.jpg, .pdf…).
          </p>
          <p>
            2. Choose the folder to sort into (e.g. <code className="text-neutral-300 font-mono">data/organized</code>).
          </p>
          <p>
            3. Click <span className="text-emerald-400 font-medium">Plan (Dry-Run Preview)</span> to see where every file would go. <em>Nothing is moved yet.</em>
          </p>
          <p>
            4. If it looks right, click <span className="text-emerald-400 font-medium">Apply Organization</span>. You can undo it from the history below.
          </p>
        </div>

        {/* Mode Selector */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-neutral-300">
            Sort by
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <button
              type="button"
              id="btn-mode-bykind"
              onClick={() => {
                setOrganizeMode("ByKind");
                setOrganizePlan(null);
              }}
              className={`flex flex-col items-center justify-center p-2.5 rounded-lg border text-center transition-colors cursor-pointer ${
                organizeMode === "ByKind"
                  ? "bg-emerald-950/40 border-emerald-600 text-emerald-300"
                  : "bg-neutral-800/60 border-neutral-700/80 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium text-xs">
                <Layers className="w-3.5 h-3.5" />
                <span>ByKind</span>
              </div>
              <span className="text-[10px] text-neutral-500 mt-0.5">Images, Docs, Audio...</span>
            </button>

            <button
              type="button"
              id="btn-mode-bydate"
              onClick={() => {
                setOrganizeMode("ByDate");
                setOrganizePlan(null);
              }}
              className={`flex flex-col items-center justify-center p-2.5 rounded-lg border text-center transition-colors cursor-pointer ${
                organizeMode === "ByDate"
                  ? "bg-emerald-950/40 border-emerald-600 text-emerald-300"
                  : "bg-neutral-800/60 border-neutral-700/80 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium text-xs">
                <Calendar className="w-3.5 h-3.5" />
                <span>ByDate</span>
              </div>
              <span className="text-[10px] text-neutral-500 mt-0.5">Year-Month (YYYY-MM)</span>
            </button>

            <button
              type="button"
              id="btn-mode-byext"
              onClick={() => {
                setOrganizeMode("ByExt");
                setOrganizePlan(null);
              }}
              className={`flex flex-col items-center justify-center p-2.5 rounded-lg border text-center transition-colors cursor-pointer ${
                organizeMode === "ByExt"
                  ? "bg-emerald-950/40 border-emerald-600 text-emerald-300"
                  : "bg-neutral-800/60 border-neutral-700/80 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium text-xs">
                <FileType className="w-3.5 h-3.5" />
                <span>ByExt</span>
              </div>
              <span className="text-[10px] text-neutral-500 mt-0.5">Extension (.jpg, .pdf)</span>
            </button>

            <button
              type="button"
              id="btn-mode-bysize"
              onClick={() => {
                setOrganizeMode("BySize");
                setOrganizePlan(null);
              }}
              className={`flex flex-col items-center justify-center p-2.5 rounded-lg border text-center transition-colors cursor-pointer ${
                organizeMode === "BySize"
                  ? "bg-emerald-950/40 border-emerald-600 text-emerald-300"
                  : "bg-neutral-800/60 border-neutral-700/80 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium text-xs">
                <Sliders className="w-3.5 h-3.5" />
                <span>BySize</span>
              </div>
              <span className="text-[10px] text-neutral-500 mt-0.5">Size Tiers (&lt;1MB, 50MB...)</span>
            </button>
          </div>
        </div>

        {/* Real File Selection for Organization */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-neutral-300">Files to sort:</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setOrganizeSelectionMode("all")}
                className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
                  organizeSelectionMode === "all"
                    ? "bg-emerald-600 text-white font-medium"
                    : "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                }`}
              >
                All Files ({catalogFiles.length})
              </button>
              <button
                type="button"
                onClick={() => setOrganizeSelectionMode("selected")}
                className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
                  organizeSelectionMode === "selected"
                    ? "bg-emerald-600 text-white font-medium"
                    : "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                }`}
              >
                Select Files ({selectedOrganizeFileIds.length})
              </button>
            </div>
          </div>

          {organizeSelectionMode === "selected" && (
            <div className="p-2.5 rounded-lg bg-neutral-950/60 border border-neutral-800 max-h-40 overflow-y-auto space-y-1.5">
              {catalogFiles.length === 0 ? (
                <p className="text-xs text-neutral-500 text-center py-2">
                  No cataloged files yet. Add and scan a folder first.
                </p>
              ) : (
                catalogFiles.map((f) => {
                  const isChecked = selectedOrganizeFileIds.includes(f.id);
                  return (
                    <label
                      key={f.id}
                      className="flex items-center gap-2 text-xs text-neutral-300 hover:bg-neutral-850 p-1 rounded cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => {
                          setSelectedOrganizeFileIds((prev) =>
                            isChecked ? prev.filter((id) => id !== f.id) : [...prev, f.id]
                          );
                        }}
                        className="rounded border-neutral-700 text-emerald-600 focus:ring-0"
                      />
                      <span className="truncate flex-1 font-mono text-[11px]">{f.relPath}</span>
                      <span className="text-[10px] text-neutral-500 font-mono">{formatBytes(f.size)}</span>
                    </label>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Destination Path & Plan Controls */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-neutral-300">
            Sort into folder
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              id="input-organize-dest"
              value={organizeDest}
              onChange={(e) => setOrganizeDest(e.target.value)}
              placeholder="data/organized"
              className="flex-1 px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
            />
            <button
              type="button"
              id="btn-plan-organize"
              disabled={isPlanning}
              onClick={handlePlanOrganize}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer"
            >
              <FolderTree className="w-3.5 h-3.5" />
              <span>{isPlanning ? "Computing Plan..." : "Plan (Dry-Run Preview)"}</span>
            </button>
          </div>

          {roots.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-400 pt-0.5">
              <span>Quick Target:</span>
              {roots.slice(0, 3).map((r) => (
                <button
                  key={`dest-${r.id}`}
                  type="button"
                  onClick={() => setOrganizeDest(r.relPath)}
                  className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-mono cursor-pointer"
                >
                  {r.alias || r.relPath}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Plan Preview */}
        {organizePlan && (
          <div className="space-y-3 bg-neutral-950/60 border border-neutral-800 rounded-lg p-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-neutral-200 flex items-center gap-2">
                <span>Planned Operations ({organizePlan.length})</span>
                <span className="text-[10px] bg-emerald-950/80 text-emerald-300 border border-emerald-800 px-1.5 py-0.5 rounded">
                  {organizePlan.filter((p) => p.status === "move").length} to move
                </span>
                {organizePlan.some((p) => p.status !== "move") && (
                  <span className="text-[10px] bg-amber-950/80 text-amber-300 border border-amber-800 px-1.5 py-0.5 rounded">
                    {organizePlan.filter((p) => p.status !== "move").length} skipped
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOrganizePlan(null)}
                  className="text-xs text-neutral-400 hover:text-neutral-200"
                >
                  Dismiss
                </button>
                <button
                  type="button"
                  id="btn-apply-organize"
                  disabled={isApplying || organizePlan.filter((p) => p.status === "move").length === 0}
                  onClick={handleApplyOrganize}
                  className="flex items-center gap-1.5 px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white transition-colors"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                  <span>{isApplying ? "Applying..." : "Apply Organization"}</span>
                </button>
              </div>
            </div>

            <div className="max-h-56 overflow-y-auto divide-y divide-neutral-800/60 font-mono text-[11px]">
              {organizePlan.map((item) => (
                <div key={item.fileId} className="py-2 flex items-center justify-between gap-4">
                  <div className="min-w-0 flex-1 truncate text-neutral-400">
                    <span className="text-neutral-300">{item.from}</span>
                    <span className="mx-1.5 text-neutral-600">→</span>
                    <span className="text-emerald-400">{item.to}</span>
                  </div>
                  <div>
                    {item.status === "move" && (
                      <span className="text-[10px] bg-emerald-950 text-emerald-400 border border-emerald-800 px-1.5 py-0.5 rounded">
                        move
                      </span>
                    )}
                    {item.status === "skipExists" && (
                      <span className="text-[10px] bg-amber-950 text-amber-400 border border-amber-800 px-1.5 py-0.5 rounded">
                        skip (exists)
                      </span>
                    )}
                    {item.status === "skipSameName" && (
                      <span className="text-[10px] bg-neutral-800 text-neutral-400 border border-neutral-700 px-1.5 py-0.5 rounded">
                        skip (same)
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Organize Result Report */}
        {organizeReport && (
          <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800/80 text-xs space-y-1">
            <div className="flex items-center justify-between text-emerald-300 font-semibold">
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>Organization Batch Applied ({organizeReport.batch})</span>
              </div>
              <span className="font-mono text-[10px] bg-emerald-900/60 px-2 py-0.5 rounded">
                {organizeReport.ok} moved · {organizeReport.skipped} skipped
              </span>
            </div>
            {organizeReport.messages.map((msg, i) => (
              <div key={i} className="text-[11px] text-neutral-400">
                {msg}
              </div>
            ))}
          </div>
        )}

        {/* Trash Files Sub-panel */}
        <div className="pt-3 border-t border-neutral-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs font-medium text-neutral-200 flex items-center gap-1.5">
                <Trash2 className="w-3.5 h-3.5 text-red-400" />
                <span>Safe trash</span>
              </div>
              <div className="text-[11px] text-neutral-400">
                Trashed files are moved aside (to <code className="font-mono text-emerald-400">.arkiv_trash</code> on the same drive), never deleted, and can be put back with Undo.
              </div>
            </div>
          </div>

          {/* Interactive Catalog File Selection for Trashing */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-neutral-300">Choose files to move to the trash:</span>
              <span className="text-[11px] text-neutral-400">
                {selectedTrashFileIds.length} selected
              </span>
            </div>

            {catalogFiles.length > 0 && (
              <div className="p-2.5 rounded-lg bg-neutral-950/60 border border-neutral-800 max-h-36 overflow-y-auto space-y-1.5">
                {catalogFiles.map((f) => {
                  const isChecked = selectedTrashFileIds.includes(f.id);
                  return (
                    <label
                      key={f.id}
                      className="flex items-center gap-2 text-xs text-neutral-300 hover:bg-neutral-850 p-1 rounded cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => {
                          setSelectedTrashFileIds((prev) =>
                            isChecked ? prev.filter((id) => id !== f.id) : [...prev, f.id]
                          );
                        }}
                        className="rounded border-neutral-700 text-red-600 focus:ring-0"
                      />
                      <span className="truncate flex-1 font-mono text-[11px]">{f.relPath}</span>
                      <span className="text-[10px] text-neutral-500 font-mono">{formatBytes(f.size)}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <form onSubmit={handleTrashFiles} className="space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                id="input-trash-ids"
                value={trashIdsInput}
                onChange={(e) => setTrashIdsInput(e.target.value)}
                placeholder="Or enter comma-separated file IDs (e.g. 1, 2)"
                className="flex-1 px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
              />
              <button
                type="submit"
                id="btn-trash-files"
                disabled={isTrashing || (selectedTrashFileIds.length === 0 && !trashIdsInput.trim())}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-red-950/60 hover:bg-red-900/60 border border-red-800 text-red-300 hover:text-red-200 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  {isTrashing
                    ? "Moving..."
                    : `Move ${selectedTrashFileIds.length > 0 ? `${selectedTrashFileIds.length} ` : ""}to Trash`}
                </span>
              </button>
            </div>
          </form>

          {trashReport && (
            <div className="mt-2 p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs flex items-center justify-between">
              <span className="text-neutral-300">
                Trashed {trashReport.ok} file(s) under batch <span className="font-mono text-amber-400">{trashReport.batch}</span>
              </span>
              <span className="text-[10px] text-emerald-400 font-mono">Recorded in OpLog (Undo Ready)</span>
            </div>
          )}
        </div>
      </section>
      )}

      {/* Preferences & History */}
      {(activeTab === "system" || activeTab === "all") && (
        <>
          {/* General Configuration (Preferences) */}
          <section id="section-preferences" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">
            <div className="border-b border-neutral-800/80 pb-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                <Sliders className="w-3.5 h-3.5 text-emerald-400" />
                <span>Preferences & backup</span>
              </h3>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                Theme, automatic scanning, and a backup of your catalog.
              </p>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-neutral-800/80">
              <div>
                <div className="text-xs font-medium text-neutral-200">Theme Mode</div>
                <div className="text-[11px] text-neutral-400">
                  Dark or light colors (shortcut: T)
                </div>
              </div>
              <button
                type="button"
                id="settings-theme-toggle"
                onClick={handleToggleTheme}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 border border-neutral-700 text-xs font-medium text-neutral-200 hover:bg-neutral-700 transition-colors cursor-pointer"
              >
                {theme === "dark" ? (
                  <>
                    <Moon className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Dark Mode</span>
                  </>
                ) : (
                  <>
                    <Sun className="w-3.5 h-3.5 text-amber-500" />
                    <span>Light Mode</span>
                  </>
                )}
              </button>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-neutral-800/80">
              <div>
                <div className="text-xs font-medium text-neutral-200">Auto Scan on Mount</div>
                <div className="text-[11px] text-neutral-400">
                  Scan a drive automatically when it is plugged in.
                </div>
              </div>
              <button
                type="button"
                onClick={handleToggleAutoScan}
                className={`w-10 h-5 rounded-full p-0.5 transition-colors cursor-pointer ${
                  config.autoScanOnMount ? "bg-emerald-600" : "bg-neutral-800 border border-neutral-700"
                }`}
              >
                <div
                  className={`w-4 h-4 rounded-full bg-white transition-transform ${
                    config.autoScanOnMount ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            {/* Quick Database Backup / Restore in System */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div>
                <div className="text-xs font-medium text-neutral-200">Catalog Database Backup & Restore</div>
                <div className="text-[11px] text-neutral-400">
                  Save the whole catalog as a JSON file, or restore one (e.g. on another computer).
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportDatabase}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-neutral-400" />
                  <span>Export DB Backup</span>
                </button>
                <button
                  type="button"
                  onClick={() => dbImportInputRef.current?.click()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-neutral-400" />
                  <span>Import DB Backup</span>
                </button>
              </div>
            </div>
          </section>

          {/* History & Batch Undo */}
          <section id="section-history-undo" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">
            <div className="border-b border-neutral-800/80 pb-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5 text-emerald-400" />
                <span>History & undo</span>
              </h3>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                Every move, sort, rename and trash is recorded here. Undo puts all files of that action back where they were.
              </p>
            </div>

            {batches.length === 0 ? (
              <div className="text-xs text-neutral-500 italic py-2">
                Nothing to undo yet. Moves, sorts and trashed files will appear here.
              </div>
            ) : (
              <div className="divide-y divide-neutral-800/80 font-mono text-xs">
                {batches.map((b) => (
                  <div key={b.batch} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-neutral-200 capitalize flex items-center gap-2">
                        <span>{b.action} operation</span>
                        {b.undone && (
                          <span className="text-[10px] text-neutral-500 bg-neutral-800 px-1.5 rounded">
                            undone
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-neutral-500 font-sans">
                        {b.count} files affected · {formatDate(b.ts)} · Batch: <span className="font-mono text-emerald-400">{b.batch}</span>
                      </div>
                    </div>
                    {!b.undone && (
                      <button
                        type="button"
                        onClick={() => setConfirmUndoBatch(b.batch)}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-800 hover:bg-amber-950/40 hover:text-amber-300 hover:border-amber-800 border border-neutral-700 text-xs text-neutral-300 transition-colors font-sans cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Undo Batch</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* Confirm Modals */}
      <Confirm
        open={confirmRemoveRoot !== null}
        title="Remove Catalog Root"
        description="Are you sure you want to stop tracking this root folder? Existing indexed records will remain until purged."
        confirmLabel="Remove Root"
        isDestructive
        onConfirm={handleRemoveRoot}
        onCancel={() => setConfirmRemoveRoot(null)}
      />

      <Confirm
        open={confirmUndoBatch !== null}
        title="Revert Batch Operation"
        description="Are you sure you want to roll back this batch operation and restore affected files to their previous state?"
        confirmLabel="Undo Batch"
        onConfirm={handleUndoBatch}
        onCancel={() => setConfirmUndoBatch(null)}
      />

      {/* Tag Manager Modal */}
      <TagManagerModal
        isOpen={tagManagerModalOpen}
        tags={tags}
        onClose={() => setTagManagerModalOpen(false)}
        onCreateTag={handleCreateTagDirectly}
        onUpdateTag={handleUpdateTag}
        onDeleteTag={handleDeleteTag}
        onRefresh={refreshTags}
      />
    </div>
  );
};
