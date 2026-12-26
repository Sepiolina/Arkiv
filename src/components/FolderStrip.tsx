import React, { memo, useState } from "react";
import { isFileDrag, readFileDrop } from "../dnd";
import { CornerLeftUp, Folder } from "lucide-react";
import { formatBytes } from "../format";
import { FolderEntry } from "../types";

interface FolderStripProps {
  folders: FolderEntry[];
  /** No files below: the folders may use all the room. */
  alone?: boolean;
  currentPath: string;
  onNavigate: (path: string) => void;
  /** Files dropped onto a folder (or "Up one level"); omit to disable dropping. */
  onDropFiles?: (fileIds: number[], folderPath: string) => void;
}

/** Sub-folders of the current Browse location, shown above the file list. */
export const FolderStrip = memo(function FolderStrip({
  folders,
  alone,
  currentPath,
  onNavigate,
  onDropFiles,
}: FolderStripProps) {
  const [over, setOver] = useState<string | null>(null);
  if (folders.length === 0 && !currentPath) return null;

  const parent = currentPath.split("/").filter(Boolean).slice(0, -1).join("/");

  // Drop handlers shared by every folder tile.
  const dropProps = (path: string) =>
    onDropFiles
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!isFileDrag(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (over !== path) setOver(path);
          },
          onDragLeave: () => setOver((cur) => (cur === path ? null : cur)),
          onDrop: (e: React.DragEvent) => {
            if (!isFileDrag(e)) return;
            e.preventDefault();
            setOver(null);
            const ids = readFileDrop(e);
            if (ids.length) onDropFiles(ids, path);
          },
        }
      : {};
  const dropRing = (path: string) =>
    over === path ? " ring-2 ring-emerald-500 border-emerald-600 bg-emerald-950/40" : "";

  return (
    <div className={`${alone ? "min-h-0" : "shrink-0 max-h-[38%]"} overflow-y-auto mb-3 pr-1`}>
      <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(190px,1fr))]">
        {currentPath && (
          <button
            type="button"
            onClick={() => onNavigate(parent)}
            title="Go to parent folder"
            {...dropProps(parent)}
            className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border border-dashed border-neutral-700 bg-neutral-900/30 hover:bg-neutral-800/70 hover:border-neutral-600 text-left text-xs text-neutral-400 hover:text-neutral-200 transition-colors${dropRing(parent)}`}
          >
            <CornerLeftUp className="w-4 h-4 shrink-0" />
            <span className="truncate">Up one level</span>
          </button>
        )}
        {folders.map((f) => (
          <button
            key={f.path}
            type="button"
            onClick={() => onNavigate(f.path)}
            title={onDropFiles ? `${f.path} — drop files here to move them` : f.path}
            {...dropProps(f.path)}
            className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border border-neutral-800 bg-neutral-900/60 hover:bg-neutral-800/80 hover:border-neutral-700 text-left transition-colors min-w-0${dropRing(f.path)}`}
          >
            <Folder className="w-4 h-4 shrink-0 text-amber-400/90" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium text-neutral-200">{f.name}</span>
              <span className="block truncate text-[11px] text-neutral-500">
                {f.fileCount.toLocaleString()} files · {formatBytes(f.totalBytes)}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
});
