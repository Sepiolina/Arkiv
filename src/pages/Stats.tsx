import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  BarChart3,
  ExternalLink,
  Folder,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { errorMessage, getStats, openFile, revealFile, trashFiles } from "../api";
import { Confirm } from "../components/Confirm";
import { Empty } from "../components/Empty";
import { Skeleton } from "../components/Skeleton";
import { SystemFilesToggle } from "../components/SystemFilesToggle";
import { FileThumb } from "../components/FileThumb";
import { FileDetailModal } from "../components/FileDetailModal";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { openLook } from "../quickLook";
import { useLeaveOutSystemFiles } from "../systemFilter";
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
  const [toTrash, setToTrash] = useState<FileRow | null>(null);
  const [leaveOutSystem] = useLeaveOutSystemFiles();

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

  const { largestFiles, systemIds } = useMemo(() => {
    const all = stats?.largest ?? [];
    const own = stats?.largestOwn ?? all;
    const ownIds = new Set(own.map((f) => f.id));
    const list = leaveOutSystem ? own : all;
    return {
      largestFiles: selectedKind ? list.filter((f) => (f.kind || "other") === selectedKind) : list,
      systemIds: new Set(all.filter((f) => !ownIds.has(f.id)).map((f) => f.id)),
    };
  }, [stats, selectedKind, leaveOutSystem]);

  const trash = async (fileId: number) => {
    try {
      const report = await trashFiles([fileId]);
      setDetailFile(null);
      const msg = describeReport("Moved to the trash:", report);
      const undo = { undoBatch: report.ok > 0 ? report.batch : undefined };
      if (report.failed > 0) toast.error(msg, undo);
      else toast.success(msg, undo);
      notifyCatalogChanged();
    } catch (err) {
      toast.error(`Trash failed: ${errorMessage(err)}`);
    }
  };

  const rowVirtualizer = useVirtualizer({
    count: largestFiles.length,
    getScrollElement: () => parentRef.current,
    initialRect: { width: 800, height: 420 },
    estimateSize: () => 52,
    overscan: 10,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  if (loading && !stats) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label="Adding up your catalog"
        className="late flex-1 flex flex-col gap-4 p-6 bg-neutral-950 overflow-hidden"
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
      {/* What it adds up to */}
      <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-900/50 shrink-0 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-neutral-100 leading-tight tabular-nums">
              Everything takes {formatBytes(stats.totalBytes)}
            </h2>
            <p className="text-xs text-neutral-400 mt-0.5 tabular-nums">
              {stats.totalFiles.toLocaleString()} {stats.totalFiles === 1 ? "file" : "files"}. Click a type to see its biggest files.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadStats(true)}
            disabled={refreshing}
            title="Add up again"
            aria-label="Add up again"
            className="p-2 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100 disabled:opacity-40 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
          </button>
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

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="File types">
          {usedKinds.map((k) => {
            const Icon = getKindIcon(k.kind);
            const active = selectedKind === k.kind;
            return (
              <button
                key={k.kind}
                type="button"
                aria-pressed={active}
                title={`${k.count.toLocaleString()} ${k.count === 1 ? "file" : "files"}`}
                onClick={() => setSelectedKind((prev) => (prev === k.kind ? null : k.kind))}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                  active
                    ? "border-emerald-600/80 bg-emerald-950/40 text-emerald-300"
                    : "bg-neutral-900 border-neutral-800 text-neutral-200 hover:border-neutral-700"
                }`}
              >
                <span className={`w-2 h-2 rounded-full shrink-0 ${KIND_BAR_COLORS[k.kind]}`} />
                <Icon className="w-3.5 h-3.5 text-neutral-400" />
                <span className="font-medium">{KIND_LABELS[k.kind] || k.kind}</span>
                <span className="text-neutral-400 tabular-nums">{formatBytes(k.bytes)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Largest Files Table (Virtualized) */}
      <div className="flex-1 flex flex-col min-h-[260px] p-4">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-3 shrink-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-neutral-100">Biggest files</h3>
            {selectedKind && (
              <button
                type="button"
                onClick={() => setSelectedKind(null)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-950/70 border border-emerald-800/80 text-[12px] text-emerald-300 hover:bg-emerald-900/60 transition-colors cursor-pointer"
              >
                <span>Showing {KIND_LABELS[selectedKind]}</span>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <SystemFilesToggle
            hint={leaveOutSystem ? undefined : "System and app files are marked. Better leave those alone."}
          />
        </div>

        <div className="flex-1 flex flex-col min-h-0 bg-neutral-900/30 border border-neutral-800 rounded-lg overflow-hidden select-none">
          {/* Table Header */}
          <div className="h-8 px-3 bg-neutral-900/90 border-b border-neutral-800 flex items-center text-xs font-semibold text-neutral-400 shrink-0">
            <div className="tabular-nums w-10 text-neutral-500 hidden sm:block">#</div>
            <div className="flex-1 px-2 truncate">Name</div>
            <div className="w-24 px-2 hidden sm:block">Type</div>
            <div className="w-28 text-right px-2">Size</div>
            <div className="w-48 hidden lg:block text-right px-2 whitespace-nowrap">Changed</div>
            <div className="w-24" />
          </div>

          {/* Virtual Rows */}
          {largestFiles.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-6 text-xs text-neutral-500">
              {selectedKind ? `No ${KIND_LABELS[selectedKind].toLowerCase()} among your 50 biggest files.` : "No files of your own here."}
            </div>
          ) : (
            <div
              ref={parentRef}
              className="tabular-nums flex-1 overflow-auto divide-y divide-neutral-900/60 text-xs"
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
                      <div className="w-10 hidden sm:block text-neutral-500 text-[12px] tabular-nums">
                        {virtualRow.index + 1}
                      </div>

                      <div className="flex-1 flex items-center gap-2 px-2 min-w-0 font-sans">
                        <FileThumb
                          file={file}
                          className="w-10 h-10 rounded-md"
                          iconClassName="w-5 h-5 text-neutral-400 group-hover:text-emerald-400 transition-colors"
                          onLook={() => openLook(largestFiles, file)}
                        />
                        <span className="truncate font-medium text-neutral-200">
                          {file.name}
                        </span>
                        <span className="truncate text-[12px] text-neutral-500 hidden md:inline">{file.parentPath}</span>
                        {systemIds.has(file.id) && (
                          <span className="shrink-0 px-1.5 py-px rounded bg-amber-950/60 border border-amber-800/70 text-[11px] text-amber-300">
                            System or app
                          </span>
                        )}
                      </div>

                      <div className="w-24 px-2 hidden sm:block text-[12px] text-neutral-400 font-sans">
                        {KIND_LABELS[file.kind || "other"]}
                      </div>

                      <div className="w-28 text-right px-2 tabular-nums text-emerald-400 font-medium">
                        {formatBytes(file.size)}
                      </div>

                      <div className="w-48 hidden lg:block text-right px-2 text-neutral-400 text-[12px] tabular-nums whitespace-nowrap">
                        {formatDate(file.mtimeNs)}
                      </div>

                      <div
                        className="w-24 flex items-center justify-end gap-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          title="Open file"
                          aria-label={`Open ${file.name}`}
                          onClick={() => openFile(file.id)}
                          className="p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Show in folder"
                          aria-label={`Show ${file.name} in folder`}
                          onClick={() => revealFile(file.id)}
                          className="p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 cursor-pointer"
                        >
                          <Folder className="w-3.5 h-3.5" />
                        </button>
                        {!systemIds.has(file.id) && (
                          <button
                            type="button"
                            title="Move to the trash…"
                            aria-label={`Move ${file.name} to the trash`}
                            disabled={file.offline}
                            onClick={() => setToTrash(file)}
                            className="p-1 rounded text-neutral-400 hover:text-red-400 hover:bg-red-950/40 disabled:opacity-40 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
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

      {/* File Detail Modal */}
      <FileDetailModal
        file={detailFile}
        onClose={() => setDetailFile(null)}
        onTrash={(fileId) => void trash(fileId)}
      />

      <Confirm
        open={toTrash !== null}
        title={`Move “${toTrash?.name ?? ""}” to the trash?`}
        description={`${formatBytes(toTrash?.size ?? 0)}. You can undo this. The space comes back when you empty Arkiv's trash.`}
        confirmLabel="Move to the trash"
        isDestructive
        itemsPreview={toTrash ? [{ name: toTrash.name, size: toTrash.size, file: toTrash }] : undefined}
        onCancel={() => setToTrash(null)}
        onConfirm={() => {
          const f = toTrash;
          setToTrash(null);
          if (f) void trash(f.id);
        }}
      />
    </div>
  );
};
