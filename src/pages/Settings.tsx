import { CatalogSecurityPanel } from "../components/CatalogSecurityPanel";
import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  Check,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Folder,
  FolderCog,
  FolderLock,
  FolderOpen,
  HardDrive,
  Info,
  Layers,
  Moon,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sliders,
  Sun,
  Trash2,
  Upload,
  Usb,
  X,
} from "lucide-react";
import {
  addCustomExemptPath,
  addRoot,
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
  pickStorageFolder,
  removeCustomExemptPath,
  removeRoot,
  searchFiles,
  setConfig,
  setExemptSelfHomeDir,
  undoBatch,
  updateStorageLocation,
  updateTag,
  errorMessage,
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
  type SettingsTab = "storage" | "archive" | "system" | "all";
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
  const [indexingProgress, setIndexingProgress] = useState<ScanProgress | null>(null);

  // Real disk and browser storage metrics
  const [storageEstimate, setStorageEstimate] = useState<{
    quota: number;
    usage: number;
    available: number;
  } | null>(null);

  // Real cataloged files for organizer, trash, and archive
  const [catalogFiles, setCatalogFiles] = useState<FileRow[]>([]);
  const [selectedArchiveFileIds, setSelectedArchiveFileIds] = useState<number[]>([]);
  const [archiveSelectionMode, setArchiveSelectionMode] = useState<"all" | "selected">("all");

  // Hidden native folder and file input refs
  const folderInputRef = useRef<HTMLInputElement>(null);
  const rootFolderInputRef = useRef<HTMLInputElement>(null);
  const dbImportInputRef = useRef<HTMLInputElement>(null);

  const [tags, setTags] = useState<Tag[]>([]);
  const [batches, setBatches] = useState<BatchInfo[]>([]);

  const [settingsNotice, setSettingsNotice] = useState<{ text: string; type: "error" | "info" } | null>(null);

  // Tag management
  const [tagManagerModalOpen, setTagManagerModalOpen] = useState(false);
  const [editingTagId, setEditingTagId] = useState<number | null>(null);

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

  // Trash files state

  // Verification status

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


  const refreshTags = async () => {
    const t = await listTags();
    setTags(t);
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
    <div id="page-settings" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200 overflow-y-auto p-5 space-y-5">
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
            Data folder and portable mode, scan exclusions, encryption, archives and preferences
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
              <span>Prepare to unplug</span>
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
              Scanning <strong className="tabular-nums text-white">{indexingProgress.current}</strong> ({indexingProgress.done} files, {formatBytes(indexingProgress.bytesDone)})
            </span>
          </div>
          <span className="tabular-nums text-[11px] uppercase tracking-wider bg-emerald-900/80 px-2 py-0.5 rounded text-emerald-300">
            {indexingProgress.phase}
          </span>
        </div>
      )}

      {/* Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-neutral-900 border border-neutral-800 rounded-xl shrink-0 sticky top-0 z-20">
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
            <span className="tabular-nums text-[11px] px-1.5 py-0.2 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-800">
              Portable
            </span>
          )}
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
          <span>Preferences</span>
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
          {storageInfo?.locationWarning && (
            <div role="alert" className="p-3 rounded-lg border border-amber-800/70 bg-amber-950/40 text-xs text-amber-200">
              {storageInfo.locationWarning}
            </div>
          )}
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
                  <p className="text-[12px] text-neutral-400">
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
                    title="Save and close the catalog so its drive can be removed"
                  >
                    <HardDrive className="w-3.5 h-3.5" />
                    <span>Prepare to unplug</span>
                  </button>
                )}
              </div>
            </div>

            {/* Current Storage Diagnostics Strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-neutral-950/70 border border-neutral-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-neutral-400 uppercase tracking-wider">Active Storage Path</span>
                  <span className={`tabular-nums text-[11px] px-1.5 py-0.5 rounded ${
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
                  className="tabular-nums w-full text-left text-xs text-neutral-200 hover:text-emerald-300 truncate font-semibold transition-colors cursor-pointer flex items-center justify-between gap-1 group"
                  title="Click to open active storage directory in file explorer"
                >
                  <span className="truncate">{storageInfo?.resolvedStoragePath || config.dataDir}</span>
                  <ExternalLink className="w-3 h-3 text-neutral-500 group-hover:text-emerald-400 shrink-0" />
                </button>
                <div className="flex items-center justify-between text-[12px] text-neutral-500 pt-0.5">
                  <span className="truncate">{storageInfo?.storageExists ? "Folder exists" : "Created automatically on first save"}</span>
                  <button
                    type="button"
                    onClick={() => handleOpenDirectory(storageInfo?.resolvedStoragePath || config.dataDir)}
                    className="text-neutral-400 hover:text-emerald-400 font-medium transition-colors cursor-pointer shrink-0 ml-1 flex items-center gap-0.5 text-[11px]"
                  >
                    <span>Open Folder</span>
                  </button>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-neutral-950/70 border border-neutral-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-neutral-400 uppercase tracking-wider">Storage Architecture</span>
                  <span className={`tabular-nums text-[11px] px-1.5 py-0.5 rounded ${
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
                <div className="text-[12px] text-neutral-500">
                  {config.portable ? "Portable: data stays next to the app" : "Stored in this computer's app data folder"}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-neutral-950/70 border border-neutral-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-neutral-400 uppercase tracking-wider">Media Detection</span>
                  <span className={`tabular-nums text-[11px] px-1.5 py-0.5 rounded ${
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
                <div className="text-[12px] text-neutral-500">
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
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[12px] text-neutral-400">
                <span className="text-neutral-500">Quick Presets:</span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomStoragePathInput("data");
                    handleApplyStorageLocation("data");
                  }}
                  className={`tabular-nums px-2 py-0.5 rounded border transition-colors cursor-pointer ${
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
                  className={`tabular-nums px-2 py-0.5 rounded border transition-colors cursor-pointer ${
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
                  className="tabular-nums px-2 py-0.5 rounded bg-neutral-800/80 border border-neutral-700 hover:bg-neutral-700 text-neutral-300 transition-colors cursor-pointer"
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
                  className="tabular-nums px-2 py-0.5 rounded bg-neutral-800/80 border border-neutral-700 hover:bg-neutral-700 text-neutral-300 transition-colors cursor-pointer"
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
                    <span className="tabular-nums text-[11px] px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">
                      Active
                    </span>
                  )}
                </div>
                <p className="text-[12px] text-neutral-400 leading-relaxed">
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
                  <p className="text-[12px] text-neutral-400">
                    Keep Arkiv's own files, and anything else you list here, out of the catalog when scanning a whole drive.
                  </p>
                </div>
              </div>

              <div>
                <span className={`tabular-nums text-[11px] px-2 py-0.5 rounded border ${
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
                <p className="text-[12px] text-neutral-400 leading-relaxed">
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
                <span className="tabular-nums text-[11px] text-neutral-500">Auto-detected from runtime</span>
              </div>

              {/* Click to Open App Directory interactive container */}
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <button
                  type="button"
                  id="btn-click-open-app-dir"
                  onClick={handleOpenAppDirectory}
                  className="flex-1 min-w-0 flex items-center justify-between gap-3 p-2.5 rounded-lg bg-neutral-900 hover:bg-neutral-850 border border-neutral-800 hover:border-emerald-500/60 text-left transition-colors cursor-pointer group shadow-inner"
                  title="Click to open this application directory in File Explorer / Finder / File Manager"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0 group-hover:scale-110 transition-transform" />
                    <span className="tabular-nums text-xs text-emerald-300 truncate font-semibold">
                      {storageInfo?.homeDir || "/app"}
                    </span>
                  </div>
                  <span className="flex items-center gap-1.5 px-2 py-0.5 rounded text-[12px] font-sans font-medium text-neutral-400 group-hover:text-emerald-300 bg-neutral-800 group-hover:bg-neutral-750 border border-neutral-700 shrink-0 transition-colors">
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

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px] text-neutral-400">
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
                <span className="tabular-nums text-[12px] text-neutral-400">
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
                      className="tabular-nums flex items-center justify-between p-2 rounded-lg bg-neutral-950 border border-neutral-800 text-xs"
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
                            className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border border-emerald-800 transition-colors cursor-pointer"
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
                            className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-blue-950 hover:bg-blue-900 text-blue-300 border border-blue-800 transition-colors cursor-pointer"
                            title="Click to open Storage Directory in system file manager"
                          >
                            <span>Active DB / Storage</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </button>
                        )}
                        {isInternalCache && (
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-purple-950 text-purple-400 border border-purple-800">
                            Cache & Thumbs
                          </span>
                        )}
                        {isCustom && (
                          <>
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-400 border border-neutral-700">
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
                  className="tabular-nums flex-1 px-3 py-1.5 rounded-lg bg-neutral-950 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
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
              <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-neutral-400 pt-0.5">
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
                    className="tabular-nums px-2 py-0.5 rounded bg-neutral-800/70 hover:bg-neutral-700 border border-neutral-700 text-neutral-300 cursor-pointer transition-colors"
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            </form>
          </section>
        </div>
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
              <p className="text-[12px] text-neutral-400">
                ARKIV1 container · tar + zstd level 10 + AES-256-GCM authenticated chunks · Argon2id key derivation
              </p>
            </div>
          </div>
        </div>

        {/* Operational Guidance Card for Archive */}
        <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800/80 text-[12px] space-y-1.5 text-neutral-400 leading-relaxed">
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
            <span className="tabular-nums text-[11px] text-neutral-500">Stream: tar → zstd → AES-256-GCM</span>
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
                      <span className="tabular-nums truncate flex-1 text-[12px]">{f.relPath}</span>
                      <span className="tabular-nums text-[11px] text-neutral-500">{formatBytes(f.size)}</span>
                    </label>
                  );
                })
              )}
            </div>
          )}

          <form onSubmit={handleCreateArchive} className="space-y-2">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <div>
                <label className="text-[12px] text-neutral-400 block mb-1">Save archive as</label>
                <input
                  type="text"
                  value={createOutPath}
                  onChange={(e) => setCreateOutPath(e.target.value)}
                  placeholder="Output path (e.g. data/archives/backup.arkiv)"
                  className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
                />
              </div>
              <div>
                <label className="text-[12px] text-neutral-400 block mb-1">Password (optional)</label>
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
              <span className="text-[12px] text-neutral-400">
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
            <div className="tabular-nums p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs text-neutral-300">
              {createArchiveResult}
            </div>
          )}
        </div>

        {/* Extract Archive */}
        <div className="space-y-3 pt-3 border-t border-neutral-800/80">
          <div className="text-xs font-medium text-neutral-200 flex items-center justify-between">
            <span>2. Extract an archive</span>
            <span className="tabular-nums text-[11px] text-neutral-500">Atomic write to &lt;dest&gt;.tmp</span>
          </div>
          <form onSubmit={handleExtractArchive} className="space-y-2">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <div>
                <label className="text-[12px] text-neutral-400 block mb-1">Archive file (.arkiv)</label>
                <input
                  type="text"
                  value={archivePath}
                  onChange={(e) => setArchivePath(e.target.value)}
                  placeholder="Archive path (e.g. data/backup.arkiv)"
                  className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
                />
              </div>
              <div>
                <label className="text-[12px] text-neutral-400 block mb-1">Extract into folder</label>
                <input
                  type="text"
                  value={extractDest}
                  onChange={(e) => setExtractDest(e.target.value)}
                  placeholder="Destination directory"
                  className="w-full px-3 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden font-mono"
                />
              </div>
              <div>
                <label className="text-[12px] text-neutral-400 block mb-1">Password</label>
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
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-neutral-400 pt-1">
              <span>Quick fill:</span>
              <button
                type="button"
                onClick={() => setArchivePath(createOutPath || "data/archives/backup.arkiv")}
                className="tabular-nums px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 cursor-pointer"
              >
                Use Latest Output Archive
              </button>
              <button
                type="button"
                onClick={() => setExtractDest("data/extracted")}
                className="tabular-nums px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 cursor-pointer"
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
            <div className="tabular-nums p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs text-neutral-300">
              {extractArchiveResult}
            </div>
          )}
        </div>
      </section>
      )}

      {/* Preferences */}
      {(activeTab === "system" || activeTab === "all") && (
        <>
          {/* General Configuration (Preferences) */}
          <section id="section-preferences" className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4">
            <div className="border-b border-neutral-800/80 pb-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                <Sliders className="w-3.5 h-3.5 text-emerald-400" />
                <span>Preferences & backup</span>
              </h3>
              <p className="text-[12px] text-neutral-400 mt-0.5">
                Theme, automatic scanning, and a backup of your catalog.
              </p>
            </div>

            <div className="flex items-center justify-between py-2 border-b border-neutral-800/80">
              <div>
                <div className="text-xs font-medium text-neutral-200">Theme Mode</div>
                <div className="text-[12px] text-neutral-400">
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
                <div className="text-[12px] text-neutral-400">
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
                <div className="text-[12px] text-neutral-400">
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
