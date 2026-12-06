import React, { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { BarChart3, ExternalLink, FileText, Folder, HardDrive } from "lucide-react";
import { getStats, openFile, revealFile, trashFiles } from "../api";
import { Empty } from "../components/Empty";
import { FileDetailModal } from "../components/FileDetailModal";
import { IntegrityHistoryPanel } from "../components/IntegrityHistoryPanel";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { FileRow, Stats as StatsType } from "../types";

const KIND_LABELS: Record<string, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  pdf: "PDFs",
  doc: "Documents",
  archive: "Archives",
  code: "Code",
  other: "Other",
};

export const Stats: React.FC = () => {
  const [stats, setStats] = useState<StatsType | null>(null);
  // Only kinds that have files, biggest first.
  const usedKinds = (stats?.byKind || []).filter((k) => k.count > 0).sort((a, b) => b.bytes - a.bytes);
  const [loading, setLoading] = useState(true);
  const [detailFile, setDetailFile] = useState<FileRow | null>(null);

  const parentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getStats()
      .then((data) => setStats(data))
      .catch((err) => console.error("Failed to fetch stats:", err))
      .finally(() => setLoading(false));
  }, []);

  const largestFiles = stats?.largest ?? [];

  const rowVirtualizer = useVirtualizer({
    count: largestFiles.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 36,
    overscan: 10,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-neutral-500 bg-neutral-950">
        Aggregating storage catalog statistics...
      </div>
    );
  }

  if (!stats || stats.totalFiles === 0) {
    return (
      <div id="page-stats" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200 overflow-y-auto">
        <div className="p-4 border-b border-neutral-800">
          <IntegrityHistoryPanel />
        </div>
        <div className="flex-1 flex items-center justify-center p-6">
          <Empty
            title="No catalog statistics"
            description="Your catalog has no indexed files yet. Scan a volume to generate analytics."
            icon={BarChart3}
          />
        </div>
      </div>
    );
  }

  return (
    <div id="page-stats" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200 overflow-y-auto">
      {/* Top summary stats */}
      <div className="p-4 border-b border-neutral-800 bg-neutral-900/40 shrink-0">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-emerald-950/80 border border-emerald-800/80 flex items-center justify-center text-emerald-400">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider">
                Total Storage
              </div>
              <div className="text-xl font-bold font-mono text-neutral-100">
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
              <div className="text-xl font-bold font-mono text-neutral-100">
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
              <div className="text-xl font-bold font-mono text-neutral-100">
                {usedKinds.length}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Distribution by Kind */}
      <div className="p-4 border-b border-neutral-800 shrink-0">
        <h3 className="text-xs font-semibold text-neutral-300 uppercase tracking-wider mb-3">
          Storage Breakdown by Kind
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {usedKinds.map((k) => {
            const Icon = getKindIcon(k.kind);
            const percent = stats.totalBytes > 0 ? (k.bytes / stats.totalBytes) * 100 : 0;
            return (
              <div
                key={k.kind}
                className="p-3 rounded-lg bg-neutral-900/60 border border-neutral-800/80 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5 capitalize font-medium text-neutral-200">
                    <Icon className="w-3.5 h-3.5 text-neutral-400" />
                    <span>{KIND_LABELS[k.kind] || k.kind}</span>
                  </div>
                  <span className="text-[10px] font-mono text-neutral-500">
                    {percent > 0 && percent < 0.1 ? "<0.1" : percent.toFixed(1)}%
                  </span>
                </div>
                <div className="h-1.5 w-full bg-neutral-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 rounded-full"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono text-neutral-400">
                  <span>{k.count.toLocaleString()} files</span>
                  <span>{formatBytes(k.bytes)}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Cryptographic Integrity Verification History Panel */}
      <div className="p-4 border-b border-neutral-800 shrink-0">
        <IntegrityHistoryPanel />
      </div>

      {/* Largest Files Table (Virtualized) */}
      <div className="flex-1 flex flex-col min-h-0 p-4">
        <div className="flex items-center justify-between mb-3 shrink-0">
          <h3 className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
            Top 50 Largest Files
          </h3>
          <span className="text-xs text-neutral-500 font-mono">
            {largestFiles.length} files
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
                    <div className="w-10 text-neutral-500 font-mono text-[11px]">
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
                        className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Reveal in folder"
                        onClick={() => revealFile(file.id)}
                        className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 cursor-pointer"
                      >
                        <Folder className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      {/* File Detail Modal */}
      <FileDetailModal
        file={detailFile}
        onClose={() => setDetailFile(null)}
        onTrash={async (fileId) => {
          await trashFiles([fileId]);
          setDetailFile(null);
          // Refresh stats
          getStats().then((data) => setStats(data));
        }}
      />
    </div>
  );
};
