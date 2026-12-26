import React, { useEffect, useMemo, useState } from "react";
import { Overlay } from "./Overlay";
import {
  AlertTriangle,
  CheckCircle2,
  Folder,
  Loader2,
  ShieldCheck,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import {
  buildFolderBreakdown,
  findTagTransferCandidates,
  folderOf,
} from "../duplicatesUtils";
import { formatBytes } from "../format";
import { openLook } from "../quickLook";
import type { DupGroup, FileRow, Tag } from "../types";
import { FileThumb } from "./FileThumb";

interface DuplicatesReviewModalProps {
  open: boolean;
  groups: DupGroup[];
  selectedIds: ReadonlySet<number>;
  selectedBytes: number;
  selectedGroupCount: number;
  tagById: Map<number, Tag>;
  /** Files that belong to the system or to a program. */
  systemIds: ReadonlySet<number>;
  isTrashing: boolean;
  onDeselectOffline: () => void;
  onDeselectSystem: () => void;
  onConfirm: (preserveTags: boolean) => void;
  onCancel: () => void;
}

export const DuplicatesReviewModal: React.FC<DuplicatesReviewModalProps> = ({
  open,
  groups,
  selectedIds,
  selectedBytes,
  selectedGroupCount,
  tagById,
  systemIds,
  isTrashing,
  onDeselectOffline,
  onDeselectSystem,
  onConfirm,
  onCancel,
}) => {
  const [preserveTags, setPreserveTags] = useState(true);
  const [view, setView] = useState<"files" | "folders">("files");

  useEffect(() => {
    if (open) {
      setPreserveTags(true);
      setView("files");
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isTrashing) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, isTrashing, onCancel]);

  const { selectedFiles, offlineSelectedCount, folderBreakdown, tagPlan, keptFilesCount } =
    useMemo(() => {
      const files: { file: FileRow; keptSample: FileRow | undefined }[] = [];
      let offlineCount = 0;
      let keptTotal = 0;
      for (const g of groups) {
        const trashedInGroup = g.files.filter((f) => selectedIds.has(f.id));
        if (trashedInGroup.length === 0) continue;
        const keptInGroup = g.files.filter((f) => !selectedIds.has(f.id));
        keptTotal += keptInGroup.length;
        for (const f of trashedInGroup) {
          if (f.offline) offlineCount++;
          files.push({ file: f, keptSample: keptInGroup[0] });
        }
      }
      return {
        selectedFiles: files,
        offlineSelectedCount: offlineCount,
        folderBreakdown: buildFolderBreakdown(groups, selectedIds),
        tagPlan: findTagTransferCandidates(groups, selectedIds),
        keptFilesCount: keptTotal,
      };
    }, [groups, selectedIds]);

  const systemSelectedCount = useMemo(
    () => (open ? [...selectedIds].filter((id) => systemIds.has(id)).length : 0),
    [open, selectedIds, systemIds]
  );

  if (!open) return null;

  const totalCount = selectedIds.size;
  const shownFiles = selectedFiles.slice(0, 60);
  const hiddenFilesCount = selectedFiles.length - shownFiles.length;

  return (
    <Overlay
      aria-labelledby="dup-review-title"
      onClick={() => !isTrashing && onCancel()}
    >
      <div
        className="w-full max-w-xl bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-800 flex items-start justify-between gap-3 bg-neutral-900/95">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-red-950/70 border border-red-800/80 flex items-center justify-center text-red-400 shrink-0 mt-0.5">
              <Trash2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id="dup-review-title" className="text-sm font-semibold text-neutral-100">
                Move {totalCount.toLocaleString()} extra {totalCount === 1 ? "copy" : "copies"} to the trash?
              </h3>
              <p className="text-xs text-neutral-400 mt-0.5 leading-relaxed">
                At least one copy of {selectedGroupCount === 1 ? "the file" : `each of the ${selectedGroupCount.toLocaleString()} files`} stays. You can undo this, here or in History.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isTrashing}
            aria-label="Close review dialog"
            className="p-1 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Safety summary pill bar */}
          <div className="grid grid-cols-3 gap-2">
            <div className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800">
              <div className="text-[11px] uppercase tracking-wider text-neutral-500">
                Space to get back
              </div>
              <div className="text-sm font-semibold text-emerald-400 tabular-nums mt-0.5">
                {formatBytes(selectedBytes)}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800">
              <div className="text-[11px] uppercase tracking-wider text-neutral-500">
                Goes to the trash
              </div>
              <div className="text-sm font-semibold text-red-300 tabular-nums mt-0.5">
                {totalCount.toLocaleString()} {totalCount === 1 ? "file" : "files"}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800">
              <div className="text-[11px] uppercase tracking-wider text-neutral-500">
                Copies that stay
              </div>
              <div className="text-sm font-semibold text-neutral-100 tabular-nums mt-0.5 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                {keptFilesCount.toLocaleString()}
              </div>
            </div>
          </div>

          {/* Tag preservation offer */}
          {tagPlan.uniqueTagIds.length > 0 && (
            <label className="flex items-start gap-2.5 p-3 rounded-lg bg-emerald-950/35 border border-emerald-800/70 cursor-pointer">
              <input
                type="checkbox"
                checked={preserveTags}
                onChange={(e) => setPreserveTags(e.target.checked)}
                className="w-3.5 h-3.5 mt-0.5 rounded border-emerald-700 bg-neutral-950 text-emerald-500 focus:ring-0 focus:ring-offset-0 cursor-pointer"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-medium text-emerald-200 flex items-center gap-1.5">
                  <TagIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>
                    Copy {tagPlan.uniqueTagIds.length}{" "}
                    {tagPlan.uniqueTagIds.length === 1 ? "tag" : "tags"} to kept copies before trashing
                  </span>
                </div>
                <p className="text-[12px] text-neutral-400 leading-relaxed">
                  {tagPlan.affectedGroups}{" "}
                  {tagPlan.affectedGroups === 1 ? "set has" : "sets have"} tags on files you&apos;re removing that aren&apos;t on the kept copy.
                </p>
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {tagPlan.uniqueTagIds.slice(0, 8).map((tid) => {
                    const t = tagById.get(tid);
                    return (
                      <span
                        key={tid}
                        className="inline-flex items-center gap-1 px-1.5 py-px rounded-full bg-neutral-900 border border-neutral-700 text-[11px] text-neutral-300"
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: t?.color || "#10b981" }}
                        />
                        {t?.name || `Tag #${tid}`}
                      </span>
                    );
                  })}
                </div>
              </div>
            </label>
          )}

          {/* Offline warning */}
          {offlineSelectedCount > 0 && (
            <div className="flex items-center justify-between gap-2.5 p-3 rounded-lg bg-amber-950/40 border border-amber-800/70 text-amber-200">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-[12px]">
                  {offlineSelectedCount} selected {offlineSelectedCount === 1 ? "file is" : "files are"} on an offline drive and will be skipped.
                </span>
              </div>
              <button
                type="button"
                onClick={onDeselectOffline}
                className="shrink-0 px-2 py-1 rounded bg-amber-900/60 hover:bg-amber-800/70 border border-amber-700 text-[12px] font-medium text-amber-100 cursor-pointer"
              >
                Deselect offline
              </button>
            </div>
          )}

          {/* System and app files */}
          {systemSelectedCount > 0 && (
            <div className="flex items-center justify-between gap-2.5 p-3 rounded-lg bg-amber-950/40 border border-amber-800/70 text-amber-200">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-[12px]">
                  {systemSelectedCount.toLocaleString()}{" "}
                  {systemSelectedCount === 1 ? "file belongs" : "files belong"} to the system or to an app. An app may stop
                  working without {systemSelectedCount === 1 ? "it" : "them"}.
                </span>
              </div>
              <button
                type="button"
                onClick={onDeselectSystem}
                className="shrink-0 px-2 py-1 rounded bg-amber-900/60 hover:bg-amber-800/70 border border-amber-700 text-[12px] font-medium text-amber-100 cursor-pointer"
              >
                Leave them out
              </button>
            </div>
          )}

          {/* View toggle + list */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-neutral-300">
                What goes
              </span>
              <div className="flex items-center gap-1 p-0.5 rounded-md bg-neutral-950 border border-neutral-800">
                <button
                  type="button"
                  onClick={() => setView("files")}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    view === "files"
                      ? "bg-neutral-800 text-neutral-100"
                      : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  Files ({totalCount})
                </button>
                <button
                  type="button"
                  onClick={() => setView("folders")}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    view === "folders"
                      ? "bg-neutral-800 text-neutral-100"
                      : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  By folder ({folderBreakdown.length})
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-neutral-800 bg-neutral-950 divide-y divide-neutral-800/70 max-h-72 overflow-y-auto">
              {view === "folders" ? (
                folderBreakdown.map((item) => (
                  <div
                    key={item.folder}
                    className="px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Folder className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                      <span className="tabular-nums text-[12px] text-neutral-200 truncate" title={item.folder}>
                        {item.folder}
                      </span>
                    </div>
                    <span className="shrink-0 text-[12px] text-neutral-400 tabular-nums">
                      {item.count.toLocaleString()} · {formatBytes(item.bytes)}
                    </span>
                  </div>
                ))
              ) : (
                <>
                  {shownFiles.map(({ file, keptSample }) => (
                    <div
                      key={file.id}
                      className="px-3 py-2 flex items-center justify-between gap-3"
                    >
                      <FileThumb
                        file={file}
                        className="w-11 h-11 rounded-md"
                        iconClassName="w-5 h-5 text-neutral-500"
                        onLook={() => openLook(selectedFiles.map((x) => x.file), file, () => "An identical copy stays")}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-medium text-neutral-200 truncate">
                          {file.name}
                        </div>
                        <div className="tabular-nums text-[11px] text-neutral-500 truncate">
                          {folderOf(file)}
                        </div>
                        {keptSample && (
                          <div
                            className="tabular-nums text-[11px] text-emerald-400/80 truncate"
                            title={`${folderOf(keptSample)}/${keptSample.name}`}
                          >
                            <CheckCircle2 className="w-2.5 h-2.5 inline" /> stays: {keptSample.name} in{" "}
                            {folderOf(keptSample)}
                          </div>
                        )}
                      </div>
                      <span className="shrink-0 text-[12px] text-neutral-400 tabular-nums">
                        {formatBytes(file.size)}
                      </span>
                    </div>
                  ))}
                  {hiddenFilesCount > 0 && (
                    <div className="px-3 py-2 text-center text-[12px] text-neutral-500">
                      …and {hiddenFilesCount.toLocaleString()} more files
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-neutral-800 bg-neutral-900/95 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={isTrashing}
            className="px-3.5 py-1.5 rounded-lg border border-neutral-700 bg-neutral-800 hover:bg-neutral-700 text-xs font-medium text-neutral-200 disabled:opacity-50 transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(preserveTags && tagPlan.uniqueTagIds.length > 0)}
            disabled={isTrashing || totalCount === 0}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white shadow-sm disabled:opacity-50 transition-colors cursor-pointer"
          >
            {isTrashing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" />
            )}
            Move to trash
          </button>
        </div>
      </div>
    </Overlay>
  );
};
