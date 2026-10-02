import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Folder,
  FolderInput,
  FolderPlus,
  Loader2,
  X,
} from "lucide-react";
import { formatBytes, getKindIcon } from "../format";
import { FileRow } from "../types";

interface MoveModalProps {
  open: boolean;
  onClose: () => void;
  selectedFiles: FileRow[];
  currentPath?: string;
  availableFolders?: string[];
  onConfirmMove: (destination: string) => Promise<void>;
}

export const MoveModal: React.FC<MoveModalProps> = ({
  open,
  onClose,
  selectedFiles,
  currentPath = "",
  availableFolders = [],
  onConfirmMove,
}) => {
  const [destPath, setDestPath] = useState(currentPath);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Suggest clean list of distinct folders
  const suggestedFolders = useMemo(() => {
    const list = new Set<string>();
    list.add(""); // root
    if (currentPath) {
      const parts = currentPath.split("/").filter(Boolean);
      if (parts.length > 1) {
        list.add(parts.slice(0, -1).join("/"));
      } else {
        list.add("");
      }
    }
    const defaults = ["Documents", "Pictures", "Archive", "Downloads", "Projects", "Backups"];
    defaults.forEach((d) => list.add(d));
    availableFolders.forEach((f) => {
      const clean = f.replace(/^\/+|\/+$/g, "").trim();
      if (clean) list.add(clean);
    });
    return Array.from(list);
  }, [currentPath, availableFolders]);

  if (!open) return null;

  const cleanDest = destPath.replace(/^\/+|\/+$/g, "").trim();

  const handleConfirm = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onConfirmMove(cleanDest);
      onClose();
    } catch (err) {
      console.error("Failed to move files:", err);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between bg-neutral-900/90 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-neutral-800 border border-neutral-700 flex items-center justify-center text-emerald-400 shrink-0">
              <FolderInput className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-neutral-100">
                Move {selectedFiles.length} {selectedFiles.length === 1 ? "Item" : "Items"}
              </h3>
              <p className="text-[11px] text-neutral-400">
                Select a target directory or type a custom destination folder
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0 text-xs">
          {/* Target input */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-neutral-300 flex items-center justify-between">
              <span>Target Destination Folder:</span>
              <span className="text-[11px] text-neutral-500 font-mono">
                {cleanDest ? `/${cleanDest}` : "/ (Root Directory)"}
              </span>
            </label>
            <div className="relative flex items-center">
              <Folder className="w-3.5 h-3.5 absolute left-3 text-neutral-500 pointer-events-none" />
              <input
                type="text"
                value={destPath}
                onChange={(e) => setDestPath(e.target.value)}
                placeholder="e.g. Documents/Projects or leave empty for root"
                className="w-full pl-9 pr-3 py-2 bg-neutral-950 border border-neutral-700/80 rounded-lg text-xs font-mono text-neutral-100 placeholder:text-neutral-600 focus:outline-hidden focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30 transition-all"
                autoFocus
              />
            </div>
          </div>

          {/* Quick folder chips */}
          <div className="space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-neutral-500 font-mono">
              Quick Pick Destinations:
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setDestPath("")}
                className={`px-2 py-1 rounded-md border text-[11px] font-mono transition-colors cursor-pointer ${
                  cleanDest === ""
                    ? "bg-emerald-950/60 border-emerald-500/70 text-emerald-300"
                    : "bg-neutral-800/80 border-neutral-700 hover:bg-neutral-700/80 text-neutral-300"
                }`}
              >
                / (Root)
              </button>
              {currentPath && (
                <button
                  type="button"
                  onClick={() => {
                    const parts = currentPath.split("/").filter(Boolean);
                    parts.pop();
                    setDestPath(parts.join("/"));
                  }}
                  className="px-2 py-1 rounded-md border bg-neutral-800/80 border-neutral-700 hover:bg-neutral-700/80 text-neutral-300 text-[11px] font-mono transition-colors cursor-pointer"
                  title="Move to parent folder"
                >
                  .. (Parent)
                </button>
              )}
              {suggestedFolders
                .filter((f) => f !== "")
                .slice(0, 7)
                .map((folder) => {
                  const isCurrent = cleanDest === folder;
                  return (
                    <button
                      key={folder}
                      type="button"
                      onClick={() => setDestPath(folder)}
                      className={`px-2 py-1 rounded-md border text-[11px] font-mono transition-colors cursor-pointer ${
                        isCurrent
                          ? "bg-emerald-950/60 border-emerald-500/70 text-emerald-300"
                          : "bg-neutral-800/80 border-neutral-700 hover:bg-neutral-700/80 text-neutral-300"
                      }`}
                    >
                      {folder}
                    </button>
                  );
                })}
            </div>
          </div>

          {/* Files Preview */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-neutral-500 font-mono">
              <span>Items to Move ({selectedFiles.length}):</span>
              <span>Total: {formatBytes(selectedFiles.reduce((acc, f) => acc + f.size, 0))}</span>
            </div>

            <div className="max-h-48 overflow-y-auto divide-y divide-neutral-800/60 border border-neutral-800 rounded-lg bg-neutral-950/60">
              {selectedFiles.map((f) => {
                const Icon = getKindIcon(f.kind);
                const isAlreadyThere = (f.parentPath || "") === cleanDest;
                const newPath = cleanDest ? `${cleanDest}/${f.name}` : f.name;

                return (
                  <div
                    key={f.id}
                    className="p-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Icon className="w-4 h-4 text-neutral-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-medium text-neutral-200 truncate">{f.name}</div>
                        <div className="text-[11px] font-mono text-neutral-500 flex items-center gap-1 truncate">
                          <span className="truncate">{f.parentPath || "/"}</span>
                          <ArrowRight className="w-3 h-3 text-neutral-600 shrink-0" />
                          <span className="text-emerald-400 truncate font-semibold">
                            {cleanDest || "/"}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 flex items-center gap-2">
                      <span className="text-[11px] font-mono text-neutral-400 tabular-nums">
                        {formatBytes(f.size)}
                      </span>
                      {isAlreadyThere && (
                        <span
                          className="flex items-center gap-1 text-[10px] text-amber-400 bg-amber-950/40 border border-amber-800/60 px-1.5 py-0.5 rounded"
                          title="This item is already located in the destination folder"
                        >
                          <AlertCircle className="w-3 h-3" />
                          <span>Same location</span>
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3 border-t border-neutral-800 flex items-center justify-between bg-neutral-900/90 shrink-0">
          <div className="text-[11px] text-neutral-400">
            Moved files can be undone via Settings.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs bg-neutral-800 text-neutral-300 hover:bg-neutral-700 border border-neutral-700 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              id="btn-confirm-move"
              disabled={isSubmitting || selectedFiles.length === 0}
              onClick={handleConfirm}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 font-medium transition-colors cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Moving...</span>
                </>
              ) : (
                <>
                  <FolderInput className="w-3.5 h-3.5" />
                  <span>
                    Move {selectedFiles.length} {selectedFiles.length === 1 ? "File" : "Files"}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
