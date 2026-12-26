import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Overlay } from "../components/Overlay";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowLeftRight,
  Check,
  Download,
  FileCode,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  FolderSync,
  FolderTree,
  GitCompare,
  HardDrive,
  Laptop,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import {
  compareFolders,
  getStoredFiles,
  indexFilesFromInput,
  isTauri,
  listDrives,
  listRoots,
  pickLocalDirectory,
} from "../api";
import { formatBytes, formatDate } from "../format";
import { useCatalogChanged, useToast } from "../toast";
import { CompareResult, DiffStatus, DriveInfo, FileRow, Root } from "../types";

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const Compare: React.FC = () => {
  const toast = useToast();
  const [roots, setRoots] = useState<Root[]>([]);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [catalogFiles, setCatalogFiles] = useState<FileRow[]>([]);
  const [folderA, setFolderA] = useState("");
  const [folderB, setFolderB] = useState("");
  const [comparing, setComparing] = useState(false);
  // Desktop only: also read files whose size and modified time already match.
  const [verifyContents, setVerifyContents] = useState(false);
  const [result, setResult] = useState<CompareResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<"all" | DiffStatus>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearch = useDeferredValue(searchQuery);

  // Folder Picker Modal state
  const [activePickerTarget, setActivePickerTarget] = useState<"A" | "B" | null>(null);
  const [pickerSearchQuery, setPickerSearchQuery] = useState("");
  const [isPickingFolderA, setIsPickingFolderA] = useState(false);
  const [isPickingFolderB, setIsPickingFolderB] = useState(false);

  // Hidden native file input fallbacks
  const fileInputRefA = useRef<HTMLInputElement>(null);
  const fileInputRefB = useRef<HTMLInputElement>(null);
  const diffScrollRef = useRef<HTMLDivElement>(null);

  // Close Catalog Folder Picker modal on Escape.
  useEffect(() => {
    if (!activePickerTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setActivePickerTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activePickerTarget]);

  useEffect(() => {
    void loadPrereqs(true);
  }, []);
  // The catalog changed while the user was elsewhere: fresh lists, same choices.
  useCatalogChanged((returning) => {
    void loadPrereqs(false);
    if (returning) setResult(null); // compared before the change
  });

  const loadPrereqs = async (first: boolean) => {
      try {
        const [r, d] = await Promise.all([listRoots(), listDrives()]);
        setRoots(r);
        setDrives(d);
        const stored = getStoredFiles();
        setCatalogFiles(stored);
        if (!first && roots.length > 0) return;

        if (r.length >= 2) {
          setFolderA(r[0].relPath);
          setFolderB(r[1].relPath);
        } else if (r.length === 1) {
          setFolderA(r[0].relPath);
          setFolderB("");
        } else {
          setFolderA("");
          setFolderB("");
        }
      } catch (err) {
        console.error("Failed to load roots for comparison:", err);
      }
  };

  // Distinct catalog directory paths
  const catalogDirectories = useMemo(() => {
    const dirs = new Set<string>();
    for (const f of catalogFiles) {
      if (f.parentPath && f.parentPath !== "/") {
        dirs.add(f.parentPath);
      }
      const parts = f.relPath.split("/");
      if (parts.length > 1) {
        parts.pop();
        let accumulated = "";
        for (const p of parts) {
          accumulated = accumulated ? `${accumulated}/${p}` : p;
          dirs.add(accumulated);
        }
      }
    }
    return Array.from(dirs).sort();
  }, [catalogFiles]);

  // File counts matching folderA and folderB in catalog
  const countA = useMemo(() => {
    if (!folderA.trim()) return 0;
    const norm = folderA.trim().toLowerCase();
    return catalogFiles.filter(
      (f) =>
        f.relPath.toLowerCase().includes(norm) ||
        f.parentPath.toLowerCase().includes(norm) ||
        norm.includes(f.relPath.toLowerCase())
    ).length;
  }, [catalogFiles, folderA]);

  const countB = useMemo(() => {
    if (!folderB.trim()) return 0;
    const norm = folderB.trim().toLowerCase();
    return catalogFiles.filter(
      (f) =>
        f.relPath.toLowerCase().includes(norm) ||
        f.parentPath.toLowerCase().includes(norm) ||
        norm.includes(f.relPath.toLowerCase())
    ).length;
  }, [catalogFiles, folderB]);

  const handlePickFolderOnPC = async (target: "A" | "B") => {
    if (target === "A") setIsPickingFolderA(true);
    else setIsPickingFolderB(true);

    try {
      if (typeof window !== "undefined" && "showDirectoryPicker" in window) {
        const picked = await pickLocalDirectory();
        if (picked) {
          if (target === "A") setFolderA(picked.name);
          else setFolderB(picked.name);
          const updated = getStoredFiles();
          setCatalogFiles(updated);
          toast.success(
            `Selected ${target === "A" ? "Source (A)" : "Target (B)"}: "${picked.name}" (${picked.fileCount} files indexed)`
          );
        }
      } else {
        if (target === "A") fileInputRefA.current?.click();
        else fileInputRefB.current?.click();
      }
    } catch (err) {
      console.warn("Folder picker error/cancelled:", err);
      if (target === "A") fileInputRefA.current?.click();
      else fileInputRefB.current?.click();
    } finally {
      if (target === "A") setIsPickingFolderA(false);
      else setIsPickingFolderB(false);
    }
  };

  const handleFileInputChange = (target: "A" | "B", e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const res = indexFilesFromInput(e.target.files);
      const firstRel = e.target.files[0].webkitRelativePath || e.target.files[0].name;
      const folderName = firstRel.includes("/") ? firstRel.split("/")[0] : firstRel;
      if (target === "A") setFolderA(folderName);
      else setFolderB(folderName);
      setCatalogFiles(getStoredFiles());
      toast.success(
        `Selected ${target === "A" ? "Source (A)" : "Target (B)"}: "${folderName}" (${res.count} files indexed)`
      );
    }
  };

  const handleRunCompare = async () => {
    if (!folderA.trim() || !folderB.trim()) return;
    setComparing(true);
    setError(null);
    try {
      const res = await compareFolders(folderA.trim(), folderB.trim(), verifyContents);
      setResult(res);
    } catch (err) {
      const msg = `Comparison failed: ${String(err)}`;
      setError(msg);
      toast.error(msg);
    } finally {
      setComparing(false);
    }
  };

  const handleSwap = () => {
    const nextA = folderB;
    const nextB = folderA;
    setFolderA(nextA);
    setFolderB(nextB);
    if (result) {
      setComparing(true);
      compareFolders(nextA.trim(), nextB.trim(), verifyContents)
        .then(setResult)
        .catch((err) => setError(String(err)))
        .finally(() => setComparing(false));
    }
  };

  const filteredItems = useMemo(() => {
    const items = result?.items || [];
    const q = deferredSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (filterStatus !== "all" && item.status !== filterStatus) {
        return false;
      }
      if (q) {
        return item.relPath.toLowerCase().includes(q) || item.name.toLowerCase().includes(q);
      }
      return true;
    });
  }, [result, filterStatus, deferredSearch]);

  const diffVirtualizer = useVirtualizer({
    count: filteredItems.length,
    getScrollElement: () => diffScrollRef.current,
    initialRect: { width: 900, height: 500 },
    estimateSize: () => 52,
    overscan: 12,
  });

  useEffect(() => {
    if (diffScrollRef.current) diffScrollRef.current.scrollTop = 0;
  }, [filterStatus, deferredSearch]);

  useEffect(() => {
    if (filteredItems.length > 0 && diffScrollRef.current) {
      diffVirtualizer.measure();
    }
  }, [filteredItems.length, diffVirtualizer]);

  // Filtered picker items
  const qLower = pickerSearchQuery.trim().toLowerCase();
  const filteredPickerRoots = roots.filter(
    (r) =>
      r.relPath.toLowerCase().includes(qLower) ||
      (r.alias && r.alias.toLowerCase().includes(qLower))
  );
  const filteredPickerDrives = drives.filter(
    (d) =>
      (d.label && d.label.toLowerCase().includes(qLower)) ||
      (d.mountPath && d.mountPath.toLowerCase().includes(qLower))
  );
  const filteredPickerDirs = catalogDirectories.filter((dir) =>
    dir.toLowerCase().includes(qLower)
  );

  const exportAsCSV = () => {
    if (!result) return;
    const headers = ["Relative Path", "Status", "Size A (bytes)", "Modified A", "Size B (bytes)", "Modified B"];
    const rows = result.items.map((item) => [
      `"${item.relPath.replace(/"/g, '""')}"`,
      item.status,
      item.sizeA !== null ? item.sizeA : "",
      item.mtimeA ? new Date(Math.floor(item.mtimeA / 1000000)).toISOString() : "",
      item.sizeB !== null ? item.sizeB : "",
      item.mtimeB ? new Date(Math.floor(item.mtimeB / 1000000)).toISOString() : "",
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `compare_${result.pathA.replace(/[^a-zA-Z0-9]/g, "_")}_vs_${result.pathB.replace(/[^a-zA-Z0-9]/g, "_")}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("Exported comparison results as CSV");
  };

  const exportAsJSON = () => {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `compare_${result.pathA.replace(/[^a-zA-Z0-9]/g, "_")}_vs_${result.pathB.replace(/[^a-zA-Z0-9]/g, "_")}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("Exported comparison results as JSON");
  };

  const exportAsHTML = () => {
    if (!result) return;
    const htmlContent = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Comparison Report: ${escapeHtml(result.pathA)} vs ${escapeHtml(result.pathB)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 30px; background: #0a0a0a; color: #f5f5f5; }
    h1 { font-size: 18px; margin-bottom: 6px; }
    .meta { font-size: 11px; color: #a3a3a3; margin-bottom: 20px; font-family: monospace; }
    .summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 20px; }
    .card { background: #171717; padding: 12px; border-radius: 8px; border: 1px solid #262626; }
    .card .title { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #a3a3a3; }
    .card .num { font-size: 20px; font-weight: bold; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; background: #171717; border-radius: 8px; overflow: hidden; }
    th { background: #262626; text-align: left; padding: 8px 12px; font-weight: 600; color: #d4d4d4; }
    td { padding: 8px 12px; border-bottom: 1px solid #262626; font-family: monospace; }
    tr:hover td { background: #1f1f1f; }
    .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 600; text-transform: uppercase; }
    .badge-identical { background: #064e3b; color: #34d399; }
    .badge-modified { background: #78350f; color: #fcd34d; }
    .badge-only_in_a { background: #1e3a8a; color: #93c5fd; }
    .badge-only_in_b { background: #581c87; color: #d8b4fe; }
    @media print {
      body { background: #fff; color: #000; margin: 15px; }
      .card, table { background: #fff; border-color: #ddd; }
      th { background: #f3f4f6; color: #000; }
      td { border-color: #e5e7eb; color: #000; }
    }
  </style>
</head>
<body>
  <h1>Folder Comparison Report</h1>
  <div class="meta">
    Folder A: ${escapeHtml(result.pathA)}<br>
    Folder B: ${escapeHtml(result.pathB)}<br>
    Generated: ${escapeHtml(new Date().toLocaleString())}
  </div>
  <div class="summary">
    <div class="card"><div class="title">Identical</div><div class="num" style="color: #34d399">${result.summary.identical}</div></div>
    <div class="card"><div class="title">Modified</div><div class="num" style="color: #fcd34d">${result.summary.modified}</div></div>
    <div class="card"><div class="title">Only in A</div><div class="num" style="color: #93c5fd">${result.summary.onlyA}</div></div>
    <div class="card"><div class="title">Only in B</div><div class="num" style="color: #d8b4fe">${result.summary.onlyB}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Relative Path</th>
        <th>Status</th>
        <th>Size A</th>
        <th>Size B</th>
      </tr>
    </thead>
    <tbody>
      ${result.items
        .map(
          (item) => `<tr>
        <td>${escapeHtml(item.relPath)}</td>
        <td><span class="badge badge-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span></td>
        <td>${item.sizeA !== null ? item.sizeA.toLocaleString() + " B" : "—"}</td>
        <td>${item.sizeB !== null ? item.sizeB.toLocaleString() + " B" : "—"}</td>
      </tr>`
        )
        .join("\n")}
    </tbody>
  </table>
</body>
</html>`;
    const blob = new Blob([htmlContent], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `compare_report_${result.pathA.replace(/[^a-zA-Z0-9]/g, "_")}_vs_${result.pathB.replace(/[^a-zA-Z0-9]/g, "_")}.html`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("Exported printable HTML comparison report");
  };

  return (
    <div id="page-compare" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-100">
      {/* Hidden file inputs for native folder selection */}
      <input
        ref={fileInputRefA}
        type="file"
        // @ts-expect-error webkitdirectory HTML attribute
        webkitdirectory=""
        directory=""
        multiple
        className="hidden"
        onChange={(e) => handleFileInputChange("A", e)}
      />
      <input
        ref={fileInputRefB}
        type="file"
        // @ts-expect-error webkitdirectory HTML attribute
        webkitdirectory=""
        directory=""
        multiple
        className="hidden"
        onChange={(e) => handleFileInputChange("B", e)}
      />

      {/* Header bar */}
      <div className="h-14 px-6 border-b border-neutral-800 flex items-center justify-between shrink-0 bg-neutral-900/40">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-neutral-800 border border-neutral-700 flex items-center justify-center text-emerald-400">
            <GitCompare className="w-4 h-4" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-neutral-100">Compare folders</h1>
            <p className="text-[12px] text-neutral-400">
              See what is different between two folders or drives.
            </p>
          </div>
        </div>

        {result && (
          <div className="flex items-center gap-2">
            <button
              onClick={exportAsJSON}
              id="btn-export-diff"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-neutral-400" />
              <span>Export Diff JSON</span>
            </button>
            <button
              onClick={handleRunCompare}
              disabled={comparing}
              id="btn-refresh-diff"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${comparing ? "animate-spin" : ""}`} />
              <span>Re-compare</span>
            </button>
          </div>
        )}
      </div>

      {/* Main container */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {/* Source & Target Configuration */}
        <section className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-5 space-y-4 shadow-sm">
          {/* Section Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800/80 pb-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-200 flex items-center gap-2">
              <FolderSync className="w-4 h-4 text-emerald-400" />
              <span>Folder Comparison</span>
            </h2>

            {/* Presets only when 2 or more real cataloged roots exist */}
            {roots.length >= 2 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-[12px] text-neutral-400">Roots:</span>
                <button
                  type="button"
                  onClick={() => {
                    setFolderA(roots[0].relPath);
                    setFolderB(roots[1].relPath);
                  }}
                  className="tabular-nums px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-[12px] text-neutral-300 cursor-pointer transition-colors"
                >
                  {roots[0].alias || roots[0].relPath} ↔ {roots[1].alias || roots[1].relPath}
                </button>
              </div>
            )}
          </div>

          {/* Interactive Dual Folder Configuration Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] items-stretch gap-4">
            {/* Folder A (Source) Box */}
            <div className="p-3.5 rounded-xl bg-neutral-950/70 border border-neutral-800 hover:border-neutral-700/80 transition-colors flex flex-col justify-between space-y-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-blue-500 shadow-xs shadow-blue-500/50" />
                    <span className="text-xs font-semibold text-neutral-200">Source Folder (A)</span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {/* Browse PC Button */}
                    <button
                      type="button"
                      id="btn-browse-folder-a"
                      disabled={isPickingFolderA}
                      onClick={() => handlePickFolderOnPC("A")}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-950/70 hover:bg-blue-900/70 border border-blue-800 text-blue-300 hover:text-blue-200 text-xs font-medium cursor-pointer transition-colors"
                      title="Pick a folder on this computer"
                    >
                      <Laptop className="w-3 h-3 text-blue-400" />
                      <span>{isPickingFolderA ? "Opening..." : "Browse PC"}</span>
                    </button>

                    {/* Pick from Catalog Button */}
                    <button
                      type="button"
                      id="btn-pick-catalog-a"
                      onClick={() => {
                        setActivePickerTarget("A");
                        setPickerSearchQuery("");
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-300 hover:text-neutral-100 text-xs font-medium cursor-pointer transition-colors"
                      title="Pick a folder that is already in the catalog"
                    >
                      <FolderTree className="w-3 h-3 text-neutral-400" />
                      <span>From Catalog</span>
                    </button>
                  </div>
                </div>

                {/* Path Input Field */}
                <div className="relative">
                  <Folder className="w-3.5 h-3.5 text-blue-400 absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    id="input-folder-a"
                    value={folderA}
                    onChange={(e) => setFolderA(e.target.value)}
                    placeholder="Enter or select Folder A path..."
                    className="w-full pl-8 pr-8 py-2 rounded-lg bg-neutral-900 border border-neutral-700/90 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-blue-500 font-mono transition-colors"
                  />
                  {folderA && (
                    <button
                      type="button"
                      onClick={() => setFolderA("")}
                      className="absolute right-2.5 top-2.5 text-neutral-500 hover:text-neutral-300 cursor-pointer"
                      title="Clear path"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Status & Preview Badge */}
              <div className="pt-1 flex items-center justify-between text-[12px]">
                {folderA ? (
                  countA > 0 ? (
                    <span className="tabular-nums flex items-center gap-1.5 text-emerald-400 bg-emerald-950/40 border border-emerald-900/60 px-2.5 py-0.5 rounded-md">
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span>{countA} file(s) indexed in catalog</span>
                    </span>
                  ) : (
                    <span className="tabular-nums text-neutral-400 bg-neutral-900 border border-neutral-800 px-2.5 py-0.5 rounded-md truncate max-w-[260px]">
                      Ready for comparison
                    </span>
                  )
                ) : (
                  <span className="text-neutral-500 italic">No folder chosen yet</span>
                )}
                {folderA && (
                  <span className="tabular-nums text-[11px] text-neutral-500">Folder A</span>
                )}
              </div>
            </div>

            {/* Centered Swap Button */}
            <div className="flex flex-col items-center justify-center py-2 lg:py-0">
              <button
                type="button"
                id="btn-swap-folders"
                onClick={handleSwap}
                title="Swap Folder A and Folder B"
                className="group p-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-300 hover:text-neutral-100 transition-colors shadow-sm cursor-pointer hover:rotate-180 duration-300"
              >
                <ArrowLeftRight className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition-transform" />
              </button>
            </div>

            {/* Folder B (Target) Box */}
            <div className="p-3.5 rounded-xl bg-neutral-950/70 border border-neutral-800 hover:border-neutral-700/80 transition-colors flex flex-col justify-between space-y-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-purple-500 shadow-xs shadow-purple-500/50" />
                    <span className="text-xs font-semibold text-neutral-200">Target Folder (B)</span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {/* Browse PC Button */}
                    <button
                      type="button"
                      id="btn-browse-folder-b"
                      disabled={isPickingFolderB}
                      onClick={() => handlePickFolderOnPC("B")}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-purple-950/70 hover:bg-purple-900/70 border border-purple-800 text-purple-300 hover:text-purple-200 text-xs font-medium cursor-pointer transition-colors"
                      title="Pick a folder on this computer"
                    >
                      <Laptop className="w-3 h-3 text-purple-400" />
                      <span>{isPickingFolderB ? "Opening..." : "Browse PC"}</span>
                    </button>

                    {/* Pick from Catalog Button */}
                    <button
                      type="button"
                      id="btn-pick-catalog-b"
                      onClick={() => {
                        setActivePickerTarget("B");
                        setPickerSearchQuery("");
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-300 hover:text-neutral-100 text-xs font-medium cursor-pointer transition-colors"
                      title="Pick a folder that is already in the catalog"
                    >
                      <FolderTree className="w-3 h-3 text-neutral-400" />
                      <span>From Catalog</span>
                    </button>
                  </div>
                </div>

                {/* Path Input Field */}
                <div className="relative">
                  <Folder className="w-3.5 h-3.5 text-purple-400 absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    id="input-folder-b"
                    value={folderB}
                    onChange={(e) => setFolderB(e.target.value)}
                    placeholder="Enter or select Folder B path..."
                    className="w-full pl-8 pr-8 py-2 rounded-lg bg-neutral-900 border border-neutral-700/90 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-purple-500 font-mono transition-colors"
                  />
                  {folderB && (
                    <button
                      type="button"
                      onClick={() => setFolderB("")}
                      className="absolute right-2.5 top-2.5 text-neutral-500 hover:text-neutral-300 cursor-pointer"
                      title="Clear path"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Status & Preview Badge */}
              <div className="pt-1 flex items-center justify-between text-[12px]">
                {folderB ? (
                  countB > 0 ? (
                    <span className="tabular-nums flex items-center gap-1.5 text-emerald-400 bg-emerald-950/40 border border-emerald-900/60 px-2.5 py-0.5 rounded-md">
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span>{countB} file(s) indexed in catalog</span>
                    </span>
                  ) : (
                    <span className="tabular-nums text-neutral-400 bg-neutral-900 border border-neutral-800 px-2.5 py-0.5 rounded-md truncate max-w-[260px]">
                      Ready for comparison
                    </span>
                  )
                ) : (
                  <span className="text-neutral-500 italic">No folder chosen yet</span>
                )}
                {folderB && (
                  <span className="tabular-nums text-[11px] text-neutral-500">Folder B</span>
                )}
              </div>
            </div>
          </div>

          {/* Action Row & Comparison Trigger */}
          <div className="flex items-center justify-end gap-4 pt-3 border-t border-neutral-800/80">
            {isTauri() && (
              <label
                className="flex items-center gap-2 text-xs text-neutral-400 cursor-pointer select-none"
                title="Also compare the contents of files whose size and modified time match. Finds edits that kept both, but reads every same-size file."
              >
                <input
                  type="checkbox"
                  id="chk-verify-contents"
                  checked={verifyContents}
                  onChange={(e) => setVerifyContents(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-neutral-700 bg-neutral-800 text-emerald-500 focus:ring-0 focus:ring-offset-0"
                />
                <span>Verify contents (slower)</span>
              </label>
            )}
            <button
              type="button"
              id="btn-run-compare"
              onClick={handleRunCompare}
              disabled={comparing || !folderA.trim() || !folderB.trim()}
              className="flex items-center gap-2 px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white shadow-md shadow-emerald-950 transition-colors cursor-pointer"
            >
              <FolderSync className={`w-4 h-4 ${comparing ? "animate-spin" : ""}`} />
              <span>{comparing ? "Comparing Folders..." : "Run Folder Comparison"}</span>
            </button>
          </div>
        </section>

        {/* Catalog Folder Picker Modal */}
        {activePickerTarget && (
          <Overlay
            onClick={() => setActivePickerTarget(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg bg-neutral-900 border border-neutral-700/80 rounded-2xl p-5 shadow-2xl space-y-4 max-h-[85vh] flex flex-col"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
                <div className="flex items-center gap-2">
                  <div className={`w-3 h-3 rounded-full ${activePickerTarget === "A" ? "bg-blue-500" : "bg-purple-500"}`} />
                  <h3 className="text-sm font-semibold text-neutral-100">
                    Select {activePickerTarget === "A" ? "Source Folder (A)" : "Target Folder (B)"}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setActivePickerTarget(null)}
                  className="p-1.5 text-neutral-400 hover:text-neutral-200 rounded-lg hover:bg-neutral-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Direct PC Browse Button in Modal */}
              <div className="p-3 bg-neutral-950/60 rounded-xl border border-neutral-800 flex items-center justify-between">
                <div>
                  <div className="text-xs font-medium text-neutral-200">
                    Browse from Computer
                  </div>
                  <div className="text-[12px] text-neutral-400">
                    Select any local directory on this machine
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const target = activePickerTarget;
                    setActivePickerTarget(null);
                    handlePickFolderOnPC(target);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white transition-colors cursor-pointer"
                >
                  <Laptop className="w-3.5 h-3.5" />
                  <span>Browse PC...</span>
                </button>
              </div>

              {/* Search input */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={pickerSearchQuery}
                  onChange={(e) => setPickerSearchQuery(e.target.value)}
                  placeholder="Search catalog roots, drives, or folder paths..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-neutral-950 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
                />
              </div>

              {/* List of Catalog Folders & Roots */}
              <div className="flex-1 overflow-y-auto space-y-4 pr-1">
                {/* Catalog Roots */}
                {filteredPickerRoots.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                      Cataloged Roots ({filteredPickerRoots.length})
                    </div>
                    <div className="space-y-1">
                      {filteredPickerRoots.map((r) => (
                        <div
                          key={`root-${r.id}`}
                          onClick={() => {
                            if (activePickerTarget === "A") setFolderA(r.relPath);
                            else setFolderB(r.relPath);
                            setActivePickerTarget(null);
                          }}
                          className="flex items-center justify-between p-2 rounded-lg bg-neutral-950/40 hover:bg-neutral-800 border border-neutral-800/80 hover:border-neutral-700 cursor-pointer transition-colors group"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Folder className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <div className="truncate">
                              <span className="text-xs font-medium text-neutral-200">
                                {r.alias || r.relPath}
                              </span>
                              {r.alias && (
                                <span className="tabular-nums text-[11px] text-neutral-500 ml-2">
                                  ({r.relPath})
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="text-[12px] text-neutral-400 group-hover:text-emerald-400 font-medium shrink-0">
                            Select →
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Storage Drives */}
                {filteredPickerDrives.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                      Storage Volumes & Drives ({filteredPickerDrives.length})
                    </div>
                    <div className="space-y-1">
                      {filteredPickerDrives.map((d) => {
                        const targetPath = d.mountPath || d.label || d.uuid;
                        return (
                          <div
                            key={`drive-${d.id}`}
                            onClick={() => {
                              if (activePickerTarget === "A") setFolderA(targetPath);
                              else setFolderB(targetPath);
                              setActivePickerTarget(null);
                            }}
                            className="flex items-center justify-between p-2 rounded-lg bg-neutral-950/40 hover:bg-neutral-800 border border-neutral-800/80 hover:border-neutral-700 cursor-pointer transition-colors group"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <HardDrive className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                              <div className="truncate">
                                <span className="text-xs font-medium text-neutral-200">
                                  {d.label || d.uuid}
                                </span>
                                {d.mountPath && (
                                  <span className="tabular-nums text-[11px] text-neutral-500 ml-2">
                                    ({d.mountPath})
                                  </span>
                                )}
                              </div>
                            </div>
                            <span className="text-[12px] text-neutral-400 group-hover:text-emerald-400 font-medium shrink-0">
                              Select →
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Discovered Directory Paths */}
                {filteredPickerDirs.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                      Discovered Catalog Folders ({filteredPickerDirs.length})
                    </div>
                    <div className="space-y-1">
                      {filteredPickerDirs.map((dir) => (
                        <div
                          key={`dir-${dir}`}
                          onClick={() => {
                            if (activePickerTarget === "A") setFolderA(dir);
                            else setFolderB(dir);
                            setActivePickerTarget(null);
                          }}
                          className="flex items-center justify-between p-2 rounded-lg bg-neutral-950/40 hover:bg-neutral-800 border border-neutral-800/80 hover:border-neutral-700 cursor-pointer transition-colors group"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            <span className="tabular-nums text-xs text-neutral-300 truncate">
                              {dir}
                            </span>
                          </div>
                          <span className="text-[12px] text-neutral-400 group-hover:text-emerald-400 font-medium shrink-0">
                            Select →
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {filteredPickerRoots.length === 0 &&
                  filteredPickerDrives.length === 0 &&
                  filteredPickerDirs.length === 0 && (
                    <div className="p-4 text-center text-xs text-neutral-500">
                      No matching folders found in catalog. Use &ldquo;Browse PC...&rdquo; above to select any folder from your computer.
                    </div>
                  )}
              </div>

              {/* Modal Footer */}
              <div className="flex justify-end pt-2 border-t border-neutral-800">
                <button
                  type="button"
                  onClick={() => setActivePickerTarget(null)}
                  className="px-4 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs text-neutral-300 transition-colors cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </Overlay>
        )}

        {error && (
          <div className="p-3.5 rounded-lg bg-red-950/70 border border-red-800 text-xs text-red-200">
            {error}
          </div>
        )}

        {/* Results Section */}
        {result && (
          <div className="space-y-4">
            {/* Metrics cards / Filter Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <button
                onClick={() => setFilterStatus("all")}
                className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                  filterStatus === "all"
                    ? "bg-neutral-800 border-neutral-600 text-neutral-100"
                    : "bg-neutral-900/60 border-neutral-800 text-neutral-400 hover:border-neutral-700"
                }`}
              >
                <div className="tabular-nums text-[11px] uppercase text-neutral-400">All Items</div>
                <div className="text-lg font-semibold text-neutral-100">{result.items.length}</div>
                <div className="text-[11px] text-neutral-500">Across both folders</div>
              </button>

              <button
                onClick={() => setFilterStatus("identical")}
                className={`p-3 rounded-xl border text-left transition-colors ${
                  filterStatus === "identical"
                    ? "bg-emerald-950/60 border-emerald-700 text-emerald-100"
                    : "bg-neutral-900/60 border-neutral-800 text-neutral-400 hover:border-neutral-700"
                }`}
              >
                <div className="tabular-nums text-[11px] uppercase text-emerald-400">Identical</div>
                <div className="text-lg font-semibold text-emerald-400">
                  {result.summary.identical}
                </div>
                <div className="text-[11px] text-neutral-500">Matching hash & size</div>
              </button>

              <button
                onClick={() => setFilterStatus("modified")}
                className={`p-3 rounded-xl border text-left transition-colors ${
                  filterStatus === "modified"
                    ? "bg-amber-950/60 border-amber-700 text-amber-100"
                    : "bg-neutral-900/60 border-neutral-800 text-neutral-400 hover:border-neutral-700"
                }`}
              >
                <div className="tabular-nums text-[11px] uppercase text-amber-400">Modified</div>
                <div className="text-lg font-semibold text-amber-400">
                  {result.summary.modified}
                </div>
                <div className="text-[11px] text-neutral-500">Differing size or hash</div>
              </button>

              <button
                onClick={() => setFilterStatus("only_in_a")}
                className={`p-3 rounded-xl border text-left transition-colors ${
                  filterStatus === "only_in_a"
                    ? "bg-blue-950/60 border-blue-700 text-blue-100"
                    : "bg-neutral-900/60 border-neutral-800 text-neutral-400 hover:border-neutral-700"
                }`}
              >
                <div className="tabular-nums text-[11px] uppercase text-blue-400">Only in A</div>
                <div className="text-lg font-semibold text-blue-400">{result.summary.onlyA}</div>
                <div className="text-[11px] text-neutral-500">Missing in B</div>
              </button>

              <button
                onClick={() => setFilterStatus("only_in_b")}
                className={`p-3 rounded-xl border text-left transition-colors ${
                  filterStatus === "only_in_b"
                    ? "bg-purple-950/60 border-purple-700 text-purple-100"
                    : "bg-neutral-900/60 border-neutral-800 text-neutral-400 hover:border-neutral-700"
                }`}
              >
                <div className="tabular-nums text-[11px] uppercase text-purple-400">Only in B</div>
                <div className="text-lg font-semibold text-purple-400">{result.summary.onlyB}</div>
                <div className="text-[11px] text-neutral-500">Missing in A</div>
              </button>
            </div>

            {/* Filter Search & Export Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[240px]">
                <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  data-page-filter
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && searchQuery) {
                      e.stopPropagation();
                      setSearchQuery("");
                    }
                  }}
                  placeholder="Filter by relative path or file name..."
                  className="w-full pl-9 pr-8 py-1.5 rounded-lg bg-neutral-900 border border-neutral-800 text-xs text-neutral-200 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500/70 transition-colors"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <kbd className="hidden sm:inline-flex items-center px-1 py-px rounded border border-neutral-700 bg-neutral-800 text-[11px] font-mono text-neutral-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none">
                    /
                  </kbd>
                )}
              </div>

              <div className="flex items-center gap-2">
                <span className="tabular-nums text-xs text-neutral-500">
                  {filteredItems.length} of {result.items.length} items
                </span>

                <div className="h-4 w-px bg-neutral-800 mx-1" />

                {/* Export Report Actions */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={exportAsCSV}
                    title="Export comparison diff as CSV file"
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                    <span>CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={exportAsJSON}
                    title="Export complete comparison diff as JSON"
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
                  >
                    <FileCode className="w-3.5 h-3.5 text-amber-400" />
                    <span>JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={exportAsHTML}
                    title="Generate printable HTML comparison report"
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-blue-400" />
                    <span>HTML Report</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Diff Comparison Table */}
            <div className="bg-neutral-900/70 border border-neutral-800 rounded-xl overflow-hidden">
              <div className="grid grid-cols-[1.5fr_100px_1.5fr] text-[12px] font-semibold text-neutral-400 bg-neutral-800/60 px-4 py-2.5 border-b border-neutral-800">
                <div className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-blue-500" />
                  <span className="truncate">Folder A: {result.pathA}</span>
                </div>
                <div className="text-center">Status</div>
                <div className="flex items-center gap-1.5 justify-end">
                  <span className="truncate">Folder B: {result.pathB}</span>
                  <span className="w-2 h-2 rounded-full bg-purple-500" />
                </div>
              </div>

              {filteredItems.length === 0 ? (
                <div className="p-8 text-center text-xs text-neutral-500">
                  No files matching current filter criteria.
                </div>
              ) : (
                <div
                  ref={diffScrollRef}
                  className="h-[min(60vh,560px)] overflow-auto text-xs"
                >
                  <div
                    style={{
                      height: `${diffVirtualizer.getTotalSize()}px`,
                      width: "100%",
                      position: "relative",
                    }}
                  >
                    {diffVirtualizer.getVirtualItems().map((vRow) => {
                      const item = filteredItems[vRow.index];
                      if (!item) return null;
                      return (
                        <div
                          key={item.relPath}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            height: `${vRow.size}px`,
                            transform: `translateY(${vRow.start}px)`,
                          }}
                          className="grid grid-cols-[1.5fr_100px_1.5fr] items-center px-4 border-b border-neutral-800/60 hover:bg-neutral-800/30 transition-colors"
                        >
                          {/* Left: Folder A details */}
                          <div className="min-w-0 pr-3">
                            <div className="tabular-nums text-neutral-200 truncate">{item.relPath}</div>
                            {item.sizeA !== null ? (
                              <div className="text-[11px] text-neutral-500 flex items-center gap-2 mt-0.5 tabular-nums">
                                <span>{formatBytes(item.sizeA)}</span>
                                <span>•</span>
                                <span>{formatDate(item.mtimeA || 0)}</span>
                                {item.hashA && (
                                  <span className="tabular-nums text-neutral-600 truncate max-w-[120px]">
                                    {item.hashA.substring(0, 10)}...
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div className="text-[11px] text-neutral-600 italic">Not present in A</div>
                            )}
                          </div>

                          {/* Center: Status Indicator */}
                          <div className="flex items-center justify-center">
                            {item.status === "identical" && (
                              <div className="flex items-center gap-1.5 text-[12px] font-medium text-emerald-400">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                                <span>Identical</span>
                              </div>
                            )}
                            {item.status === "modified" && (
                              <div className="flex items-center gap-1.5 text-[12px] font-medium text-amber-400">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                                <span>Modified</span>
                              </div>
                            )}
                            {item.status === "only_in_a" && (
                              <div className="flex items-center gap-1.5 text-[12px] font-medium text-blue-400">
                                <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
                                <span>Only in A</span>
                              </div>
                            )}
                            {item.status === "only_in_b" && (
                              <div className="flex items-center gap-1.5 text-[12px] font-medium text-purple-400">
                                <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
                                <span>Only in B</span>
                              </div>
                            )}
                          </div>

                          {/* Right: Folder B details */}
                          <div className="min-w-0 pl-3 text-right">
                            <div className="tabular-nums text-neutral-200 truncate">{item.relPath}</div>
                            {item.sizeB !== null ? (
                              <div className="text-[11px] text-neutral-500 flex items-center gap-2 justify-end mt-0.5 tabular-nums">
                                {item.hashB && (
                                  <span className="tabular-nums text-neutral-600 truncate max-w-[120px]">
                                    {item.hashB.substring(0, 10)}...
                                  </span>
                                )}
                                <span>•</span>
                                <span>{formatDate(item.mtimeB || 0)}</span>
                                <span>•</span>
                                <span>{formatBytes(item.sizeB)}</span>
                              </div>
                            ) : (
                              <div className="text-[11px] text-neutral-600 italic">Not present in B</div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
