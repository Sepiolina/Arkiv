import React, { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ExternalLink, Folder } from "lucide-react";
import { getThumb, openFile, revealFile } from "../api";
import { formatBytes, getKindIcon } from "../format";
import { FileRow, Tag } from "../types";

interface FileGridProps {
  files: FileRow[];
  selectedIds?: Set<number>;
  onToggleSelect?: (id: number, isShift?: boolean) => void;
  onRowClick?: (file: FileRow) => void;
  onContextMenu?: (file: FileRow, e: React.MouseEvent) => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  tags?: Tag[];
  onOpenFolder?: (path: string) => void;
}

export const FileGrid: React.FC<FileGridProps> = ({
  files,
  selectedIds = new Set(),
  onToggleSelect,
  onRowClick,
  onContextMenu,
  hasMore = false,
  onLoadMore,
  isLoadingMore = false,
  tags = [],
  onOpenFolder,
}) => {
  const parentRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(4);
  const [thumbUrls, setThumbUrls] = useState<Record<number, string>>({});

  // Responsive grid calculation based on parent width
  useEffect(() => {
    const el = parentRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.contentRect.width;
        if (width < 480) setColumns(2);
        else if (width < 768) setColumns(3);
        else if (width < 1024) setColumns(4);
        else if (width < 1440) setColumns(6);
        else setColumns(8);
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Fetch thumbnails lazily for files that have thumbnails
  useEffect(() => {
    files.forEach(async (f) => {
      if (f.hasThumb && !thumbUrls[f.id]) {
        const url = await getThumb(f.id);
        if (url) {
          setThumbUrls((prev) => ({ ...prev, [f.id]: url }));
        }
      }
    });
  }, [files, thumbUrls]);

  const rowCount = Math.ceil(files.length / columns);
  const totalCount = hasMore ? rowCount + 1 : rowCount;

  const rowVirtualizer = useVirtualizer({
    count: totalCount,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 160,
    overscan: 5,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    const lastRow = virtualRows[virtualRows.length - 1];
    if (!lastRow) return;

    if (lastRow.index >= rowCount - 1 && hasMore && !isLoadingMore && onLoadMore) {
      onLoadMore();
    }
  }, [virtualRows, rowCount, hasMore, isLoadingMore, onLoadMore]);

  return (
    <div
      ref={parentRef}
      className="flex-1 overflow-auto p-3 bg-neutral-950 border border-neutral-800/80 rounded-lg select-none"
    >
      <div
        style={{
          height: `${rowVirtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {virtualRows.map((virtualRow) => {
          const isLoaderRow = virtualRow.index >= rowCount;

          if (isLoaderRow) {
            return (
              <div
                key="grid-loader-row"
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  height: `${virtualRow.size}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                className="flex items-center justify-center text-xs text-neutral-500"
              >
                Loading more items...
              </div>
            );
          }

          const startIndex = virtualRow.index * columns;
          const rowFiles = files.slice(startIndex, startIndex + columns);

          return (
            <div
              key={virtualRow.index}
              className="grid gap-3"
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: `${virtualRow.size}px`,
                transform: `translateY(${virtualRow.start}px)`,
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              }}
            >
              {rowFiles.map((file) => {
                const isSelected = selectedIds.has(file.id);
                const Icon = getKindIcon(file.kind);
                const thumb = thumbUrls[file.id];

                return (
                  <div
                    key={file.id}
                    onClick={(e) => {
                      if (e.shiftKey || e.ctrlKey || e.metaKey) {
                        e.preventDefault();
                        onToggleSelect?.(file.id, e.shiftKey);
                      } else {
                        onRowClick?.(file);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onContextMenu?.(file, e);
                    }}
                    className={`relative flex flex-col rounded-lg border p-2 bg-neutral-900/60 hover:bg-neutral-800/70 transition-all cursor-pointer group ${
                      isSelected
                        ? "border-emerald-500/80 bg-emerald-950/30 ring-1 ring-emerald-500/40"
                        : "border-neutral-800/70"
                    } ${file.offline ? "opacity-60" : ""}`}
                  >
                    {/* Checkbox */}
                    {onToggleSelect && (
                      <div
                        className="absolute top-2 left-2 z-10"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          className="w-3.5 h-3.5 rounded border-neutral-700 bg-neutral-800 text-emerald-500 focus:ring-0 focus:ring-offset-0 cursor-pointer shadow-md"
                          checked={isSelected}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleSelect(file.id, e.shiftKey);
                          }}
                          onChange={() => {}}
                          title={isSelected ? "Deselect item (Shift-click for range)" : "Select item (Shift-click for range)"}
                        />
                      </div>
                    )}

                    {/* Action buttons on hover */}
                    <div
                      className="absolute top-2 right-2 z-10 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        title="Open file"
                        onClick={() => openFile(file.id)}
                        className="p-1 rounded bg-neutral-900/90 border border-neutral-700 text-neutral-300 hover:text-white"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        title="Reveal in folder"
                        onClick={() => revealFile(file.id)}
                        className="p-1 rounded bg-neutral-900/90 border border-neutral-700 text-neutral-300 hover:text-white"
                      >
                        <Folder className="w-3 h-3" />
                      </button>
                    </div>

                    {/* Thumbnail / Icon Container */}
                    <div className="w-full h-24 rounded bg-neutral-950 border border-neutral-800/60 flex items-center justify-center overflow-hidden mb-2">
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={file.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Icon className="w-8 h-8 text-neutral-500 group-hover:text-emerald-400 transition-colors" />
                      )}
                    </div>

                    {/* File Info */}
                    <div className="min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className="text-xs font-medium text-neutral-200 truncate"
                          title={file.name}
                        >
                          {file.name}
                        </span>
                        {file.tagIds && file.tagIds.length > 0 && tags.length > 0 && (
                          <div className="flex items-center gap-0.5 shrink-0">
                            {file.tagIds.slice(0, 3).map((tid) => {
                              const t = tags.find((tag) => tag.id === tid);
                              if (!t) return null;
                              return (
                                <span
                                  key={tid}
                                  className="w-1.5 h-1.5 rounded-full shrink-0 shadow-xs"
                                  style={{ backgroundColor: t.color || "#10b981" }}
                                  title={`${t.category ? `${t.category} • ` : ""}${t.name}`}
                                />
                              );
                            })}
                            {file.tagIds.length > 3 && (
                              <span className="text-[8px] text-neutral-500 font-mono">
                                +{file.tagIds.length - 3}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-neutral-400 font-mono mt-1">
                        <span>{file.kind || "other"}</span>
                        <span>{formatBytes(file.size)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
};
