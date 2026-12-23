import React, { useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  EyeOff,
  Folder,
  HardDrive,
  Info,
  Sparkles,
  Tag as TagIcon,
  X,
} from "lucide-react";
import { openFile, revealFile } from "../api";
import {
  computePathHighlights,
  folderOf,
  isCopyLikeName,
  pickKeeper,
} from "../duplicatesUtils";
import { formatBytes, formatDate, getKindIcon } from "../format";
import type { DriveInfo, DupGroup, FileRow, Kind, Tag } from "../types";
import { Skeleton } from "./Skeleton";

interface DuplicatesInspectorProps {
  group: DupGroup;
  groupIndex: number;
  totalGroups: number;
  selected: Set<number>;
  ignored: boolean;
  thumbUrl: string | null | undefined;
  thumbLoading: boolean;
  driveById: Map<number, DriveInfo>;
  tagById: Map<number, Tag>;
  multiDrive: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onToggleFile: (group: DupGroup, fileId: number) => void;
  onKeepOnly: (group: DupGroup, fileId: number) => void;
  onKeepStrategy: (group: DupGroup, strategy: "oldest" | "newest" | "cleanName") => void;
  onClearGroup: (group: DupGroup) => void;
  onToggleIgnore: (hash: string) => void;
  onInspectFile: (file: FileRow) => void;
}

export const DuplicatesInspector: React.FC<DuplicatesInspectorProps> = ({
  group,
  groupIndex,
  totalGroups,
  selected,
  ignored,
  thumbUrl,
  thumbLoading,
  driveById,
  tagById,
  multiDrive,
  onPrev,
  onNext,
  onClose,
  onToggleFile,
  onKeepOnly,
  onKeepStrategy,
  onClearGroup,
  onToggleIgnore,
  onInspectFile,
}) => {
  const [copiedHash, setCopiedHash] = useState(false);

  const primary = group.files[0];
  const kind: Kind = primary?.kind ?? "other";
  const KindIcon = getKindIcon(kind);
  const isSizeOnly = group.hash.startsWith("size-");
  const checkedCount = group.files.reduce((n, f) => n + (selected.has(f.id) ? 1 : 0), 0);
  const pathHighlights = useMemo(() => computePathHighlights(group.files), [group.files]);

  const { oldestId, newestId } = useMemo(() => {
    if (group.files.length < 2) return { oldestId: null, newestId: null };
    const old = pickKeeper(group.files, "oldest");
    const fresh = pickKeeper(group.files, "newest");
    return {
      oldestId: old.mtimeNs !== fresh.mtimeNs ? old.id : null,
      newestId: old.mtimeNs !== fresh.mtimeNs ? fresh.id : null,
    };
  }, [group.files]);

  const handleCopyHash = async () => {
    try {
      await navigator.clipboard.writeText(group.hash);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1600);
    } catch {
      /* clipboard may be unavailable */
    }
  };

  return (
    <aside
      aria-label="Duplicate set preview"
      className="panel-in w-80 xl:w-96 shrink-0 border-l border-neutral-800 bg-neutral-900/80 flex flex-col min-h-0 select-none"
    >
      {/* Top nav & close */}
      <div className="px-3 py-2.5 border-b border-neutral-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onPrev}
            disabled={groupIndex <= 0}
            title="Previous duplicate set (K)"
            aria-label="Previous duplicate set"
            className="p-1 rounded-md border border-neutral-700/80 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] font-mono text-neutral-400 tabular-nums px-1">
            {groupIndex + 1} / {totalGroups}
          </span>
          <button
            type="button"
            onClick={onNext}
            disabled={groupIndex >= totalGroups - 1}
            title="Next duplicate set (J)"
            aria-label="Next duplicate set"
            className="p-1 rounded-md border border-neutral-700/80 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onToggleIgnore(group.hash)}
            title={ignored ? "Restore set from ignored list (H)" : "Keep all copies and hide this set (H)"}
            className={`px-2 py-1 rounded-md text-[11px] font-medium border flex items-center gap-1 transition-colors cursor-pointer ${
              ignored
                ? "bg-amber-950/60 border-amber-800 text-amber-300"
                : "bg-neutral-900 border-neutral-700/80 text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800"
            }`}
          >
            <EyeOff className="w-3 h-3" />
            <span>{ignored ? "Ignored" : "Keep all"}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close preview (P)"
            aria-label="Close duplicate preview"
            className="p-1 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Preview Hero */}
      <div className="p-3 border-b border-neutral-800/80 shrink-0 space-y-2.5">
        <div className="w-full h-40 rounded-xl bg-neutral-950 border border-neutral-800/90 flex items-center justify-center overflow-hidden relative">
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt={primary?.name || "Preview"}
              decoding="async"
              className="thumb-in max-w-full max-h-full object-contain"
            />
          ) : thumbLoading ? (
            <Skeleton className="w-full h-full" />
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-neutral-500">
              <KindIcon className="w-10 h-10" />
              <span className="text-[11px] uppercase tracking-wider font-mono">
                {primary?.ext || kind}
              </span>
            </div>
          )}
          <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-neutral-900/90 border border-neutral-700/80 text-[10px] font-mono text-emerald-300 tabular-nums">
            Save {formatBytes(group.wasted)}
          </span>
        </div>

        <div className="min-w-0">
          <div className="text-xs font-semibold text-neutral-100 truncate" title={primary?.name}>
            {primary?.name || "Duplicate file"}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-400 mt-0.5 tabular-nums">
            <span>{formatBytes(group.size)} each</span>
            <span className="text-neutral-600">·</span>
            <span>{group.files.length} copies</span>
            {!isSizeOnly && (
              <>
                <span className="text-neutral-600">·</span>
                <button
                  type="button"
                  onClick={() => void handleCopyHash()}
                  title="Copy content hash"
                  className="inline-flex items-center gap-1 font-mono text-[10px] text-neutral-400 hover:text-emerald-300 transition-colors cursor-pointer"
                >
                  {copiedHash ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  {group.hash.slice(0, 10)}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Quick decision strip */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => onKeepStrategy(group, "oldest")}
            title="Keep oldest copy in this set (E)"
            className="px-2 py-1 rounded-md border border-neutral-700/80 bg-neutral-950/60 hover:bg-neutral-800 text-[11px] text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer"
          >
            Keep oldest
          </button>
          <button
            type="button"
            onClick={() => onKeepStrategy(group, "newest")}
            title="Keep newest copy in this set (N)"
            className="px-2 py-1 rounded-md border border-neutral-700/80 bg-neutral-950/60 hover:bg-neutral-800 text-[11px] text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer"
          >
            Keep newest
          </button>
          <button
            type="button"
            onClick={() => onKeepStrategy(group, "cleanName")}
            title="Keep cleanest filename without (1) or Copy suffix (C)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-neutral-700/80 bg-neutral-950/60 hover:bg-neutral-800 text-[11px] text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-emerald-400" />
            Clean name
          </button>
          {checkedCount > 0 && (
            <button
              type="button"
              onClick={() => onClearGroup(group)}
              title="Unselect all copies in this set (X)"
              className="px-2 py-1 rounded-md text-[11px] text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer ml-auto"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Copies breakdown */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500 flex items-center justify-between">
          <span>Copies ({group.files.length})</span>
          <span>
            {checkedCount === 0
              ? "Undecided"
              : `${checkedCount} marked · ${group.files.length - checkedCount} kept`}
          </span>
        </div>

        {group.files.map((file) => {
          const isChecked = selected.has(file.id);
          const isLastUnchecked = !isChecked && checkedCount >= group.files.length - 1;
          const drive = driveById.get(file.volumeId);
          const hl = pathHighlights.get(file.id);
          const copyName = isCopyLikeName(file.name);
          const fileTags = (file.tagIds || [])
            .map((tid) => tagById.get(tid))
            .filter((t): t is Tag => !!t);

          return (
            <div
              key={file.id}
              onClick={() => !isLastUnchecked && !file.offline && onToggleFile(group, file.id)}
              className={`rounded-lg border p-2.5 transition-colors space-y-1.5 ${
                isLastUnchecked || file.offline ? "cursor-default" : "cursor-pointer"
              } ${
                isChecked
                  ? "bg-red-950/30 border-red-800/70"
                  : isLastUnchecked
                  ? "bg-emerald-950/25 border-emerald-800/70"
                  : "bg-neutral-950/60 border-neutral-800 hover:border-neutral-700"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`text-xs font-medium break-all ${
                        isChecked
                          ? "text-red-200 line-through decoration-red-400/50"
                          : "text-neutral-100"
                      }`}
                    >
                      {file.name}
                    </span>
                    {isLastUnchecked && (
                      <span className="px-1.5 py-px rounded bg-emerald-950 border border-emerald-800 text-[10px] font-medium text-emerald-300">
                        Kept
                      </span>
                    )}
                    {isChecked && (
                      <span className="px-1.5 py-px rounded bg-red-950 border border-red-800 text-[10px] font-medium text-red-300">
                        Remove
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onKeepOnly(group, file.id);
                  }}
                  aria-label={`Inspector keep only ${file.name}`}
                  className={`shrink-0 px-2 py-0.5 rounded text-[10px] font-medium border flex items-center gap-1 transition-colors cursor-pointer ${
                    isLastUnchecked
                      ? "bg-emerald-950/70 border-emerald-700 text-emerald-300"
                      : "bg-neutral-900 border-neutral-700 text-neutral-300 hover:border-emerald-700 hover:text-emerald-300"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Keep
                </button>
              </div>

              {/* Path with diff emphasis */}
              <div
                className="text-[11px] font-mono break-all text-neutral-500"
                title={file.absPath || file.relPath}
              >
                {hl ? (
                  <>
                    <span>{hl.prefix}</span>
                    {hl.diff && (
                      <span className="text-neutral-200 font-semibold">{hl.diff}</span>
                    )}
                    <span>{hl.suffix}</span>
                  </>
                ) : (
                  folderOf(file)
                )}
              </div>

              {/* Badges row */}
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                {multiDrive && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-neutral-800 border border-neutral-700 text-neutral-300">
                    <HardDrive className="w-2.5 h-2.5 text-neutral-400" />
                    {drive?.label || `Drive #${file.volumeId}`}
                  </span>
                )}
                {file.id === oldestId && (
                  <span className="px-1.5 py-px rounded bg-neutral-800 border border-neutral-700 text-neutral-400">
                    Oldest
                  </span>
                )}
                {file.id === newestId && (
                  <span className="px-1.5 py-px rounded bg-neutral-800 border border-neutral-700 text-neutral-400">
                    Newest
                  </span>
                )}
                {copyName && (
                  <span className="px-1.5 py-px rounded bg-amber-950/60 border border-amber-800/70 text-amber-300">
                    Copy-style name
                  </span>
                )}
                {file.offline && (
                  <span className="px-1.5 py-px rounded bg-amber-950/60 border border-amber-800/70 text-amber-300">
                    Drive offline
                  </span>
                )}
                {fileTags.map((t) => (
                  <span
                    key={t.id}
                    className="inline-flex items-center gap-1 px-1.5 py-px rounded-full bg-neutral-900 border border-neutral-700 text-neutral-300"
                  >
                    <TagIcon className="w-2.5 h-2.5" style={{ color: t.color || "#10b981" }} />
                    {t.name}
                  </span>
                ))}
              </div>

              {/* Footer: date + quick file actions */}
              <div
                className="flex items-center justify-between pt-1 border-t border-neutral-800/60 text-[10px] text-neutral-500"
                onClick={(e) => e.stopPropagation()}
              >
                <span className="font-mono tabular-nums">{formatDate(file.mtimeNs)}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onInspectFile(file)}
                    title="Full file details"
                    className="p-1 rounded hover:bg-neutral-800 hover:text-neutral-200 cursor-pointer"
                  >
                    <Info className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openFile(file.id)}
                    disabled={file.offline}
                    title="Open file"
                    className="p-1 rounded hover:bg-neutral-800 hover:text-neutral-200 disabled:opacity-40 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => revealFile(file.id)}
                    disabled={file.offline}
                    title="Show in folder"
                    className="p-1 rounded hover:bg-neutral-800 hover:text-neutral-200 disabled:opacity-40 cursor-pointer"
                  >
                    <Folder className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Keyboard cheat-sheet strip */}
      <div className="px-3 py-2 border-t border-neutral-800 text-[10px] text-neutral-500 flex flex-wrap items-center gap-x-2.5 gap-y-1 shrink-0">
        <span>
          <kbd className="px-1 py-px rounded bg-neutral-800 border border-neutral-700 font-mono text-neutral-300">
            J
          </kbd>
          /
          <kbd className="px-1 py-px rounded bg-neutral-800 border border-neutral-700 font-mono text-neutral-300">
            K
          </kbd>{" "}
          next/prev
        </span>
        <span>
          <kbd className="px-1 py-px rounded bg-neutral-800 border border-neutral-700 font-mono text-neutral-300">
            E
          </kbd>{" "}
          oldest
        </span>
        <span>
          <kbd className="px-1 py-px rounded bg-neutral-800 border border-neutral-700 font-mono text-neutral-300">
            C
          </kbd>{" "}
          clean name
        </span>
        <span>
          <kbd className="px-1 py-px rounded bg-neutral-800 border border-neutral-700 font-mono text-neutral-300">
            H
          </kbd>{" "}
          keep all
        </span>
      </div>
    </aside>
  );
};
