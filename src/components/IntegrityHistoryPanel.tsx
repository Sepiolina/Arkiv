import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  Clock,
  Download,
  Folder,
  FolderCheck,
  Play,
  RotateCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  clearIntegrityHistory,
  deleteIntegrityRecord,
  getIntegrityHistory,
  listRoots,
  verifyDirectory,
  verifyRoot,
} from "../api";
import { ListSkeleton } from "./Skeleton";
import { formatDate } from "../format";
import { IntegrityHistoryRecord, IntegrityStatus, Root } from "../types";

interface Props {
  className?: string;
}

export const IntegrityHistoryPanel: React.FC<Props> = ({ className = "" }) => {
  const [history, setHistory] = useState<IntegrityHistoryRecord[]>([]);
  const [roots, setRoots] = useState<Root[]>([]);
  const [loading, setLoading] = useState(true);
  const [isVerifying, setIsVerifying] = useState(false);
  const [selectedRootId, setSelectedRootId] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "pass" | "fail">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const loadData = async () => {
    try {
      const [h, r] = await Promise.all([getIntegrityHistory(), listRoots()]);
      setHistory(h);
      setRoots(r);
    } catch (err) {
      console.error("Failed to load integrity history:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleRunVerification = async () => {
    setIsVerifying(true);
    try {
      if (selectedRootId === "all") {
        await verifyRoot(0);
      } else {
        const rootIdNum = parseInt(selectedRootId, 10);
        const targetRoot = roots.find((r) => r.id === rootIdNum);
        if (targetRoot) {
          await verifyDirectory(targetRoot.relPath, targetRoot.id);
        } else {
          await verifyRoot(rootIdNum);
        }
      }
      const updated = await getIntegrityHistory();
      setHistory(updated);
    } catch (err) {
      console.error("Verification scan failed:", err);
    } finally {
      setIsVerifying(false);
    }
  };

  const handleReverifyDirectory = async (record: IntegrityHistoryRecord, e: React.MouseEvent) => {
    e.stopPropagation();
    setIsVerifying(true);
    try {
      await verifyDirectory(record.directoryPath, record.rootId);
      const updated = await getIntegrityHistory();
      setHistory(updated);
    } catch (err) {
      console.error("Re-verification failed:", err);
    } finally {
      setIsVerifying(false);
    }
  };

  const handleDeleteRecord = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteIntegrityRecord(id);
    setHistory((prev) => prev.filter((item) => item.id !== id));
    if (expandedId === id) setExpandedId(null);
  };

  const handleClearHistory = async () => {
    await clearIntegrityHistory();
    setHistory([]);
    setConfirmClear(false);
    setExpandedId(null);
  };

  const handleExportCSV = () => {
    const recordsToExport = filteredHistory.length > 0 ? filteredHistory : history;
    if (recordsToExport.length === 0) return;

    const escapeCsv = (val: string | number | undefined | null): string => {
      if (val === undefined || val === null) return "";
      const str = String(val);
      if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const headers = [
      "Scan ID",
      "Timestamp (ISO)",
      "Timestamp (Formatted)",
      "Directory Name",
      "Directory Path",
      "Status",
      "Total Checked",
      "OK Count",
      "Changed Count",
      "Missing Count",
      "Unreadable Count",
      "Algorithm",
      "Duration (ms)",
      "Changed Files",
      "Missing Files",
    ];

    const rows = recordsToExport.map((item) => [
      item.id,
      new Date(item.timestamp).toISOString(),
      formatDate(item.timestamp * 1000000),
      item.directoryName,
      item.directoryPath,
      item.status.toUpperCase(),
      item.checkedCount,
      item.okCount,
      item.changedCount,
      item.missingCount,
      item.unreadableCount,
      item.algorithm,
      item.durationMs,
      item.changedPaths ? item.changedPaths.join("; ") : "",
      item.missingPaths ? item.missingPaths.join("; ") : "",
    ]);

    const csvContent = [
      headers.map(escapeCsv).join(","),
      ...rows.map((row) => row.map(escapeCsv).join(",")),
    ].join("\r\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const dateStr = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.setAttribute("download", `arkiv_integrity_history_${dateStr}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Filtered and chronologically sorted (newest first)
  const filteredHistory = useMemo(() => {
    return history
      .filter((item) => {
        if (statusFilter !== "all" && item.status !== statusFilter) return false;
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        return (
          item.directoryName.toLowerCase().includes(q) ||
          item.directoryPath.toLowerCase().includes(q) ||
          item.algorithm.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.timestamp - a.timestamp);
  }, [history, statusFilter, searchQuery]);

  const totalScans = history.length;
  const passedScans = history.filter((h) => h.status === "pass").length;
  const failedScans = history.filter((h) => h.status === "fail").length;
  const passRate = totalScans > 0 ? ((passedScans / totalScans) * 100).toFixed(0) : "0";

  return (
    <div
      className={`border border-neutral-800 rounded-xl bg-neutral-900/40 flex flex-col overflow-hidden ${className}`}
    >
      {/* Panel Header */}
      <div className="p-4 border-b border-neutral-800 bg-neutral-900/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-neutral-100 tracking-tight">
              Past checks
            </h3>
            {totalScans > 0 && (
              <span className="tabular-nums text-[12px] text-neutral-400">
                {totalScans} {totalScans === 1 ? "scan" : "scans"} · {passRate}% Pass Rate
              </span>
            )}
          </div>
          <p className="text-xs text-neutral-400 mt-0.5">
            Check that your files haven't changed or been corrupted since they were cataloged
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 bg-neutral-950 border border-neutral-800 rounded-lg px-2 py-1">
            <Folder className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
            <select
              value={selectedRootId}
              onChange={(e) => setSelectedRootId(e.target.value)}
              className="bg-transparent text-xs text-neutral-200 focus:outline-none cursor-pointer pr-1"
              disabled={isVerifying}
            >
              <option value="all" className="bg-neutral-900 text-neutral-200">
                All folders ({roots.length > 0 ? `${roots.length}` : "none yet"})
              </option>
              {roots.map((r) => (
                <option key={r.id} value={r.id.toString()} className="bg-neutral-900 text-neutral-200">
                  {r.alias || r.relPath}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={handleRunVerification}
            disabled={isVerifying}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg text-xs font-medium cursor-pointer transition-colors shadow-sm"
          >
            {isVerifying ? (
              <>
                <RotateCw className="w-3.5 h-3.5 animate-spin" />
                <span>Verifying...</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Check files</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleExportCSV}
            disabled={totalScans === 0}
            title={
              totalScans === 0
                ? "No verification logs to export"
                : `Export ${filteredHistory.length} audit scan ${filteredHistory.length === 1 ? "log" : "logs"} to CSV`
            }
            className="flex items-center gap-1.5 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40 disabled:cursor-not-allowed text-neutral-200 border border-neutral-700 rounded-lg text-xs font-medium cursor-pointer transition-colors shadow-sm"
          >
            <Download className="w-3.5 h-3.5 text-neutral-300" />
            <span>Export CSV</span>
          </button>

          {totalScans > 0 && (
            confirmClear ? (
              <div className="flex items-center gap-1 bg-red-950/60 border border-red-800/80 rounded-lg p-0.5 text-xs">
                <span className="text-[12px] text-red-300 px-2">Clear all?</span>
                <button
                  type="button"
                  onClick={handleClearHistory}
                  className="px-2 py-1 bg-red-600 hover:bg-red-500 text-white rounded font-medium cursor-pointer"
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="px-2 py-1 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 rounded cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                title="Clear all integrity verification logs"
                className="p-1.5 text-neutral-400 hover:text-red-400 hover:bg-neutral-800 rounded-lg cursor-pointer transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )
          )}
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="px-4 py-2.5 bg-neutral-950/60 border-b border-neutral-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 text-xs">
        {/* Status Segmented Buttons */}
        <div className="flex items-center gap-1 p-0.5 bg-neutral-900 border border-neutral-800 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setStatusFilter("all")}
            className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
              statusFilter === "all"
                ? "bg-neutral-800 text-neutral-100 shadow-sm"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
          >
            All ({totalScans})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("pass")}
            className={`px-2.5 py-1 rounded-md font-medium transition-colors flex items-center gap-1 cursor-pointer ${
              statusFilter === "pass"
                ? "bg-emerald-950/80 border border-emerald-800/80 text-emerald-300"
                : "text-neutral-400 hover:text-emerald-400"
            }`}
          >
            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
            <span>Passed ({passedScans})</span>
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("fail")}
            className={`px-2.5 py-1 rounded-md font-medium transition-colors flex items-center gap-1 cursor-pointer ${
              statusFilter === "fail"
                ? "bg-rose-950/80 border border-rose-800/80 text-rose-300"
                : "text-neutral-400 hover:text-rose-400"
            }`}
          >
            <AlertTriangle className="w-3 h-3 text-rose-400" />
            <span>Failed ({failedScans})</span>
          </button>
        </div>

        {/* Search Field */}
        <div className="relative min-w-[200px]">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500" />
          <input
            type="text"
            placeholder="Filter by directory path..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-neutral-900 border border-neutral-800 rounded-lg pl-8 pr-3 py-1 text-xs text-neutral-200 placeholder-neutral-500 focus:outline-none focus:border-neutral-700"
          />
        </div>
      </div>

      {/* History List or Empty State */}
      <div className="flex-1 min-h-[160px] max-h-[380px] overflow-y-auto divide-y divide-neutral-900">
        {loading ? (
          <div className="p-4">
            <ListSkeleton rows={4} label="Loading integrity verification records" />
          </div>
        ) : filteredHistory.length === 0 ? (
          <div className="p-8 text-center flex flex-col items-center justify-center">
            {totalScans === 0 ? (
              <>
                <div className="w-10 h-10 rounded-full bg-neutral-900 border border-neutral-800 flex items-center justify-center text-neutral-400 mb-2">
                  <ShieldCheck className="w-5 h-5 text-neutral-400" />
                </div>
                <h4 className="text-xs font-semibold text-neutral-300 mb-1">
                  No checks yet
                </h4>
                <p className="text-xs text-neutral-500 max-w-sm mb-3">
                  The first check records a fingerprint of every file. Later checks report any file whose content changed, went missing or can't be read.
                </p>
                <button
                  type="button"
                  onClick={handleRunVerification}
                  disabled={isVerifying}
                  className="px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 rounded-lg text-xs font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5"
                >
                  <Play className="w-3 h-3 fill-current text-emerald-400" />
                  <span>Run the first check</span>
                </button>
              </>
            ) : (
              <>
                <p className="text-xs text-neutral-400 mb-2">
                  No verification scans match the selected filter or search query.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("all");
                    setSearchQuery("");
                  }}
                  className="text-xs text-emerald-400 hover:underline cursor-pointer"
                >
                  Reset filters
                </button>
              </>
            )}
          </div>
        ) : (
          filteredHistory.map((item) => {
            const isPass = item.status === "pass";
            const isExpanded = expandedId === item.id;
            const hasAnomalies = item.changedCount > 0 || item.missingCount > 0 || item.unreadableCount > 0;

            return (
              <div
                key={item.id}
                onClick={() => setExpandedId(isExpanded ? null : item.id)}
                className="p-3.5 hover:bg-neutral-900/60 transition-colors cursor-pointer group"
              >
                <div className="flex items-start sm:items-center justify-between gap-3">
                  {/* Left: Status icon & Directory details */}
                  <div className="flex items-start sm:items-center gap-3 min-w-0">
                    <div
                      className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${
                        isPass
                          ? "bg-emerald-950/60 border-emerald-800/80 text-emerald-400"
                          : "bg-rose-950/60 border-rose-800/80 text-rose-400"
                      }`}
                    >
                      {isPass ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <XCircle className="w-4 h-4" />
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-xs text-neutral-200 truncate">
                          {item.directoryName}
                        </span>

                        {/* Status Label (Clean unboxed with typographic separator) */}
                        <span aria-hidden="true" className="text-neutral-600">·</span>
                        <span
                          className={`tabular-nums text-[12px] font-bold tracking-wider ${
                            isPass ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {isPass ? "PASS" : "FAIL"}
                        </span>

                        <span aria-hidden="true" className="text-neutral-600">·</span>
                        <span className="tabular-nums text-[12px] text-neutral-400">
                          {item.checkedCount.toLocaleString()} {item.checkedCount === 1 ? "file" : "files"}
                        </span>

                        <span aria-hidden="true" className="text-neutral-600">·</span>
                        <span className="tabular-nums text-[11px] text-neutral-500">
                          {item.algorithm} ({item.durationMs}ms)
                        </span>
                      </div>

                      {/* Path and timestamp */}
                      <div className="tabular-nums flex items-center gap-2 text-[12px] text-neutral-400 mt-0.5 truncate">
                        <span className="truncate text-neutral-500">{item.directoryPath}</span>
                        <span aria-hidden="true" className="text-neutral-700">·</span>
                        <span className="shrink-0 text-neutral-400 flex items-center gap-1">
                          <Clock className="w-3 h-3 text-neutral-500" />
                          {formatDate(item.timestamp * 1000000)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Right: Metrics & Actions */}
                  <div className="flex items-center gap-3 shrink-0">
                    {/* Breakdown metrics */}
                    <div className="tabular-nums hidden md:flex items-center gap-3 text-right text-[12px]">
                      <div>
                        <div className="text-neutral-500 text-[11px] uppercase">Valid</div>
                        <div className="text-emerald-400 font-semibold">{item.okCount}</div>
                      </div>
                      {item.changedCount > 0 && (
                        <div>
                          <div className="text-neutral-500 text-[11px] uppercase">Changed</div>
                          <div className="text-rose-400 font-semibold">{item.changedCount}</div>
                        </div>
                      )}
                      {item.missingCount > 0 && (
                        <div>
                          <div className="text-neutral-500 text-[11px] uppercase">Missing</div>
                          <div className="text-amber-400 font-semibold">{item.missingCount}</div>
                        </div>
                      )}
                    </div>

                    {/* Row action buttons */}
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => handleReverifyDirectory(item, e)}
                        title="Re-run verification for this directory"
                        className="p-1 text-neutral-400 hover:text-emerald-400 hover:bg-neutral-800 rounded cursor-pointer transition-colors"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleDeleteRecord(item.id, e)}
                        title="Delete log record"
                        className="p-1 text-neutral-400 hover:text-rose-400 hover:bg-neutral-800 rounded cursor-pointer transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Expanded Anomaly Details */}
                {isExpanded && (
                  <div className="tabular-nums mt-3 pt-3 border-t border-neutral-800/80 text-xs bg-neutral-950/40 p-3 rounded-lg space-y-2">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
                      <div className="p-2 rounded bg-neutral-900 border border-neutral-800">
                        <div className="text-neutral-500 text-[11px]">TOTAL CHECKED</div>
                        <div className="text-neutral-200 text-sm font-semibold">{item.checkedCount}</div>
                      </div>
                      <div className="p-2 rounded bg-neutral-900 border border-neutral-800">
                        <div className="text-neutral-500 text-[11px]">INTEGRITY MATCH (OK)</div>
                        <div className="text-emerald-400 text-sm font-semibold">{item.okCount}</div>
                      </div>
                      <div className="p-2 rounded bg-neutral-900 border border-neutral-800">
                        <div className="text-neutral-500 text-[11px]">CHECKSUM MISMATCH</div>
                        <div className={`${item.changedCount > 0 ? "text-rose-400" : "text-neutral-400"} text-sm font-semibold`}>
                          {item.changedCount}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-neutral-900 border border-neutral-800">
                        <div className="text-neutral-500 text-[11px]">MISSING FILES</div>
                        <div className={`${item.missingCount > 0 ? "text-amber-400" : "text-neutral-400"} text-sm font-semibold`}>
                          {item.missingCount}
                        </div>
                      </div>
                    </div>

                    {item.missingPaths && item.missingPaths.length > 0 && (
                      <div className="mt-2 text-rose-300">
                        <div className="text-[12px] font-semibold text-rose-400 mb-1 flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" />
                          <span>Missing or Unreachable Files ({item.missingPaths.length}):</span>
                        </div>
                        <ul className="list-disc list-inside text-[12px] text-neutral-400 max-h-24 overflow-y-auto space-y-0.5">
                          {item.missingPaths.map((p, idx) => (
                            <li key={idx} className="truncate">{p}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {item.changedPaths && item.changedPaths.length > 0 && (
                      <div className="mt-2 text-amber-300">
                        <div className="text-[12px] font-semibold text-amber-400 mb-1 flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" />
                          <span>Modified / Changed Checksums ({item.changedPaths.length}):</span>
                        </div>
                        <ul className="list-disc list-inside text-[12px] text-neutral-400 max-h-24 overflow-y-auto space-y-0.5">
                          {item.changedPaths.map((p, idx) => (
                            <li key={idx} className="truncate">{p}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {!hasAnomalies && (
                      <div className="text-[12px] text-emerald-400 flex items-center gap-1.5 pt-1">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>All {item.checkedCount} files verified matching their registered cryptographic baseline hashes.</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
