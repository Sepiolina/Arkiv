import React, { useEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ExternalLink,
  Folder,
  Tag as TagIcon,
  Trash2,
} from "lucide-react";
import { openFile, revealFile } from "../api";
import { startFileDrag } from "../dnd";
import { formatBytes, formatDate } from "../format";
import { FileRow, SortKey, Tag } from "../types";
import { openLook } from "../quickLook";
import { ErrorState } from "./ErrorState";
import { FileThumb } from "./FileThumb";
import { Marked } from "./Marked";
import { SkeletonTableRow, TopProgress } from "./Skeleton";

const EMPTY_SET: ReadonlySet<number> = new Set();

interface FileTableProps {
  files: FileRow[];
  selectedIds?: Set<number>;
  onToggleSelect?: (id: number, isShift?: boolean) => void;
  onSelectAll?: (select: boolean) => void;
  onRowClick?: (file: FileRow) => void;
  /** Double-click; defaults to opening the file with its app. */
  onRowDoubleClick?: (file: FileRow) => void;
  onContextMenu?: (file: FileRow, e: React.MouseEvent) => void;
  sortKey?: SortKey;
  sortOrder?: "asc" | "desc";
  onSort?: (key: SortKey) => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  loadMoreError?: string | null;
  onRetryLoadMore?: () => void;
  refreshing?: boolean;
  onTrashSingle?: (fileId: number) => void;
  tags?: Tag[];
  onOpenFolder?: (path: string, file: FileRow) => void;
  /** Searched text, marked in names and folders. */
  query?: string;
  /** Show the Folder column (off in Browse, where every row is in the current folder). */
  showFolder?: boolean;
}

export const FileTable: React.FC<FileTableProps> = ({
  files,
  selectedIds = EMPTY_SET as Set<number>,
  onToggleSelect,
  onSelectAll,
  onRowClick,
  onRowDoubleClick,
  onContextMenu,
  sortKey = "name",
  sortOrder = "asc",
  onSort,
  hasMore = false,
  onLoadMore,
  isLoadingMore = false,
  loadMoreError = null,
  onRetryLoadMore,
  refreshing = false,
  onTrashSingle,
  tags = [],
  onOpenFolder,
  query,
  showFolder = true,
}) => {
  const parentRef = useRef<HTMLDivElement>(null);

  const showTail = hasMore || !!loadMoreError;
  const tailCount = showTail ? (loadMoreError ? 1 : 3) : 0;

  const rowVirtualizer = useVirtualizer({
    count: files.length + tailCount,
    getScrollElement: () => parentRef.current,
    initialRect: { width: 800, height: 600 },
    estimateSize: () => 36,
    overscan: 15,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();
  const lastIndex = virtualItems.length ? virtualItems[virtualItems.length - 1].index : -1;

  useEffect(() => {
    if (lastIndex < 0) return;

    if (
      lastIndex >= files.length - 25 &&
      hasMore &&
      !isLoadingMore &&
      !loadMoreError &&
      onLoadMore
    ) {
      onLoadMore();
    }
  }, [lastIndex, files.length, hasMore, isLoadingMore, loadMoreError, onLoadMore]);

  const tagById = useMemo(() => {
    const m = new Map<number, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const allSelected =
    selectedIds.size > 0 && files.length > 0 && files.every((f) => selectedIds.has(f.id));
  const someSelected =
    selectedIds.size > 0 && !allSelected && files.some((f) => selectedIds.has(f.id));

  const renderSortArrow = (key: SortKey) => {
    if (sortKey !== key) return null;
    return <span className="ml-1 text-emerald-400">{sortOrder === "asc" ? "↑" : "↓"}</span>;
  };

  return (
    <div className="@container flex-1 flex flex-col min-h-0 bg-neutral-950 border border-neutral-800/80 rounded-lg overflow-hidden select-none">
      {refreshing && <TopProgress />}
      {/* Table Header */}
      <div className="h-9 px-3 bg-neutral-900/90 border-b border-neutral-800 flex items-center text-xs font-semibold text-neutral-400 shrink-0">
        {onToggleSelect && (
          <div className="w-8 flex items-center justify-center shrink-0">
            <input
              type="checkbox"
              className="w-3.5 h-3.5 rounded border-neutral-700 bg-neutral-800 text-emerald-500 focus:ring-0 focus:ring-offset-0 cursor-pointer"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = someSelected;
              }}
              onChange={(e) => onSelectAll && onSelectAll(e.target.checked)}
            />
          </div>
        )}

        <button
          type="button"
          onClick={() => onSort && onSort("name")}
          className="flex-1 flex items-center hover:text-neutral-200 transition-colors text-left px-2 truncate cursor-pointer"
        >
          <span>Name</span>
          {renderSortArrow("name")}
        </button>

        {showFolder && (
          <div className="w-44 @6xl:w-56 shrink-0 hidden @3xl:flex items-center px-2 text-neutral-500 truncate">
            <span>Folder</span>
          </div>
        )}

        <button
          type="button"
          onClick={() => onSort && onSort("kind")}
          className="w-20 shrink-0 hidden @5xl:flex items-center px-2 hover:text-neutral-200 transition-colors cursor-pointer"
        >
          <span>Kind</span>
          {renderSortArrow("kind")}
        </button>

        <button
          type="button"
          onClick={() => onSort && onSort("size")}
          className="w-24 shrink-0 flex items-center justify-end px-2 hover:text-neutral-200 transition-colors cursor-pointer"
        >
          <span>Size</span>
          {renderSortArrow("size")}
        </button>

        <button
          type="button"
          onClick={() => onSort && onSort("modified")}
          className="w-40 shrink-0 hidden @xl:flex items-center justify-end px-2 whitespace-nowrap hover:text-neutral-200 transition-colors cursor-pointer"
        >
          <span>Modified</span>
          {renderSortArrow("modified")}
        </button>

        <div className="w-20" aria-hidden="true" />
      </div>

      {/* Virtual Table Body */}
      <div
        ref={parentRef}
        className={`tabular-nums flex-1 overflow-auto divide-y divide-neutral-900/60 text-xs transition-opacity ${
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
          {virtualItems.map((virtualRow) => {
            const isLoaderRow = virtualRow.index >= files.length;
            const file = files[virtualRow.index];

            if (isLoaderRow) {
              if (loadMoreError) {
                return (
                  <div
                    key="loader-error-row"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className="flex items-center px-3 py-1 font-sans"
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
                  key={`loader-row-${virtualRow.index - files.length}`}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <SkeletonTableRow
                    index={virtualRow.index}
                    showCheckbox={!!onToggleSelect}
                  />
                </div>
              );
            }

            const isSelected = selectedIds.has(file.id);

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
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  height: `${virtualRow.size}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                className={`flex items-center px-3 text-xs transition-colors group cursor-pointer ${
                  isSelected
                    ? "bg-emerald-950/35 text-emerald-200 border-y border-emerald-900/40"
                    : "hover:bg-neutral-900/70 text-neutral-300"
                } ${file.offline ? "opacity-60 italic" : ""}`}
              >
                {onToggleSelect && (
                  <div
                    className="w-8 flex items-center justify-center shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      className="w-3.5 h-3.5 rounded border-neutral-700 bg-neutral-800 text-emerald-500 focus:ring-0 focus:ring-offset-0 cursor-pointer"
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

                {/* File Icon & Name */}
                <div className="flex-1 flex items-center gap-2 px-2 min-w-0 overflow-hidden font-sans">
                  <FileThumb
                    file={file}
                    className="w-7 h-7 rounded"
                    iconClassName="w-4 h-4 text-neutral-400 group-hover:text-emerald-400 transition-colors"
                    onLook={file.hasThumb ? () => openLook(files, file) : undefined}
                  />
                  <span className="truncate min-w-[5rem] shrink font-medium text-neutral-200" title={file.name}>
                    <Marked text={file.name} query={query} />
                  </span>
                  {file.tagIds && file.tagIds.length > 0 && tags.length > 0 && (
                    <div className="hidden md:flex items-center gap-1 min-w-0 overflow-hidden ml-1">
                      {file.tagIds.slice(0, 2).map((tid) => {
                        const t = tagById.get(tid);
                        if (!t) return null;
                        return (
                          <span
                            key={tid}
                            className="flex items-center gap-1 min-w-[1.75rem] max-w-[110px] pl-1.5 pr-2 py-px rounded-full border border-neutral-700/80 bg-neutral-900 text-[11px] text-neutral-300"
                            title={`${t.category ? `${t.category} / ` : ""}${t.name}`}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: t.color || "#10b981" }}
                            />
                            <span className="truncate">{t.name}</span>
                          </span>
                        );
                      })}
                      {file.tagIds.length > 2 && (
                        <span
                          className="tabular-nums shrink-0 text-[11px] text-neutral-500"
                          title={file.tagIds
                            .slice(2)
                            .map((tid) => tagById.get(tid)?.name)
                            .filter(Boolean)
                            .join(", ")}
                        >
                          +{file.tagIds.length - 2}
                        </span>
                      )}
                    </div>
                  )}
                  {file.offline && (
                    <span className="text-[12px] text-neutral-500 italic">
                      (offline)
                    </span>
                  )}
                  {file.missing && (
                    <span className="text-[12px] text-red-400 font-medium">
                      (missing)
                    </span>
                  )}
                </div>

                {showFolder && (
                <>
                {/* Parent Folder */}
                <div className="w-44 @6xl:w-56 shrink-0 hidden @3xl:flex items-center px-2 text-neutral-500 truncate text-[12px]">
                  {file.parentPath ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenFolder?.(file.parentPath, file);
                      }}
                      className="tabular-nums truncate hover:text-emerald-400 hover:underline cursor-pointer text-left"
                      title={`Jump to folder: ${file.parentPath}`}
                    >
                      <Marked text={file.parentPath} query={query} />
                    </button>
                  ) : (
                    <span className="tabular-nums text-neutral-600">/ (root)</span>
                  )}
                </div>

                </>
                )}
                {/* Kind */}
                <div className="w-20 shrink-0 hidden @5xl:flex items-center px-2 text-neutral-400 uppercase text-[11px] tracking-wider">
                  {file.kind || "other"}
                </div>

                {/* Size */}
                <div className="w-24 shrink-0 flex items-center justify-end px-2 text-neutral-400 tabular-nums text-[12px] whitespace-nowrap">
                  {formatBytes(file.size)}
                </div>

                {/* Modified */}
                <div className="w-40 shrink-0 hidden @xl:flex items-center justify-end px-2 text-neutral-400 tabular-nums text-[12px] whitespace-nowrap">
                  {formatDate(file.mtimeNs)}
                </div>

                {/* Actions */}
                <div
                  className={`w-20 flex items-center justify-end gap-1 px-2 shrink-0 transition-opacity ${
                    isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                  }`}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    title="Open file"
                    onClick={() => openFile(file.id)}
                    className="p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Reveal in folder"
                    onClick={() => revealFile(file.id)}
                    className="p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors"
                  >
                    <Folder className="w-3.5 h-3.5" />
                  </button>
                  {onTrashSingle && (
                    <button
                      type="button"
                      title="Move to trash"
                      onClick={() => onTrashSingle(file.id)}
                      className="p-1 rounded text-neutral-400 hover:text-red-400 hover:bg-neutral-800 transition-colors"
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
    </div>
  );
};
