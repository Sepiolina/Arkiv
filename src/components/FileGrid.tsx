import React, { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ExternalLink, Folder } from "lucide-react";
import { openFile, revealFile } from "../api";
import { startFileDrag } from "../dnd";
import { getCachedThumb, requestThumbs, subscribeThumbs } from "../thumbLoader";
import { formatBytes, getKindIcon } from "../format";
import { FileRow, Tag } from "../types";
import { ErrorState } from "./ErrorState";
import { Skeleton, SkeletonCard, TopProgress } from "./Skeleton";

const EMPTY_SET: ReadonlySet<number> = new Set();

interface FileGridProps {
  files: FileRow[];
  selectedIds?: Set<number>;
  onToggleSelect?: (id: number, isShift?: boolean) => void;
  onRowClick?: (file: FileRow) => void;
  /** Double-click; defaults to opening the file with its app. */
  onRowDoubleClick?: (file: FileRow) => void;
  onContextMenu?: (file: FileRow, e: React.MouseEvent) => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  loadMoreError?: string | null;
  onRetryLoadMore?: () => void;
  refreshing?: boolean;
  tags?: Tag[];
  onOpenFolder?: (path: string) => void;
}

export const FileGrid: React.FC<FileGridProps> = ({
  files,
  selectedIds = EMPTY_SET as Set<number>,
  onToggleSelect,
  onRowClick,
  onRowDoubleClick,
  onContextMenu,
  hasMore = false,
  onLoadMore,
  isLoadingMore = false,
  loadMoreError = null,
  onRetryLoadMore,
  refreshing = false,
  tags = [],
  onOpenFolder,
}) => {
  const parentRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(4);
  const tagById = useMemo(() => {
    const m = new Map<number, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  // Re-render when the shared thumbnail cache receives new images.
  const [, bumpThumbs] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeThumbs(bumpThumbs), []);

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

  const rowCount = Math.ceil(files.length / columns);
  const showTail = hasMore || !!loadMoreError;
  const totalCount = showTail ? rowCount + 1 : rowCount;

  const rowVirtualizer = useVirtualizer({
    count: totalCount,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 172,
    overscan: 3,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();

  // Only request thumbnails for rows that are actually on screen.
  const firstVisible = virtualRows.length ? virtualRows[0].index : 0;
  const lastVisible = virtualRows.length ? virtualRows[virtualRows.length - 1].index : -1;
  useEffect(() => {
    const ids: number[] = [];
    for (let r = firstVisible; r <= lastVisible; r++) {
      for (let c = 0; c < columns; c++) {
        const f = files[r * columns + c];
        if (f && f.hasThumb && !f.offline && !f.missing) ids.push(f.id);
      }
    }
    if (ids.length) requestThumbs(ids);
  }, [firstVisible, lastVisible, columns, files]);

  useEffect(() => {
    if (lastVisible < 0) return;

    if (
      lastVisible >= rowCount - 3 &&
      hasMore &&
      !isLoadingMore &&
      !loadMoreError &&
      onLoadMore
    ) {
      onLoadMore();
    }
  }, [lastVisible, rowCount, hasMore, isLoadingMore, loadMoreError, onLoadMore]);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-neutral-950 border border-neutral-800/80 rounded-lg overflow-hidden select-none">
      {refreshing && <TopProgress />}
      <div
        ref={parentRef}
        className={`flex-1 min-h-0 overflow-auto p-3 transition-opacity ${
          refreshing ? "opacity-60 pointer-events-none" : ""
        }`}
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
              if (loadMoreError) {
                return (
                  <div
                    key="grid-loader-error-row"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className="flex items-start pt-2"
                  >
                    <ErrorState
                      compact
                      title="Load failed"
                      message={`Couldn't load more files: ${loadMoreError}`}
                      onRetry={onRetryLoadMore}
                    />
                  </div>
                );
              }
              return (
                <div
                  key="grid-loader-row"
                  className="grid gap-3"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    paddingBottom: "12px",
                    transform: `translateY(${virtualRow.start}px)`,
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                  }}
                >
                  {Array.from({ length: columns }, (_, i) => (
                    <SkeletonCard key={i} />
                  ))}
                </div>
              );
            }

            const startIndex = virtualRow.index * columns;
            const rowFiles = files.slice(startIndex, startIndex + columns);

            return (
              <div
                key={virtualRow.index}
                data-index={virtualRow.index}
                ref={rowVirtualizer.measureElement}
                className="grid gap-3"
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  paddingBottom: "12px",
                  transform: `translateY(${virtualRow.start}px)`,
                  gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                }}
              >
                {rowFiles.map((file) => {
                  const isSelected = selectedIds.has(file.id);
                  const Icon = getKindIcon(file.kind);
                  const cachedThumb = getCachedThumb(file.id);
                  const thumb = cachedThumb || undefined;
                  const thumbLoading =
                    cachedThumb === undefined && file.hasThumb && !file.offline && !file.missing;

                return (
                  <div
                    key={file.id}
                    draggable={!file.offline}
                    onDoubleClick={(e) => {
                  if (e.shiftKey || e.ctrlKey || e.metaKey) return;
                  if (onRowDoubleClick) onRowDoubleClick(file);
                  else if (!file.offline) openFile(file.id);
                }}
                aria-selected={selectedIds.has(file.id)}
                onDragStart={(e) => startFileDrag(e, file.id, selectedIds)}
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
                    className={`relative flex flex-col rounded-lg border p-2 bg-neutral-900/60 hover:bg-neutral-800/70 transition-colors cursor-pointer group ${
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
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="thumb-in w-full h-full object-cover"
                        />
                      ) : thumbLoading ? (
                        <Skeleton className="w-full h-full" />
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
                              const t = tagById.get(tid);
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
                              <span className="tabular-nums text-[11px] text-neutral-500">
                                +{file.tagIds.length - 3}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="tabular-nums flex items-center justify-between text-[11px] text-neutral-400 mt-1">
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
    </div>
  );
};
