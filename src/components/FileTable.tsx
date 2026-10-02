import React, { useEffect, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ExternalLink,
  Folder,
  Tag as TagIcon,
  Trash2,
} from "lucide-react";
import { openFile, revealFile } from "../api";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { FileRow, SortKey, Tag } from "../types";

interface FileTableProps {
  files: FileRow[];
  selectedIds?: Set<number>;
  onToggleSelect?: (id: number, isShift?: boolean) => void;
  onSelectAll?: (select: boolean) => void;
  onRowClick?: (file: FileRow) => void;
  onContextMenu?: (file: FileRow, e: React.MouseEvent) => void;
  sortKey?: SortKey;
  sortOrder?: "asc" | "desc";
  onSort?: (key: SortKey) => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  onTrashSingle?: (fileId: number) => void;
  tags?: Tag[];
  onOpenFolder?: (path: string) => void;
}

export const FileTable: React.FC<FileTableProps> = ({
  files,
  selectedIds = new Set(),
  onToggleSelect,
  onSelectAll,
  onRowClick,
  onContextMenu,
  sortKey = "name",
  sortOrder = "asc",
  onSort,
  hasMore = false,
  onLoadMore,
  isLoadingMore = false,
  onTrashSingle,
  tags = [],
  onOpenFolder,
}) => {
  const parentRef = useRef<HTMLDivElement>(null);

  const rowVirtualizer = useVirtualizer({
    count: hasMore ? files.length + 1 : files.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 36,
    overscan: 15,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    const lastItem = virtualItems[virtualItems.length - 1];
    if (!lastItem) return;

    if (
      lastItem.index >= files.length - 1 &&
      hasMore &&
      !isLoadingMore &&
      onLoadMore
    ) {
      onLoadMore();
    }
  }, [virtualItems, files.length, hasMore, isLoadingMore, onLoadMore]);

  const allSelected =
    files.length > 0 && files.every((f) => selectedIds.has(f.id));
  const someSelected =
    files.some((f) => selectedIds.has(f.id)) && !allSelected;

  const renderSortArrow = (key: SortKey) => {
    if (sortKey !== key) return null;
    return <span className="ml-1 text-emerald-400">{sortOrder === "asc" ? "↑" : "↓"}</span>;
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-neutral-950 border border-neutral-800/80 rounded-lg overflow-hidden select-none">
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

        <div className="w-56 hidden md:flex items-center px-2 text-neutral-500 truncate">
          <span>Folder</span>
        </div>

        <button
          type="button"
          onClick={() => onSort && onSort("kind")}
          className="w-20 hidden sm:flex items-center px-2 hover:text-neutral-200 transition-colors cursor-pointer"
        >
          <span>Kind</span>
          {renderSortArrow("kind")}
        </button>

        <button
          type="button"
          onClick={() => onSort && onSort("size")}
          className="w-24 flex items-center justify-end px-2 hover:text-neutral-200 transition-colors cursor-pointer"
        >
          <span>Size</span>
          {renderSortArrow("size")}
        </button>

        <button
          type="button"
          onClick={() => onSort && onSort("modified")}
          className="w-36 hidden lg:flex items-center justify-end px-2 hover:text-neutral-200 transition-colors cursor-pointer"
        >
          <span>Modified</span>
          {renderSortArrow("modified")}
        </button>

        <div className="w-20 flex items-center justify-end px-2 text-neutral-500">
          <span>Actions</span>
        </div>
      </div>

      {/* Virtual Table Body */}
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
            const isLoaderRow = virtualRow.index >= files.length;
            const file = files[virtualRow.index];

            if (isLoaderRow) {
              return (
                <div
                  key="loader-row"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className="flex items-center justify-center text-xs text-neutral-500 py-2"
                >
                  Loading more items...
                </div>
              );
            }

            const Icon = getKindIcon(file.kind);
            const isSelected = selectedIds.has(file.id);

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
                <div className="flex-1 flex items-center gap-2 px-2 min-w-0 truncate font-sans">
                  <Icon className="w-4 h-4 shrink-0 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
                  <span className="truncate font-medium text-neutral-200">
                    {file.name}
                  </span>
                  {file.tagIds && file.tagIds.length > 0 && tags.length > 0 && (
                    <div className="flex items-center gap-1 shrink-0 ml-1">
                      {file.tagIds.slice(0, 3).map((tid) => {
                        const t = tags.find((tag) => tag.id === tid);
                        if (!t) return null;
                        return (
                          <span
                            key={tid}
                            className="w-2 h-2 rounded-full shrink-0 shadow-xs"
                            style={{ backgroundColor: t.color || "#10b981" }}
                            title={`${t.category ? `${t.category} • ` : ""}${t.name}`}
                          />
                        );
                      })}
                      {file.tagIds.length > 3 && (
                        <span className="text-[9px] text-neutral-500 font-mono">
                          +{file.tagIds.length - 3}
                        </span>
                      )}
                    </div>
                  )}
                  {file.offline && (
                    <span className="text-[11px] text-neutral-500 italic">
                      (offline)
                    </span>
                  )}
                  {file.missing && (
                    <span className="text-[11px] text-red-400 font-medium">
                      (missing)
                    </span>
                  )}
                </div>

                {/* Parent Folder */}
                <div className="w-56 hidden md:flex items-center px-2 text-neutral-500 truncate text-[11px]">
                  {file.parentPath ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenFolder?.(file.parentPath);
                      }}
                      className="truncate hover:text-emerald-400 hover:underline cursor-pointer text-left font-mono"
                      title={`Jump to folder: ${file.parentPath}`}
                    >
                      {file.parentPath}
                    </button>
                  ) : (
                    <span className="text-neutral-600 font-mono">/ (root)</span>
                  )}
                </div>

                {/* Kind */}
                <div className="w-20 hidden sm:flex items-center px-2 text-neutral-400 uppercase text-[10px] tracking-wider">
                  {file.kind || "other"}
                </div>

                {/* Size */}
                <div className="w-24 flex items-center justify-end px-2 text-neutral-400 font-mono tabular-nums text-[11px]">
                  {formatBytes(file.size)}
                </div>

                {/* Modified */}
                <div className="w-36 hidden lg:flex items-center justify-end px-2 text-neutral-400 font-mono tabular-nums text-[11px]">
                  {formatDate(file.mtimeNs)}
                </div>

                {/* Actions */}
                <div
                  className="w-20 flex items-center justify-end gap-1 px-2 shrink-0"
                  onClick={(e) => e.stopPropagation()}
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
