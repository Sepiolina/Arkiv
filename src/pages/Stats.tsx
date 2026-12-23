import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  BarChart3,
  ExternalLink,
  FileText,
  Folder,
  HardDrive,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { errorMessage, getStats, openFile, revealFile, trashFiles } from "../api";
import { Empty } from "../components/Empty";
import { Skeleton } from "../components/Skeleton";
import { FileDetailModal } from "../components/FileDetailModal";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { describeReport, notifyCatalogChanged, useCatalogChanged, useToast } from "../toast";
import { FileRow, Kind, Stats as StatsType } from "../types";

const KIND_LABELS: Record<Kind, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  pdf: "PDFs",
  doc: "Documents",
  archive: "Archives",
  code: "Code",
  other: "Other",
};

const KIND_BAR_COLORS: Record<Kind, string> = {
  image: "bg-blue-500",
  video: "bg-purple-500",
  audio: "bg-amber-500",
  pdf: "bg-red-500",
  doc: "bg-sky-500",
  archive: "bg-orange-500",
  code: "bg-emerald-500",
  other: "bg-neutral-500",
};

export const Stats: React.FC = () => {
  const toast = useToast();
  const [stats, setStats] = useState<StatsType | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [detailFile, setDetailFile] = useState<FileRow | null>(null);
  const [selectedKind, setSelectedKind] = useState<Kind | null>(null);

  const parentRef = useRef<HTMLDivElement>(null);

  const loadStats = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const data = await getStats();
        setStats(data);
      } catch (err) {
        console.error("Failed to fetch stats:", err);
        toast.error(`Couldn't load storage stats: ${errorMessage(err)}`);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useEffect(() => {
    void loadStats(false);
  }, [loadStats]);

  useCatalogChanged(() => {
    void loadStats(true);
  });

  // Only kinds that have files, biggest first.
  const usedKinds = useMemo(
    () => (stats?.byKind || []).filter((k) => k.count > 0).sort((a, b) => b.bytes - a.bytes),
    [stats]
  );

  // Reset kind filter if that kind disappears after a refresh/trash.
  useEffect(() => {
    if (selectedKind && !usedKinds.some((k) => k.kind === selectedKind)) {
      setSelectedKind(null);
    }
  }, [selectedKind, usedKinds]);

  const largestFiles = useMemo(() => {
    const all = stats?.largest ?? [];
    if (!selectedKind) return all;
    return all.filter((f) => (f.kind || "other") === selectedKind);
  }, [stats, selectedKind]);

  const rowVirtualizer = useVirtualizer({
    count: largestFiles.length,
    getScrollElement: () => parentRef.current,
    initialRect: { width: 800, height: 420 },
    estimateSize: () => 36,
    overscan: 10,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  if (loading && !stats) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label="Adding up your catalog"
        className="flex-1 flex flex-col gap-4 p-6 bg-neutral-950 overflow-hidden"
      >
        <span className="sr-only">Adding up your catalog…</span>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-20 rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-48 rounded-xl" />
      </div>
    );
  }

  if (!stats || stats.totalFiles === 0) {
    return (
      <div id="page-stats" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200 overflow-y-auto">
        <div className="flex-1 flex items-center justify-center p-6">
          <Empty
            title="Nothing cataloged yet"
            description="Add a folder (Drives › Add a folder) to see what takes up space."
            icon={BarChart3}
          />
        </div>
      </div>
    );
  }

  return (
    <div id="page-stats" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200 overflow-y-auto">
      {/* Top summary stats */}
      <div className="p-4 border-b border-neutral-800 bg-neutral-900/40 shrink-0 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
            Storage Overview
          </span>
          <button
            type="button"
            onClick={() => void loadStats(true)}
            disabled={refreshing}
            title="Refresh storage stats"
            aria-label="Refresh storage stats"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-xs text-neutral-300 hover:text-neutral-100 disabled:opacity-40 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-emerald-950/80 border border-emerald-800/80 flex items-center justify-center text-emerald-400">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider">
                Total Storage
              </div>
              <div className="text-xl font-bold font-mono tabular-nums text-neutral-100">
                {formatBytes(stats.totalBytes)}
              </div>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-blue-950/80 border border-blue-800/80 flex items-center justify-center text-blue-400">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider">
                Total Files
              </div>
              <div className="text-xl font-bold font-mono tabular-nums text-neutral-100">
                {stats.totalFiles.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-purple-950/80 border border-purple-800/80 flex items-center justify-center text-purple-400">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider">
                File types
              </div>
              <div className="text-xl font-bold font-mono tabular-nums text-neutral-100">
                {usedKinds.length}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Distribution by Kind */}
      <div className="p-4 border-b border-neutral-800 shrink-0 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
            Storage Breakdown by Kind
          </h3>
          <span className="text-[11px] text-neutral-500">
            Click a type to filter largest files
          </span>
        </div>

        {/* Stacked multi-segment distribution bar */}
        {stats.totalBytes > 0 && (
          <div className="h-3 w-full rounded-full bg-neutral-800/80 overflow-hidden flex gap-px">
            {usedKinds.map((k) => {
              const percent = (k.bytes / stats.totalBytes) * 100;
              if (percent <= 0) return null;
              const pctLabel = percent < 0.1 ? "<0.1" : percent.toFixed(1);
              return (
                <button
                  key={k.kind}
                  type="button"
                  title={`${KIND_LABELS[k.kind]} · ${formatBytes(k.bytes)} (${pctLabel}%)`}
                  aria-label={`Filter by ${KIND_LABELS[k.kind]}`}
                  onClick={() => setSelectedKind((prev) => (prev === k.kind ? null : k.kind))}
                  style={{ width: `${Math.max(percent, 0.5)}%` }}
                  className={`h-full ${KIND_BAR_COLORS[k.kind]} transition-opacity cursor-pointer ${
                    selectedKind && selectedKind !== k.kind ? "opacity-30 hover:opacity-70" : "opacity-100 hover:brightness-110"
                  }`}
                />
              );
            })}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {usedKinds.map((k) => {
            const Icon = getKindIcon(k.kind);
            const percent = stats.totalBytes > 0 ? (k.bytes / stats.totalBytes) * 100 : 0;
            const active = selectedKind === k.kind;
            return (
              <button
                key={k.kind}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedKind((prev) => (prev === k.kind ? null : k.kind))}
                className={`p-3 rounded-lg border text-left space-y-2 transition-colors cursor-pointer ${
                  active
                    ? "border-emerald-600/80 bg-emerald-950/25"
                    : "bg-neutral-900/60 border-neutral-800/80 hover:border-neutral-700 hover:bg-neutral-900/90"
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5 capitalize font-medium text-neutral-200">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${KIND_BAR_COLORS[k.kind]}`} />
                    <Icon className="w-3.5 h-3.5 text-neutral-400" />
                    <span>{KIND_LABELS[k.kind] || k.kind}</span>
                  </div>
                  <span className="text-[10px] font-mono tabular-nums text-neutral-500">
                    {percent > 0 && percent < 0.1 ? "<0.1" : percent.toFixed(1)}%
                  </span>
                </div>
                <div className="h-1.5 w-full bg-neutral-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full ${KIND_BAR_COLORS[k.kind]}`}
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-neutral-400">
                  <span>{k.count.toLocaleString()} files</span>
                  <span>{formatBytes(k.bytes)}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Largest Files Table (Virtualized) */}
      <div className="flex-1 flex flex-col min-h-[260px] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3 shrink-0">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
              Top 50 Largest Files
            </h3>
            {selectedKind && (
              <button
                type="button"
                onClick={() => setSelectedKind(null)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-950/70 border border-emerald-800/80 text-[11px] text-emerald-300 hover:bg-emerald-900/60 transition-colors cursor-pointer"
              >
                <span>Showing {KIND_LABELS[selectedKind]}</span>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <span className="text-xs text-neutral-500 font-mono tabular-nums">
            {largestFiles.length} {largestFiles.length === 1 ? "file" : "files"}
          </span>
        </div>

        <div className="flex-1 flex flex-col min-h-0 bg-neutral-900/30 border border-neutral-800 rounded-lg overflow-hidden select-none">
          {/* Table Header */}
          <div className="h-8 px-3 bg-neutral-900/90 border-b border-neutral-800 flex items-center text-xs font-semibold text-neutral-400 shrink-0">
            <div className="w-10 font-mono text-neutral-500">#</div>
            <div className="flex-1 px-2 truncate">Name</div>
            <div className="w-20 px-2 uppercase text-[10px]">Kind</div>
            <div className="w-28 text-right px-2">Size</div>
            <div className="w-48 hidden sm:block text-right px-2 whitespace-nowrap">Modified</div>
            <div className="w-16 text-right px-2">Actions</div>
          </div>

          {/* Virtual Rows */}
          {largestFiles.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-6 text-xs text-neutral-500">
              No {selectedKind ? KIND_LABELS[selectedKind].toLowerCase() : "files"} in the top 50 largest files.
            </div>
          ) : (
            <div
              ref={parentRef}
              className="flex-1 overflow-auto divide-y divide-neutral-900/60 font-mono text-xs"
            >
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                }}
              >
                {virtualItems.map((virtualRow) => {
                  const file = largestFiles[virtualRow.index];
                  const Icon = getKindIcon(file.kind);

                  return (
                    <div
                      key={file.id}
                      onClick={() => setDetailFile(file)}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      className="flex items-center px-3 hover:bg-neutral-900/90 cursor-pointer group transition-colors"
                    >
                      <div className="w-10 text-neutral-500 font-mono text-[11px] tabular-nums">
                        {virtualRow.index + 1}
                      </div>

                      <div className="flex-1 flex items-center gap-2 px-2 min-w-0 font-sans">
                        <Icon className="w-4 h-4 text-neutral-400 group-hover:text-emerald-400 shrink-0 transition-colors" />
                        <span className="truncate font-medium text-neutral-200">
                          {file.name}
                        </span>
                      </div>

                      <div className="w-20 px-2 uppercase text-[10px] text-neutral-400 font-mono">
                        {file.kind || "other"}
                      </div>

                      <div className="w-28 text-right px-2 font-mono tabular-nums text-emerald-400 font-medium">
                        {formatBytes(file.size)}
                      </div>

                      <div className="w-48 hidden sm:block text-right px-2 text-neutral-400 text-[11px] font-mono tabular-nums whitespace-nowrap">
                        {formatDate(file.mtimeNs)}
                      </div>

                      <div
                        className="w-16 flex items-center justify-end gap-1 px-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          title="Open file"
                          onClick={() => openFile(file.id)}
                          className="p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Reveal in folder"
                          onClick={() => revealFile(file.id)}
                          className="p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 cursor-pointer"
                        >
                          <Folder className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* File Detail Modal */}
      <FileDetailModal
        file={detailFile}
        onClose={() => setDetailFile(null)}
        onTrash={async (fileId) => {
          try {
            const report = await trashFiles([fileId]);
            setDetailFile(null);
            const msg = describeReport("Moved to safe trash:", report);
            if (report.failed > 0) {
              toast.error(msg, { undoBatch: report.ok > 0 ? report.batch : undefined });
            } else {
              toast.success(msg, { undoBatch: report.ok > 0 ? report.batch : undefined });
            }
            notifyCatalogChanged();
            await loadStats(true);
          } catch (err) {
            toast.error(`Trash failed: ${errorMessage(err)}`);
          }
        }}
      />
    </div>
  );
};
