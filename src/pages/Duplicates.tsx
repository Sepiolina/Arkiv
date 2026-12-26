import React, {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { usePageActive } from "../components/KeepAlive";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  EyeOff,
  Flame,
  Folder,
  FolderInput,
  FolderTree,
  HardDrive,
  Info,
  Loader2,
  MoreHorizontal,
  PanelRight,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  cancelDuplicates,
  errorMessage,
  getDuplicates,
  listDrives,
  listTags,
  moveFiles,
  openFile,
  revealFile,
  shredFiles,
  tagFiles,
  trashFiles,
} from "../api";
import { DuplicatesFoldersPanel } from "../components/DuplicatesFoldersPanel";
import { DuplicatesInspector } from "../components/DuplicatesInspector";
import { DuplicatesReviewModal } from "../components/DuplicatesReviewModal";
import { Empty } from "../components/Empty";
import { ErrorState } from "../components/ErrorState";
import { FileDetailModal } from "../components/FileDetailModal";
import { MoveModal } from "../components/MoveModal";
import { ShredDialog, describeShred } from "../components/ShredDialog";
import { Skeleton } from "../components/Skeleton";
import { SystemFilesToggle } from "../components/SystemFilesToggle";
import {
  GroupSort,
  KeepStrategy,
  LocationFilter,
  TriageFilter,
  buildGroupSearchText,
  classifyGroupLocation,
  computeDuplicateFolders,
  computeFolderCleanupStats,
  computePathHighlights,
  computeStrategyStats,
  computeVolumeSummaries,
  findTagTransferCandidates,
  folderOf,
  isCopyLikeName,
  isFolderMatch,
  leaveOutSystemFiles,
  pickExtras,
  pickKeeper,
  pruneTrashedFromGroups,
  selectByStrategy,
  selectInFolder,
  selectInVolume,
  selectKeepOnly,
  selectPreferFolder,
  selectPreferVolume,
} from "../duplicatesUtils";
import { formatBytes, formatDate, formatEta, getKindIcon } from "../format";
import { useLeaveOutSystemFiles } from "../systemFilter";
import { MOD_KEY } from "../platform";
import { getCachedThumb, requestThumbs, subscribeThumbs } from "../thumbLoader";
import { describeReport, notifyCatalogChanged, useCatalogChanged, useToast } from "../toast";
import type { DriveInfo, DupGroup, DupProgress, FileRow, Kind, Tag } from "../types";

const MAX_COLLAPSED_COPIES = 5;
const EXPAND_THRESHOLD = 6;
const IGNORED_STORAGE_KEY = "arkiv_dup_ignored_hashes";
const OPTIONS_STORAGE_KEY = "arkiv_dup_more_options";
const MAX_SELECTION_UNDO = 15;

const KIND_LABELS: Record<Kind, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  pdf: "PDFs",
  doc: "Docs",
  archive: "Archives",
  code: "Code",
  other: "Other",
};

const KIND_BADGE_STYLE: Record<Kind, string> = {
  image: "bg-blue-950/70 border-blue-800/70 text-blue-300",
  video: "bg-purple-950/70 border-purple-800/70 text-purple-300",
  audio: "bg-amber-950/70 border-amber-800/70 text-amber-300",
  pdf: "bg-red-950/70 border-red-800/70 text-red-300",
  doc: "bg-neutral-800 border-neutral-700 text-neutral-300",
  archive: "bg-amber-950/70 border-amber-800/70 text-amber-300",
  code: "bg-emerald-950/70 border-emerald-800/70 text-emerald-300",
  other: "bg-neutral-800 border-neutral-700 text-neutral-400",
};

const KIND_BAR_COLOR: Record<Kind, string> = {
  image: "bg-blue-500",
  video: "bg-purple-500",
  audio: "bg-amber-500",
  pdf: "bg-red-500",
  doc: "bg-neutral-400",
  archive: "bg-orange-500",
  code: "bg-emerald-500",
  other: "bg-neutral-600",
};

const STRATEGY_ITEMS: { id: KeepStrategy; label: string; hint: string }[] = [
  { id: "best", label: "Keep best copy", hint: "Tagged, no “(1)” or “Copy” in its name, not left in Downloads" },
  { id: "oldest", label: "Keep oldest", hint: "Select newer copies for removal" },
  { id: "newest", label: "Keep newest", hint: "Select older copies for removal" },
  { id: "cleanName", label: "Keep cleanest name", hint: "Avoid keeping (1), Copy, or duplicate suffixes" },
  { id: "mostTagged", label: "Keep most tagged", hint: "Preserve copies you tagged in Arkiv" },
  { id: "shortestPath", label: "Keep shortest path", hint: "Keep top-level / shorter folder paths" },
  { id: "longestPath", label: "Keep deepest folder", hint: "Keep organized / nested copies" },
];

const MIN_SIZE_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: "Any size" },
  { value: 1024 * 1024, label: "≥ 1 MB" },
  { value: 10 * 1024 * 1024, label: "≥ 10 MB" },
  { value: 100 * 1024 * 1024, label: "≥ 100 MB" },
];

/** Browser preview can't read file contents, so its groups only share a size. */
const isSizeOnly = (g: DupGroup) => g.hash.startsWith("size-");

const groupKind = (g: DupGroup): Kind => g.files[0]?.kind ?? "other";

const thumbCandidateOf = (g: DupGroup): FileRow | undefined =>
  g.files.find((f) => f.hasThumb && !f.offline && !f.missing);

const phaseLabel = (phase: DupProgress["phase"]): string => {
  switch (phase) {
    case "scanning":
      return "Looking for files of the same size…";
    case "metadata":
      return "Checking which files are still there…";
    case "fingerprinting":
      return "Taking a first look inside big files…";
    case "hashing":
      return "Comparing what is inside…";
    case "finalizing":
      return "Almost done…";
    case "cancelled":
      return "Scan cancelled";
    case "done":
      return "Scan complete";
  }
};

const loadIgnoredHashes = (): Set<string> => {
  try {
    const raw = localStorage.getItem(IGNORED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x) => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
};

const saveIgnoredHashes = (hashes: Set<string>) => {
  try {
    localStorage.setItem(IGNORED_STORAGE_KEY, JSON.stringify(Array.from(hashes)));
  } catch {
    /* ignore storage errors */
  }
};

interface GroupCardProps {
  group: DupGroup;
  selected: Set<number>;
  collapsed: boolean;
  expandedAllCopies: boolean;
  focused: boolean;
  ignored: boolean;
  thumbUrl: string | null | undefined;
  thumbLoading: boolean;
  driveById: Map<number, DriveInfo>;
  tagById: Map<number, Tag>;
  multiDrive: boolean;
  onToggleFile: (group: DupGroup, fileId: number) => void;
  onKeepOnly: (group: DupGroup, fileId: number) => void;
  onKeepOldestInGroup: (group: DupGroup) => void;
  onClearGroup: (group: DupGroup) => void;
  onToggleCollapse: (hash: string) => void;
  onExpandCopies: (hash: string) => void;
  onToggleIgnore: (hash: string) => void;
  onFocusGroup: (hash: string, openInspector?: boolean) => void;
  onInspect: (file: FileRow) => void;
}

const GroupCard = memo(
  function GroupCard({
    group,
    selected,
    collapsed,
    expandedAllCopies,
    focused,
    ignored,
    thumbUrl,
    thumbLoading,
    driveById,
    tagById,
    multiDrive,
    onToggleFile,
    onKeepOnly,
    onKeepOldestInGroup,
    onClearGroup,
    onToggleCollapse,
    onExpandCopies,
    onToggleIgnore,
    onFocusGroup,
    onInspect,
  }: GroupCardProps) {
    const checkedCount = group.files.reduce((n, f) => n + (selected.has(f.id) ? 1 : 0), 0);
    const kind = groupKind(group);
    const GroupIcon = getKindIcon(kind);
    // Named after the copy worth keeping, not after "photo (1).jpg".
    const primaryFile = useMemo(() => pickKeeper(group.files, "best"), [group.files]);
    const title = primaryFile?.name || "Duplicate file";
    const distinctNames = useMemo(() => new Set(group.files.map((f) => f.name)).size, [group.files]);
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

    const shouldCap = !expandedAllCopies && group.files.length > EXPAND_THRESHOLD;
    const shownFiles = shouldCap ? group.files.slice(0, MAX_COLLAPSED_COPIES) : group.files;
    const hiddenCount = shouldCap ? group.files.length - MAX_COLLAPSED_COPIES : 0;
    const hiddenCheckedCount = shouldCap
      ? group.files.slice(MAX_COLLAPSED_COPIES).reduce((n, f) => n + (selected.has(f.id) ? 1 : 0), 0)
      : 0;

    return (
      <div
        data-dup-group={group.hash}
        className={`bg-neutral-900/70 border rounded-xl overflow-hidden transition-colors ${
          focused
            ? "border-emerald-500/80 ring-1 ring-emerald-500/35"
            : checkedCount > 0
            ? "border-red-900/60 shadow-xs"
            : "border-neutral-800 hover:border-neutral-700/90"
        }`}
      >
        {/* Group Header */}
        <div
          onClick={() => onFocusGroup(group.hash, false)}
          className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5 bg-neutral-900/90 ${
            collapsed ? "" : "border-b border-neutral-800/80"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(group.hash);
              }}
              aria-label={collapsed ? `Expand ${title}` : `Collapse ${title}`}
              aria-expanded={!collapsed}
              className="p-1 rounded-md text-neutral-500 hover:text-neutral-200 hover:bg-neutral-800 transition-colors shrink-0 cursor-pointer"
            >
              {collapsed ? (
                <ChevronRight className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

            {thumbUrl ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onFocusGroup(group.hash, true);
                }}
                title="Preview duplicate set"
                className="w-10 h-10 rounded-lg overflow-hidden border border-neutral-700/80 bg-neutral-950 shrink-0 cursor-pointer hover:border-emerald-500/60 transition-colors"
              >
                <img
                  src={thumbUrl}
                  alt={title}
                  loading="lazy"
                  decoding="async"
                  className="thumb-in w-full h-full object-cover"
                />
              </button>
            ) : thumbLoading ? (
              <Skeleton className="w-10 h-10 rounded-lg shrink-0" />
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onFocusGroup(group.hash, true);
                }}
                title="Preview duplicate set"
                className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 cursor-pointer hover:brightness-110 transition-colors ${KIND_BADGE_STYLE[kind]}`}
              >
                <GroupIcon className="w-4 h-4" />
              </button>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-semibold text-xs text-neutral-100 truncate" title={title}>
                  {title}
                </span>
                {checkedCount > 0 && (
                  <span className="shrink-0 px-1.5 py-px rounded-full bg-red-950/70 border border-red-800/70 text-[11px] font-medium text-red-300 tabular-nums">
                    {checkedCount}/{group.files.length} selected
                  </span>
                )}
                {ignored && (
                  <span className="shrink-0 px-1.5 py-px rounded-full bg-amber-950/70 border border-amber-800/70 text-[11px] font-medium text-amber-300">
                    Ignored
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-neutral-400 mt-0.5 tabular-nums">
                <span>
                  {isSizeOnly(group)
                    ? `${group.count} files · same size only`
                    : `${group.count} identical copies`}
                </span>
                {distinctNames > 1 && (
                  <>
                    <span className="text-neutral-600" aria-hidden="true">·</span>
                    <span>{distinctNames} different names</span>
                  </>
                )}
                <span className="text-neutral-600" aria-hidden="true">·</span>
                <span>{formatBytes(group.size)} each</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
            <span className="px-2 py-0.5 rounded-md bg-emerald-950/70 border border-emerald-800/70 text-[12px] font-semibold text-emerald-300 tabular-nums">
              Save {formatBytes(group.wasted)}
            </span>
            {checkedCount > 0 ? (
              <button
                type="button"
                onClick={() => onClearGroup(group)}
                className="px-2 py-1 rounded-md border border-neutral-700/80 bg-neutral-800/60 hover:bg-neutral-800 text-[12px] text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer"
              >
                Clear
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onKeepOldestInGroup(group)}
                title="Keep oldest copy and select the rest for removal"
                className="px-2 py-1 rounded-md border border-neutral-700/80 bg-neutral-800/60 hover:bg-neutral-800 text-[12px] text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer"
              >
                Keep oldest
              </button>
            )}
            <button
              type="button"
              onClick={() => onFocusGroup(group.hash, true)}
              title="Open preview panel for this set"
              aria-label={`Preview set ${title}`}
              className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
                focused
                  ? "bg-emerald-950/60 border-emerald-700 text-emerald-300"
                  : "border-transparent text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800"
              }`}
            >
              <PanelRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onToggleIgnore(group.hash)}
              title={ignored ? "Restore from ignored sets" : "Keep all copies and hide this set"}
              aria-label={ignored ? `Restore ignored set ${title}` : `Ignore set ${title}`}
              className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
                ignored
                  ? "bg-amber-950/60 border-amber-800 text-amber-300"
                  : "border-transparent text-neutral-500 hover:text-neutral-200 hover:bg-neutral-800"
              }`}
            >
              <EyeOff className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Copies */}
        {!collapsed && (
          <div className="divide-y divide-neutral-800/50">
            {shownFiles.map((file) => {
              const isChecked = selected.has(file.id);
              const isLastUnchecked = !isChecked && checkedCount >= group.files.length - 1;
              const Icon = getKindIcon(file.kind);
              const fullPath = file.absPath || file.relPath;
              const isOldest = file.id === oldestId;
              const isNewest = file.id === newestId;
              const copyName = isCopyLikeName(file.name);
              const hl = pathHighlights.get(file.id);
              const drive = multiDrive ? driveById.get(file.volumeId) : undefined;
              const fileTags = (file.tagIds || [])
                .map((tid) => tagById.get(tid))
                .filter((t): t is Tag => !!t);

              return (
                <div
                  key={file.id}
                  onClick={() => {
                    onFocusGroup(group.hash, false);
                    if (!isLastUnchecked && !file.offline) onToggleFile(group, file.id);
                  }}
                  className={`group/row relative flex items-center gap-2.5 py-2 pl-3 pr-2.5 transition-colors ${
                    isLastUnchecked || file.offline ? "cursor-default" : "cursor-pointer"
                  } ${
                    isChecked
                      ? "bg-red-950/30 text-red-100"
                      : isLastUnchecked
                      ? "bg-emerald-950/20"
                      : "hover:bg-neutral-800/50"
                  } ${file.offline ? "opacity-65" : ""}`}
                >
                  {/* Status accent bar */}
                  <span
                    aria-hidden="true"
                    className={`absolute left-0 top-0 bottom-0 w-0.5 transition-colors ${
                      isChecked
                        ? "bg-red-500"
                        : isLastUnchecked
                        ? "bg-emerald-500"
                        : "bg-transparent"
                    }`}
                  />

                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={isLastUnchecked || file.offline}
                    aria-label={`Select ${file.name} in ${folderOf(file)} for removal`}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => onToggleFile(group, file.id)}
                    title={
                      file.offline
                        ? "Drive is offline — plug it in to remove this copy"
                        : isLastUnchecked
                        ? "At least one copy must be kept"
                        : "Select this copy for removal"
                    }
                    className="w-3.5 h-3.5 shrink-0 rounded border-neutral-600 bg-neutral-900 text-red-500 focus:ring-0 focus:ring-offset-0 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  />

                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isChecked
                        ? "text-red-400"
                        : isLastUnchecked
                        ? "text-emerald-400"
                        : "text-neutral-500"
                    }`}
                  />

                  <div className="min-w-0 flex-1" title={fullPath}>
                    <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                      <span
                        className={`truncate font-sans text-xs font-medium ${
                          isChecked ? "text-red-200 line-through decoration-red-400/50" : "text-neutral-200"
                        }`}
                      >
                        {file.name}
                      </span>
                      {isLastUnchecked && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-emerald-950/70 border border-emerald-800/70 text-[11px] font-medium text-emerald-300">
                          Kept
                        </span>
                      )}
                      {isChecked && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-red-950/70 border border-red-800/70 text-[11px] font-medium text-red-300">
                          Remove
                        </span>
                      )}
                      {isOldest && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-neutral-800 border border-neutral-700/80 text-[11px] text-neutral-400">
                          Oldest
                        </span>
                      )}
                      {isNewest && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-neutral-800 border border-neutral-700/80 text-[11px] text-neutral-400">
                          Newest
                        </span>
                      )}
                      {group.systemIds?.includes(file.id) && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-amber-950/60 border border-amber-800/70 text-[11px] text-amber-300">
                          System or app
                        </span>
                      )}
                      {copyName && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-amber-950/50 border border-amber-800/60 text-[11px] text-amber-300">
                          Copy name
                        </span>
                      )}
                      {file.offline && (
                        <span className="shrink-0 px-1.5 py-px rounded bg-amber-950/60 border border-amber-800/70 text-[11px] text-amber-300">
                          Offline
                        </span>
                      )}
                      {fileTags.slice(0, 2).map((t) => (
                        <span
                          key={t.id}
                          className="hidden sm:inline-flex items-center gap-1 shrink-0 px-1.5 py-px rounded-full bg-neutral-900 border border-neutral-700/80 text-[11px] text-neutral-300 max-w-[90px]"
                          title={`${t.category ? `${t.category} / ` : ""}${t.name}`}
                        >
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: t.color || "#10b981" }}
                          />
                          <span className="truncate">{t.name}</span>
                        </span>
                      ))}
                      {fileTags.length > 2 && (
                        <span className="tabular-nums hidden sm:inline shrink-0 text-[11px] text-neutral-500">
                          +{fileTags.length - 2}
                        </span>
                      )}
                    </div>
                    <div className="tabular-nums flex items-center gap-1.5 truncate text-[12px] text-neutral-500 mt-0.5">
                      {multiDrive && (
                        <span className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-neutral-800/80 border border-neutral-700/70 text-[11px] font-sans text-neutral-300 shrink-0">
                          <HardDrive className="w-2.5 h-2.5 text-neutral-400" />
                          {drive?.label || `Drive #${file.volumeId}`}
                        </span>
                      )}
                      <span className="truncate">
                        {hl ? (
                          <>
                            <span>{hl.prefix}</span>
                            {hl.diff && (
                              <span className="text-neutral-300 font-medium">{hl.diff}</span>
                            )}
                            <span>{hl.suffix}</span>
                          </>
                        ) : (
                          folderOf(file)
                        )}
                      </span>
                    </div>
                  </div>

                  <span className="hidden md:block shrink-0 text-[12px] text-neutral-400 tabular-nums whitespace-nowrap">
                    {formatDate(file.mtimeNs)}
                  </span>

                  <div
                    className="flex items-center gap-0.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      title="Keep only this copy"
                      aria-label={`Keep only ${file.name} in ${folderOf(file)}`}
                      onClick={() => onKeepOnly(group, file.id)}
                      className={`px-1.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                        isLastUnchecked
                          ? "text-emerald-400 bg-emerald-950/50 border border-emerald-800/60"
                          : "text-neutral-400 hover:text-emerald-300 hover:bg-emerald-950/40 border border-transparent"
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span className="hidden lg:inline">Keep only this</span>
                    </button>
                    <button
                      type="button"
                      title="Inspect file details"
                      aria-label={`Inspect ${file.name}`}
                      onClick={() => onInspect(file)}
                      className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
                    >
                      <Info className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Open file"
                      aria-label={`Open ${file.name}`}
                      disabled={file.offline}
                      onClick={() => openFile(file.id)}
                      className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 disabled:opacity-40 transition-colors cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Show in folder"
                      aria-label={`Show ${file.name} in folder`}
                      disabled={file.offline}
                      onClick={() => revealFile(file.id)}
                      className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 disabled:opacity-40 transition-colors cursor-pointer"
                    >
                      <Folder className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}

            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => onExpandCopies(group.hash)}
                className="w-full py-2 px-3 text-center text-[12px] font-medium text-emerald-400 hover:text-emerald-300 hover:bg-neutral-800/40 transition-colors cursor-pointer"
              >
                Show {hiddenCount.toLocaleString()} more {hiddenCount === 1 ? "copy" : "copies"}
                {hiddenCheckedCount > 0 && ` (${hiddenCheckedCount} selected)`}
              </button>
            )}
          </div>
        )}
      </div>
    );
  },
  (prev, next) =>
    prev.group === next.group &&
    prev.collapsed === next.collapsed &&
    prev.expandedAllCopies === next.expandedAllCopies &&
    prev.focused === next.focused &&
    prev.ignored === next.ignored &&
    prev.thumbUrl === next.thumbUrl &&
    prev.thumbLoading === next.thumbLoading &&
    prev.driveById === next.driveById &&
    prev.tagById === next.tagById &&
    prev.multiDrive === next.multiDrive &&
    prev.onToggleFile === next.onToggleFile &&
    prev.onKeepOnly === next.onKeepOnly &&
    prev.onKeepOldestInGroup === next.onKeepOldestInGroup &&
    prev.onClearGroup === next.onClearGroup &&
    prev.onToggleCollapse === next.onToggleCollapse &&
    prev.onExpandCopies === next.onExpandCopies &&
    prev.onToggleIgnore === next.onToggleIgnore &&
    prev.onFocusGroup === next.onFocusGroup &&
    prev.onInspect === next.onInspect &&
    prev.group.files.every((f) => prev.selected.has(f.id) === next.selected.has(f.id))
);

interface DuplicatesProps {
  /** Show where Arkiv's trash can be emptied. */
  onOpenTrash?: () => void;
}

export const Duplicates: React.FC<DuplicatesProps> = ({ onOpenTrash }) => {
  const toast = useToast();

  const [allGroups, setGroups] = useState<DupGroup[]>([]);
  const [leaveOutSystem, setLeaveOutSystem] = useLeaveOutSystemFiles();
  const ownGroups = useMemo(() => leaveOutSystemFiles(allGroups), [allGroups]);
  /** Everything below works on these: what is left out can't be shown, counted or picked. */
  const groups = leaveOutSystem ? ownGroups : allGroups;
  const leftOutCopies = useMemo(() => {
    const extras = (list: DupGroup[]) => list.reduce((n, g) => n + Math.max(0, g.count - 1), 0);
    return extras(allGroups) - extras(ownGroups);
  }, [allGroups, ownGroups]);
  const systemIds = useMemo(() => new Set(allGroups.flatMap((g) => g.systemIds ?? [])), [allGroups]);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<DupProgress | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isTrashing, setIsTrashing] = useState(false);

  const [selectedFileIds, setSelectedFileIds] = useState<Set<number>>(new Set());
  const [selectionUndoStack, setSelectionUndoStack] = useState<Set<number>[]>([]);
  const [ignoredHashes, setIgnoredHashes] = useState<Set<string>>(() => loadIgnoredHashes());

  const [reviewTrashOpen, setReviewTrashOpen] = useState(false);
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [shredOpen, setShredOpen] = useState(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(() => {
    try {
      return localStorage.getItem(OPTIONS_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  /** What the last clean up moved to the trash. */
  const [cleaned, setCleaned] = useState<{ files: number; bytes: number } | null>(null);
  const [detailFile, setDetailFile] = useState<FileRow | null>(null);

  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [kindFilter, setKindFilter] = useState<Kind | "all">("all");
  const [triageFilter, setTriageFilter] = useState<TriageFilter>("all");
  const [locationFilter, setLocationFilter] = useState<LocationFilter>("all");
  const [minSize, setMinSize] = useState<number>(0);
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [includeSubfolders, setIncludeSubfolders] = useState(true);
  const [sortBy, setSortBy] = useState<GroupSort>("wasted");

  const [collapsedHashes, setCollapsedHashes] = useState<Set<string>>(new Set());
  const [expandedCopyHashes, setExpandedCopyHashes] = useState<Set<string>>(new Set());

  const [foldersPanelOpen, setFoldersPanelOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [focusedHash, setFocusedHash] = useState<string | null>(null);

  const [smartMenuOpen, setSmartMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const smartMenuRef = useRef<HTMLDivElement>(null);
  const moreActionsRef = useRef<HTMLDivElement>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const scanTokenRef = useRef(0);
  const suppressNextReloadRef = useRef(false);
  const progressSampleRef = useRef<{
    phase: DupProgress["phase"];
    t: number;
    done: number;
    bytesDone: number;
  } | null>(null);

  // Re-render when shared thumbnail cache delivers loaded previews.
  const [, bumpThumbs] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeThumbs(bumpThumbs), []);

  const driveById = useMemo(() => {
    const m = new Map<number, DriveInfo>();
    for (const d of drives) m.set(d.id, d);
    return m;
  }, [drives]);

  const tagById = useMemo(() => {
    const m = new Map<number, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const commitSelection = useCallback((updater: (prev: Set<number>) => Set<number>, recordUndo = false) => {
    setSelectedFileIds((prev) => {
      const next = updater(prev);
      if (recordUndo && next !== prev) {
        setSelectionUndoStack((stack) => [...stack.slice(-(MAX_SELECTION_UNDO - 1)), prev]);
      }
      return next;
    });
  }, []);

  const handleUndoSelection = useCallback(() => {
    setSelectionUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const last = stack[stack.length - 1];
      setSelectedFileIds(last);
      return stack.slice(0, -1);
    });
  }, []);

  const fetchDuplicates = useCallback(async () => {
    const token = ++scanTokenRef.current;
    setLoading(true);
    setCancelled(false);
    setErrorMsg(null);
    progressSampleRef.current = { phase: "scanning", t: Date.now(), done: 0, bytesDone: 0 };
    setProgress({
      phase: "scanning",
      done: 0,
      total: 0,
      bytesDone: 0,
      bytesTotal: 0,
      cachedCount: 0,
    });

    // Refresh drives and tags in parallel without blocking duplicates results.
    void Promise.all([
      listDrives().catch(() => [] as DriveInfo[]),
      listTags().catch(() => [] as Tag[]),
    ]).then(([d, t]) => {
      if (scanTokenRef.current === token) {
        setDrives(d);
        setTags(t);
      }
    });

    try {
      const res = await getDuplicates(null, (p) => {
        if (scanTokenRef.current !== token) return;
        const sample = progressSampleRef.current;
        if (!sample || sample.phase !== p.phase) {
          progressSampleRef.current = {
            phase: p.phase,
            t: Date.now(),
            done: p.done,
            bytesDone: p.bytesDone,
          };
        }
        setProgress(p);
      });
      if (scanTokenRef.current !== token) return;
      if (res.cancelled) {
        setCancelled(true);
        return;
      }
      setGroups(res.groups);
      setDurationMs(typeof res.durationMs === "number" ? res.durationMs : null);
      // Drop selections for any file IDs that no longer exist in results.
      setSelectedFileIds((prev) => {
        if (prev.size === 0) return prev;
        const valid = new Set<number>();
        for (const g of res.groups) for (const f of g.files) if (prev.has(f.id)) valid.add(f.id);
        return valid.size === prev.size ? prev : valid;
      });
    } catch (err) {
      if (scanTokenRef.current !== token) return;
      console.error("Failed to load duplicates:", err);
      setErrorMsg(`Failed to find duplicates: ${errorMessage(err)}`);
    } finally {
      if (scanTokenRef.current === token) {
        setLoading(false);
        setProgress(null);
        progressSampleRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    void fetchDuplicates();
    return () => {
      scanTokenRef.current++;
      void cancelDuplicates();
    };
  }, [fetchDuplicates]);

  // Reload if the catalog changed elsewhere (e.g. Undo in toast or History).
  useCatalogChanged((returning) => {
    const own = suppressNextReloadRef.current;
    suppressNextReloadRef.current = false;
    if (own && !returning) return;
    setCleaned(null);
    void fetchDuplicates();
  });

  // Files that are left out must not stay picked where nobody can see them.
  useEffect(() => {
    if (!leaveOutSystem || systemIds.size === 0) return;
    const withoutSystem = (ids: Set<number>) => {
      const own = new Set([...ids].filter((id) => !systemIds.has(id)));
      return own.size === ids.size ? ids : own;
    };
    setSelectedFileIds(withoutSystem);
    setSelectionUndoStack((stack) => stack.map(withoutSystem));
  }, [leaveOutSystem, systemIds]);

  const toggleOptions = () => {
    const next = !optionsOpen;
    setOptionsOpen(next);
    if (!next) {
      setFoldersPanelOpen(false);
      setInspectorOpen(false);
      setSmartMenuOpen(false);
    }
    try {
      localStorage.setItem(OPTIONS_STORAGE_KEY, next ? "1" : "0");
    } catch {
      /* per-viewer convenience only */
    }
  };

  // Close Smart Select & More Actions dropdowns on click outside or Escape.
  useEffect(() => {
    if (!smartMenuOpen && !moreActionsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (smartMenuOpen && smartMenuRef.current && !smartMenuRef.current.contains(e.target as Node)) {
        setSmartMenuOpen(false);
      }
      if (moreActionsOpen && moreActionsRef.current && !moreActionsRef.current.contains(e.target as Node)) {
        setMoreActionsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSmartMenuOpen(false);
        setMoreActionsOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [smartMenuOpen, moreActionsOpen]);

  // Precompute lookup maps and summary metrics once per groups/ignored change.
  const {
    activeGroups,
    ignoredGroupsCount,
    searchIndex,
    fileById,
    groupHashByFileId,
    hasSizeOnly,
    totalWasted,
    totalExtraCopies,
    kindCounts,
    topFolders,
    volumeSummaries,
    multiDrive,
    hasAnyTaggedCopy,
  } = useMemo(() => {
    const sIdx = new Map<string, string>();
    const fMap = new Map<number, FileRow>();
    const gMap = new Map<number, string>();
    const kCounts = new Map<Kind, { count: number; wasted: number }>();
    const active: DupGroup[] = [];
    let ignoredCount = 0;
    let wasted = 0;
    let extra = 0;
    let sizeOnly = false;
    let anyTagged = false;

    for (const g of groups) {
      sIdx.set(g.hash, buildGroupSearchText(g));
      if (isSizeOnly(g)) sizeOnly = true;
      for (const f of g.files) {
        fMap.set(f.id, f);
        gMap.set(f.id, g.hash);
        if (f.tagIds && f.tagIds.length > 0) anyTagged = true;
      }

      if (ignoredHashes.has(g.hash)) {
        ignoredCount++;
        continue;
      }

      active.push(g);
      wasted += g.wasted;
      extra += Math.max(0, g.count - 1);
      const k = groupKind(g);
      const cur = kCounts.get(k) || { count: 0, wasted: 0 };
      cur.count += 1;
      cur.wasted += g.wasted;
      kCounts.set(k, cur);
    }

    const sortedKinds = Array.from(kCounts.entries()).sort((a, b) => b[1].wasted - a[1].wasted);
    const folders = computeDuplicateFolders(active).slice(0, 6);
    const volumes = computeVolumeSummaries(active);

    return {
      activeGroups: active,
      ignoredGroupsCount: ignoredCount,
      searchIndex: sIdx,
      fileById: fMap,
      groupHashByFileId: gMap,
      hasSizeOnly: sizeOnly,
      totalWasted: wasted,
      totalExtraCopies: extra,
      kindCounts: sortedKinds,
      topFolders: folders,
      volumeSummaries: volumes,
      multiDrive: volumes.length > 1,
      hasAnyTaggedCopy: anyTagged,
    };
  }, [groups, ignoredHashes]);

  const folderCleanupStats = useMemo(
    () => (foldersPanelOpen ? computeFolderCleanupStats(activeGroups, includeSubfolders) : []),
    [foldersPanelOpen, activeGroups, includeSubfolders]
  );

  // Triage counts across active groups.
  const { selectedSetsCount, undecidedSetsCount } = useMemo(() => {
    let sel = 0;
    for (const g of activeGroups) {
      if (g.files.some((f) => selectedFileIds.has(f.id))) sel++;
    }
    return {
      selectedSetsCount: sel,
      undecidedSetsCount: activeGroups.length - sel,
    };
  }, [activeGroups, selectedFileIds]);

  // Reset kind/triage filters if they become empty.
  useEffect(() => {
    if (kindFilter !== "all" && !kindCounts.some(([k]) => k === kindFilter)) {
      setKindFilter("all");
    }
  }, [kindFilter, kindCounts]);

  useEffect(() => {
    if (triageFilter === "ignored" && ignoredGroupsCount === 0) {
      setTriageFilter("all");
    }
  }, [triageFilter, ignoredGroupsCount]);

  const visibleGroups = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase();
    const base = triageFilter === "ignored"
      ? groups.filter((g) => ignoredHashes.has(g.hash))
      : activeGroups;

    const list = base.filter((g) => {
      if (kindFilter !== "all" && groupKind(g) !== kindFilter) return false;
      if (minSize > 0 && g.size < minSize) return false;
      if (locationFilter !== "all" && classifyGroupLocation(g) !== locationFilter) return false;
      if (
        folderFilter &&
        !g.files.some((f) => isFolderMatch(folderOf(f), folderFilter, includeSubfolders))
      ) {
        return false;
      }
      if (triageFilter === "selected" && !g.files.some((f) => selectedFileIds.has(f.id))) {
        return false;
      }
      if (triageFilter === "undecided" && g.files.some((f) => selectedFileIds.has(f.id))) {
        return false;
      }
      if (q && !(searchIndex.get(g.hash) || "").includes(q)) return false;
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === "size") return b.size - a.size || b.wasted - a.wasted;
      if (sortBy === "count") return b.count - a.count || b.wasted - a.wasted;
      if (sortBy === "name") {
        return (a.files[0]?.name || "").localeCompare(b.files[0]?.name || "", undefined, {
          numeric: true,
          sensitivity: "base",
        });
      }
      return b.wasted - a.wasted;
    });
    return list;
  }, [
    groups,
    activeGroups,
    ignoredHashes,
    deferredFilter,
    kindFilter,
    triageFilter,
    locationFilter,
    minSize,
    folderFilter,
    includeSubfolders,
    selectedFileIds,
    sortBy,
    searchIndex,
  ]);

  const filteredWasted = useMemo(
    () => visibleGroups.reduce((acc, g) => acc + g.wasted, 0),
    [visibleGroups]
  );

  // What "Clean up for me" would pick in the sets on screen: never system or app
  // files, also when those are listed.
  const forMe = useMemo(() => {
    const target = leaveOutSystemFiles(triageFilter === "ignored" ? [] : visibleGroups);
    const picked = pickExtras(target, new Set());
    let bytes = 0;
    let sets = 0;
    for (const g of target) {
      const n = g.files.reduce((c, f) => c + (picked.has(f.id) ? 1 : 0), 0);
      bytes += n * g.size;
      if (n > 0) sets++;
    }
    return { target, files: picked.size, bytes, sets };
  }, [visibleGroups, triageFilter]);

  const handleCleanUpForMe = () => {
    commitSelection((prev) => pickExtras(forMe.target, prev), true);
    setReviewTrashOpen(true);
  };

  // Strategy preview stats (only computed while Smart Select menu is open).
  const strategyPreview = useMemo(() => {
    if (!smartMenuOpen) return null;
    const target = triageFilter === "ignored" ? activeGroups : visibleGroups;
    const stats = computeStrategyStats(target, "oldest");
    return { ...stats, targetCount: target.length };
  }, [smartMenuOpen, triageFilter, activeGroups, visibleGroups]);

  // O(selectedFileIds.size) instead of scanning every group.
  const { selectedBytes, selectedGroupCount, selectedFilesList } = useMemo(() => {
    let bytes = 0;
    const groupHashes = new Set<string>();
    const list: FileRow[] = [];
    for (const id of selectedFileIds) {
      const f = fileById.get(id);
      if (!f) continue;
      bytes += f.size;
      list.push(f);
      const gh = groupHashByFileId.get(id);
      if (gh) groupHashes.add(gh);
    }
    return {
      selectedBytes: bytes,
      selectedGroupCount: groupHashes.size,
      selectedFilesList: list,
    };
  }, [selectedFileIds, fileById, groupHashByFileId]);

  const selectionPct = totalWasted > 0 ? Math.min(100, (selectedBytes / totalWasted) * 100) : 0;

  // Keep focusedHash synced with visibleGroups.
  const focusedIndex = useMemo(() => {
    if (visibleGroups.length === 0) return -1;
    if (!focusedHash) return 0;
    const idx = visibleGroups.findIndex((g) => g.hash === focusedHash);
    return idx >= 0 ? idx : 0;
  }, [visibleGroups, focusedHash]);

  const focusedGroup = focusedIndex >= 0 ? visibleGroups[focusedIndex] : null;

  const rowVirtualizer = useVirtualizer({
    count: visibleGroups.length,
    getScrollElement: () => parentRef.current,
    initialRect: { width: 800, height: 600 },
    estimateSize: (i) => {
      const g = visibleGroups[i];
      if (!g) return 120;
      if (collapsedHashes.has(g.hash)) return 72;
      const capped = !expandedCopyHashes.has(g.hash) && g.files.length > EXPAND_THRESHOLD;
      const rows = capped ? MAX_COLLAPSED_COPIES + 1 : g.files.length;
      return 62 + rows * 48 + 12;
    },
    overscan: 4,
    getItemKey: (i) => visibleGroups[i]?.hash ?? `group-${i}`,
  });

  // In environments where the scroll container just mounted after loading
  // finished, ensure the virtualizer picks up the element and computes sizes.
  useEffect(() => {
    if (visibleGroups.length > 0 && parentRef.current) {
      rowVirtualizer.measure();
    }
  }, [visibleGroups.length, rowVirtualizer]);

  // Scroll back to top on filter/sort changes.
  useEffect(() => {
    if (parentRef.current) parentRef.current.scrollTop = 0;
  }, [deferredFilter, kindFilter, triageFilter, locationFilter, minSize, folderFilter, sortBy]);

  const virtualItems = rowVirtualizer.getVirtualItems();

  // Request at most 1 thumbnail per visible virtualized image group (+ focused inspector group).
  const firstVisIdx = virtualItems.length ? virtualItems[0].index : 0;
  const lastVisIdx = virtualItems.length ? virtualItems[virtualItems.length - 1].index : -1;
  useEffect(() => {
    const ids: number[] = [];
    for (let i = firstVisIdx; i <= lastVisIdx; i++) {
      const g = visibleGroups[i];
      if (!g) continue;
      const candidate = thumbCandidateOf(g);
      if (candidate) ids.push(candidate.id);
    }
    if (inspectorOpen && focusedGroup) {
      const c = thumbCandidateOf(focusedGroup);
      if (c && !ids.includes(c.id)) ids.push(c.id);
    }
    if (ids.length > 0) requestThumbs(ids);
  }, [firstVisIdx, lastVisIdx, visibleGroups, inspectorOpen, focusedGroup]);

  const handleToggleFile = useCallback((group: DupGroup, fileId: number) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) {
        next.delete(fileId);
      } else {
        const checkedInGroup = group.files.filter((f) => next.has(f.id)).length;
        if (checkedInGroup < group.files.length - 1) next.add(fileId);
      }
      return next;
    });
  }, []);

  const handleKeepOnly = useCallback((group: DupGroup, fileId: number) => {
    setSelectedFileIds((prev) => selectKeepOnly(group, fileId, prev));
  }, []);

  const handleKeepStrategyInGroup = useCallback(
    (group: DupGroup, strategy: "oldest" | "newest" | "cleanName") => {
      const keep = pickKeeper(group.files, strategy);
      setSelectedFileIds((prev) => selectKeepOnly(group, keep.id, prev));
    },
    []
  );

  const handleKeepOldestInGroup = useCallback((group: DupGroup) => {
    const keep = pickKeeper(group.files, "oldest");
    setSelectedFileIds((prev) => selectKeepOnly(group, keep.id, prev));
  }, []);

  const handleClearGroup = useCallback((group: DupGroup) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      for (const f of group.files) next.delete(f.id);
      return next;
    });
  }, []);

  const handleToggleCollapse = useCallback((hash: string) => {
    setCollapsedHashes((prev) => {
      const next = new Set(prev);
      if (next.has(hash)) next.delete(hash);
      else next.add(hash);
      return next;
    });
  }, []);

  const handleExpandCopies = useCallback((hash: string) => {
    setExpandedCopyHashes((prev) => {
      const next = new Set(prev);
      next.add(hash);
      return next;
    });
  }, []);

  const handleToggleIgnore = useCallback(
    (hash: string) => {
      const wasIgnored = ignoredHashes.has(hash);
      const next = new Set(ignoredHashes);
      if (wasIgnored) {
        next.delete(hash);
      } else {
        next.add(hash);
        const grp = groups.find((g) => g.hash === hash);
        if (grp) {
          setSelectedFileIds((sel) => {
            const s = new Set(sel);
            for (const f of grp.files) s.delete(f.id);
            return s;
          });
        }
      }
      setIgnoredHashes(next);
      saveIgnoredHashes(next);
      toast.info(
        wasIgnored
          ? "Restored duplicate set to cleanup list"
          : "Kept all copies — hidden from cleanup list"
      );
    },
    [ignoredHashes, groups, toast]
  );

  const handleFocusGroup = useCallback((hash: string, openInspector = false) => {
    setFocusedHash(hash);
    if (openInspector) setInspectorOpen(true);
  }, []);

  const stepFocus = useCallback(
    (delta: number) => {
      if (visibleGroups.length === 0) return;
      const nextIdx = Math.max(0, Math.min(visibleGroups.length - 1, focusedIndex + delta));
      const target = visibleGroups[nextIdx];
      if (!target) return;
      setFocusedHash(target.hash);
      rowVirtualizer.scrollToIndex(nextIdx, { align: "auto" });
    },
    [visibleGroups, focusedIndex, rowVirtualizer]
  );

  // Page-scoped keyboard triage shortcuts (guarded against inputs, modals, and hidden tab).
  const pageActive = usePageActive();
  useEffect(() => {
    if (!pageActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (reviewTrashOpen || moveModalOpen || shredOpen || !!detailFile) return;
      if (document.querySelector('[role="dialog"]')) return;

      const activeEl = document.activeElement;
      const isInput =
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT" ||
          (activeEl as HTMLElement).isContentEditable);
      if (isInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (selectionUndoStack.length > 0) {
          e.preventDefault();
          handleUndoSelection();
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === "j" || e.key === "ArrowDown") {
        if (visibleGroups.length > 0) {
          e.preventDefault();
          stepFocus(1);
        }
      } else if (k === "k" || e.key === "ArrowUp") {
        if (visibleGroups.length > 0) {
          e.preventDefault();
          stepFocus(-1);
        }
      } else if (k === "p") {
        e.preventDefault();
        setInspectorOpen((v) => !v);
      } else if (k === "f") {
        e.preventDefault();
        setFoldersPanelOpen((v) => !v);
      } else if (k === "e" && focusedGroup) {
        e.preventDefault();
        handleKeepStrategyInGroup(focusedGroup, "oldest");
      } else if (k === "n" && focusedGroup) {
        e.preventDefault();
        handleKeepStrategyInGroup(focusedGroup, "newest");
      } else if (k === "c" && focusedGroup) {
        e.preventDefault();
        handleKeepStrategyInGroup(focusedGroup, "cleanName");
      } else if (k === "x" && focusedGroup) {
        e.preventDefault();
        handleClearGroup(focusedGroup);
      } else if (k === "h" && focusedGroup) {
        e.preventDefault();
        handleToggleIgnore(focusedGroup.hash);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    pageActive,
    reviewTrashOpen,
    moveModalOpen,
    shredOpen,
    detailFile,
    selectionUndoStack.length,
    visibleGroups.length,
    focusedGroup,
    stepFocus,
    handleUndoSelection,
    handleKeepStrategyInGroup,
    handleClearGroup,
    handleToggleIgnore,
  ]);

  const allVisibleCollapsed =
    visibleGroups.length > 0 && visibleGroups.every((g) => collapsedHashes.has(g.hash));

  const handleToggleCollapseAll = () => {
    if (allVisibleCollapsed) {
      setCollapsedHashes((prev) => {
        const next = new Set(prev);
        for (const g of visibleGroups) next.delete(g.hash);
        return next;
      });
    } else {
      setCollapsedHashes((prev) => {
        const next = new Set(prev);
        for (const g of visibleGroups) next.add(g.hash);
        return next;
      });
    }
  };

  const handleApplyStrategy = (strategy: KeepStrategy) => {
    const target = triageFilter === "ignored" ? activeGroups : visibleGroups;
    commitSelection(() => selectByStrategy(target, strategy), true);
    setSmartMenuOpen(false);
  };

  const handleSelectInFolder = (folder: string, sub = false) => {
    const target = triageFilter === "ignored" ? activeGroups : visibleGroups;
    commitSelection((prev) => selectInFolder(target, folder, prev, sub), true);
    setSmartMenuOpen(false);
  };

  const handlePreferFolder = (folder: string, sub = false) => {
    const target = triageFilter === "ignored" ? activeGroups : visibleGroups;
    commitSelection((prev) => selectPreferFolder(target, folder, prev, sub), true);
  };

  const handleSelectInVolume = (volumeId: number) => {
    const target = triageFilter === "ignored" ? activeGroups : visibleGroups;
    commitSelection((prev) => selectInVolume(target, volumeId, prev), true);
  };

  const handlePreferVolume = (volumeId: number) => {
    const target = triageFilter === "ignored" ? activeGroups : visibleGroups;
    commitSelection((prev) => selectPreferVolume(target, volumeId, prev), true);
  };

  const handleDeselectOffline = () => {
    commitSelection((prev) => {
      const next = new Set<number>();
      for (const id of prev) {
        if (!fileById.get(id)?.offline) next.add(id);
      }
      return next;
    }, true);
  };

  const handleStopScan = () => {
    scanTokenRef.current++;
    setLoading(false);
    setProgress(null);
    progressSampleRef.current = null;
    setCancelled(true);
    void cancelDuplicates();
  };

  const handleTrashSelected = async (preserveTags: boolean) => {
    const ids = Array.from(selectedFileIds);
    if (ids.length === 0) return;
    setIsTrashing(true);
    try {
      // Optionally preserve unique tags from trashed copies onto kept copies first.
      let preservedCount = 0;
      if (preserveTags) {
        const plan = findTagTransferCandidates(groups, selectedFileIds);
        for (const item of plan.transfers) {
          try {
            await tagFiles(item.targetFileIds, item.tagId);
            preservedCount += item.targetFileIds.length;
          } catch (tagErr) {
            console.warn("Tag preservation failed for tag", item.tagId, tagErr);
          }
        }
      }

      const bytes = selectedBytes;
      const report = await trashFiles(ids);
      const baseSummary = describeReport("Moved to safe trash:", report);
      const summary =
        preservedCount > 0 ? `${baseSummary} · preserved tags on kept copies` : baseSummary;
      if (report.failed > 0) {
        toast.error(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      } else {
        toast.success(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      }

      setReviewTrashOpen(false);
      setSelectedFileIds(new Set());
      setSelectionUndoStack([]);

      const allMoved = report.failed === 0 && report.skipped === 0 && report.ok > 0;
      if (allMoved) {
        // Optimistically remove trashed copies without re-scanning disk.
        setGroups((prev) => pruneTrashedFromGroups(prev, new Set(ids)));
        suppressNextReloadRef.current = true;
        notifyCatalogChanged();
      } else {
        notifyCatalogChanged();
        await fetchDuplicates();
      }
      setCleaned(allMoved ? { files: report.ok, bytes } : null);
    } catch (err) {
      const msg = `Trash failed: ${errorMessage(err)}`;
      setErrorMsg(msg);
      toast.error(msg);
      setReviewTrashOpen(false);
    } finally {
      setIsTrashing(false);
    }
  };

  const handleMoveSelected = async (destination: string) => {
    const ids = Array.from(selectedFileIds);
    if (ids.length === 0) return;
    try {
      const report = await moveFiles(ids, destination);
      const summary = describeReport("Moved duplicates:", report);
      if (report.failed > 0) {
        toast.error(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      } else {
        toast.success(summary, { undoBatch: report.ok > 0 ? report.batch : undefined });
      }
      setMoveModalOpen(false);
      setSelectedFileIds(new Set());
      setSelectionUndoStack([]);
      notifyCatalogChanged();
      await fetchDuplicates();
    } catch (err) {
      toast.error(`Move failed: ${errorMessage(err)}`);
    }
  };

  const hasActiveFilters =
    filter.trim().length > 0 ||
    kindFilter !== "all" ||
    triageFilter !== "all" ||
    locationFilter !== "all" ||
    minSize > 0 ||
    folderFilter !== null;

  const resetAllFilters = () => {
    setFilter("");
    setKindFilter("all");
    setTriageFilter("all");
    setLocationFilter("all");
    setMinSize(0);
    setFolderFilter(null);
  };

  const progressPct = (() => {
    if (!progress) return null;
    if (progress.phase === "hashing" && progress.bytesTotal > 0) {
      return Math.min(100, Math.round((progress.bytesDone / progress.bytesTotal) * 100));
    }
    if (progress.total > 0) {
      return Math.min(100, Math.round((progress.done / progress.total) * 100));
    }
    return null;
  })();

  const progressRateAndEta = (() => {
    const sample = progressSampleRef.current;
    if (!progress || !sample || sample.phase !== progress.phase) return null;
    const elapsedSec = (Date.now() - sample.t) / 1000;
    if (elapsedSec < 1.5) return null;
    if (progress.bytesTotal > 0 && progress.bytesDone > sample.bytesDone) {
      const bps = (progress.bytesDone - sample.bytesDone) / elapsedSec;
      const rem = progress.bytesTotal - progress.bytesDone;
      return {
        rate: `${formatBytes(bps)}/s`,
        eta: rem > 0 ? formatEta(rem / bps) : null,
      };
    }
    if (progress.total > 0 && progress.done > sample.done) {
      const fps = (progress.done - sample.done) / elapsedSec;
      const rem = progress.total - progress.done;
      return {
        rate: `${Math.round(fps).toLocaleString()} files/s`,
        eta: rem > 0 ? formatEta(rem / fps) : null,
      };
    }
    return null;
  })();

  const inspectorThumbCand = focusedGroup ? thumbCandidateOf(focusedGroup) : undefined;
  const inspectorThumbCached = inspectorThumbCand ? getCachedThumb(inspectorThumbCand.id) : null;
  const inspectorThumbLoading = inspectorThumbCand !== undefined && inspectorThumbCached === undefined;

  return (
    <div
      ref={containerRef}
      id="page-duplicates"
      className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200 relative"
    >
      {/* The one thing to do here */}
      {(allGroups.length > 0 || (!loading && !errorMsg && !cancelled)) && (
        <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-900/50 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 shrink-0">
          <div className="min-w-0" aria-live="polite">
            <h2 className="text-lg font-semibold text-neutral-100 leading-tight tabular-nums">
              {forMe.files > 0
                ? `You can free ${formatBytes(forMe.bytes)}`
                : visibleGroups.length > 0
                  ? "Nothing Arkiv would remove by itself"
                  : groups.length === 0
                    ? "All clean"
                    : "Nothing to clean up here"}
            </h2>
            <p className="text-xs text-neutral-400 mt-0.5 tabular-nums">
              {forMe.files > 0 ? (
                <>
                  {forMe.files.toLocaleString()} extra {forMe.files === 1 ? "copy" : "copies"} of{" "}
                  {forMe.sets.toLocaleString()} {forMe.sets === 1 ? "file" : "files"}
                  {hasActiveFilters ? " in this list" : ""}.{" "}
                  {multiDrive ? "Every drive keeps its best copy." : "The best copy always stays."}
                </>
              ) : visibleGroups.length > 0 ? (
                triageFilter === "ignored" ? (
                  "You chose to keep all copies of these."
                ) : forMe.target.length > 0 ? (
                  "The other copies are on another drive and may be your backup. You can still pick some yourself."
                ) : (
                  "These belong to the system or to apps. You can still pick some yourself."
                )
              ) : hasActiveFilters ? (
                "Nothing matches what you searched for."
              ) : (
                "No extra copies of your own files."
              )}
            </p>
            {hasSizeOnly && (
              <span
                className="inline-block mt-1.5 px-2 py-0.5 rounded-full bg-amber-950/70 border border-amber-800/70 text-[12px] text-amber-300"
                title="The desktop app compares what is inside the files."
              >
                Preview: matched by size only
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {selectionUndoStack.length > 0 && (
              <button
                type="button"
                onClick={handleUndoSelection}
                title={`Undo last selection change (${MOD_KEY}+Z)`}
                className="flex items-center gap-1 px-2.5 py-2 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-xs text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>Undo select</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void fetchDuplicates()}
              disabled={loading}
              title="Look again"
              aria-label="Look again for duplicates"
              className="p-2 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100 disabled:opacity-40 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            {groups.length > 0 && (
              <button
                type="button"
                onClick={handleCleanUpForMe}
                disabled={forMe.files === 0 || isTrashing || loading}
                title="Picks the extra copies and shows them to you first"
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold shadow-sm disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                Clean up for me
              </button>
            )}
          </div>
        </div>
      )}

      {/* Just cleaned up */}
      {cleaned && (
        <div
          role="status"
          className="px-4 py-2.5 border-b border-emerald-800/70 bg-emerald-950/50 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-xs shrink-0"
        >
          <span className="flex items-start gap-2 min-w-0 text-neutral-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              <strong className="font-semibold">
                Done. {cleaned.files.toLocaleString()} {cleaned.files === 1 ? "copy is" : "copies are"} in Arkiv's trash.
              </strong>{" "}
              Empty the trash to get the {formatBytes(cleaned.bytes)} back. Until then you can undo it.
            </span>
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            {onOpenTrash && (
              <button
                type="button"
                onClick={onOpenTrash}
                className="px-2.5 py-1.5 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 font-medium text-neutral-200 transition-colors cursor-pointer"
              >
                Go to the trash
              </button>
            )}
            <button
              type="button"
              onClick={() => setCleaned(null)}
              aria-label="Close this message"
              className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </span>
        </div>
      )}

      {/* What is in the list */}
      {allGroups.length > 0 && (
        <div className="px-4 py-2 border-b border-neutral-800/80 bg-neutral-950 flex flex-wrap items-center gap-x-4 gap-y-2 shrink-0">
          <SystemFilesToggle
            hint={
              leftOutCopies === 0
                ? "None found"
                : `${leftOutCopies.toLocaleString()} ${leftOutCopies === 1 ? "copy" : "copies"} ${
                    leaveOutSystem ? "left out" : "shown, never picked for you"
                  }`
            }
          />
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
            {groups.length > 0 && (
              <div className="relative w-52 min-w-0 shrink">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none" />
                <input
                  data-page-filter
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && filter) {
                      e.stopPropagation();
                      setFilter("");
                    }
                  }}
                  placeholder="Find by name or folder…"
                  className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-200 placeholder:text-neutral-500 focus:outline-none focus:border-emerald-500/70 transition-colors"
                />
                {filter ? (
                  <button
                    type="button"
                    onClick={() => setFilter("")}
                    aria-label="Clear filter"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <kbd className="hidden sm:inline-flex items-center px-1 py-px rounded border border-neutral-700 bg-neutral-800 text-[11px] font-mono text-neutral-500 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                    /
                  </kbd>
                )}
              </div>
            )}

            {kindCounts.length > 1 && (
              <div className="hidden lg:flex flex-wrap items-center gap-1" role="group" aria-label="Filter by file type">
                <button
                  type="button"
                  onClick={() => setKindFilter("all")}
                  className={`px-2.5 py-1 rounded-full text-[12px] font-medium border transition-colors cursor-pointer ${
                    kindFilter === "all"
                      ? "bg-emerald-950/70 border-emerald-800/80 text-emerald-300"
                      : "bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200 hover:border-neutral-700"
                  }`}
                >
                  All ({activeGroups.length.toLocaleString()})
                </button>
                {kindCounts.map(([k, info]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKindFilter(kindFilter === k ? "all" : k)}
                    title={`${KIND_LABELS[k]}: ${formatBytes(info.wasted)} recoverable`}
                    className={`px-2.5 py-1 rounded-full text-[12px] font-medium border transition-colors cursor-pointer ${
                      kindFilter === k
                        ? "bg-emerald-950/70 border-emerald-800/80 text-emerald-300"
                        : "bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200 hover:border-neutral-700"
                    }`}
                  >
                    {KIND_LABELS[k]} ({info.count})
                  </button>
                ))}
              </div>
            )}

            {folderFilter && (
              <span className="tabular-nums inline-flex items-center gap-1 px-2 py-1 rounded-full bg-emerald-950/60 border border-emerald-800 text-[12px] text-emerald-300 max-w-[200px]">
                <span className="truncate" title={folderFilter}>
                  {folderFilter}
                </span>
                <button
                  type="button"
                  onClick={() => setFolderFilter(null)}
                  aria-label="Remove folder filter"
                  className="hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="text-[12px] text-emerald-400 hover:text-emerald-300 font-medium tabular-nums cursor-pointer"
              >
                {visibleGroups.length.toLocaleString()} of {activeGroups.length.toLocaleString()} shown · Show all
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={groups.length === 0}
            onClick={toggleOptions}
            aria-expanded={optionsOpen}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium disabled:opacity-40 transition-colors cursor-pointer ${
              optionsOpen
                ? "bg-neutral-800 border-neutral-700 text-neutral-100"
                : "border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100"
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {optionsOpen ? "Fewer options" : "More options"}
          </button>
        </div>
      )}

      {/* More options: tools and filters for people who want control */}
      {groups.length > 0 && optionsOpen && (
        <div
          role="group"
          aria-label="More options"
          className="px-4 py-2 border-b border-neutral-800/80 bg-neutral-900/40 flex flex-wrap items-center gap-1.5 shrink-0"
        >
          {/* Smart Select Dropdown */}
          <div className="relative" ref={smartMenuRef}>
            <button
              type="button"
              onClick={() => setSmartMenuOpen((o) => !o)}
              disabled={activeGroups.length === 0}
              aria-haspopup="menu"
              aria-expanded={smartMenuOpen}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-xs font-medium text-neutral-200 disabled:opacity-40 transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              <span>Smart select</span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${
                  smartMenuOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {smartMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 mt-1.5 w-72 max-h-[60vh] overflow-y-auto rounded-xl border border-neutral-700 bg-neutral-900 shadow-2xl py-1.5 z-30 text-xs"
              >
                <div className="px-3 py-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
                  <span>Auto-select copies</span>
                  {strategyPreview && (
                    <span className="normal-case text-emerald-400/90 tabular-nums">
                      {hasActiveFilters
                        ? `${strategyPreview.targetCount} shown · ${formatBytes(strategyPreview.bytes)}`
                        : `${strategyPreview.files} · ${formatBytes(strategyPreview.bytes)}`}
                    </span>
                  )}
                </div>
                {STRATEGY_ITEMS.filter(
                  (item) => item.id !== "mostTagged" || hasAnyTaggedCopy
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => handleApplyStrategy(item.id)}
                    className="w-full px-3 py-1.5 text-left hover:bg-neutral-800 transition-colors cursor-pointer"
                  >
                    <div className="font-medium text-neutral-200">{item.label}</div>
                    <div className="text-[12px] text-neutral-500">{item.hint}</div>
                  </button>
                ))}

                {topFolders.length > 0 && (
                  <>
                    <div className="my-1.5 border-t border-neutral-800" />
                    <div className="px-3 py-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
                      <span>By folder (keeps ≥ 1 copy)</span>
                      <button
                        type="button"
                        onClick={() => {
                          setSmartMenuOpen(false);
                          setFoldersPanelOpen(true);
                        }}
                        className="text-emerald-400 hover:text-emerald-300 normal-case font-medium cursor-pointer"
                      >
                        All folders →
                      </button>
                    </div>
                    {topFolders.map((item) => (
                      <button
                        key={item.folder}
                        type="button"
                        role="menuitem"
                        onClick={() => handleSelectInFolder(item.folder, false)}
                        className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-neutral-800 transition-colors cursor-pointer"
                        title={`Select duplicates in ${item.folder}`}
                      >
                        <span className="tabular-nums truncate text-[12px] text-neutral-300">
                          {item.folder}
                        </span>
                        <span className="shrink-0 text-[11px] text-neutral-500 tabular-nums">
                          {item.removableFiles} · {formatBytes(item.removableBytes)}
                        </span>
                      </button>
                    ))}
                  </>
                )}

                {selectedFileIds.size > 0 && (
                  <>
                    <div className="my-1.5 border-t border-neutral-800" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        commitSelection(() => new Set(), true);
                        setSmartMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left text-red-400 hover:bg-red-950/40 transition-colors cursor-pointer"
                    >
                      Clear selection ({selectedFileIds.size.toLocaleString()})
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setFoldersPanelOpen((v) => !v)}
            disabled={activeGroups.length === 0}
            aria-pressed={foldersPanelOpen}
            title="Show folders & drives cleanup rules (F)"
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium disabled:opacity-40 transition-colors cursor-pointer ${
              foldersPanelOpen
                ? "bg-emerald-950/60 border-emerald-700 text-emerald-300"
                : "border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100"
            }`}
          >
            <FolderTree className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Folders</span>
          </button>

          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            disabled={visibleGroups.length === 0}
            aria-pressed={inspectorOpen}
            title="Toggle side preview panel (P)"
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium disabled:opacity-40 transition-colors cursor-pointer ${
              inspectorOpen
                ? "bg-emerald-950/60 border-emerald-700 text-emerald-300"
                : "border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100"
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Preview</span>
          </button>

          <button
            type="button"
            onClick={handleToggleCollapseAll}
            disabled={visibleGroups.length === 0}
            title={allVisibleCollapsed ? "Expand all groups" : "Collapse all groups"}
            aria-label={allVisibleCollapsed ? "Expand all groups" : "Collapse all groups"}
            className="p-1.5 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100 disabled:opacity-40 transition-colors cursor-pointer"
          >
            {allVisibleCollapsed ? (
              <ChevronsUpDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronsDownUp className="w-3.5 h-3.5" />
            )}
          </button>

            {/* Triage status pills */}
            <div
              className="flex items-center gap-0.5 p-0.5 rounded-lg bg-neutral-900 border border-neutral-800 text-[12px]"
              role="group"
              aria-label="Filter by review status"
            >
              {(
                [
                  { id: "all", label: "All sets" },
                  { id: "undecided", label: `Undecided (${undecidedSetsCount})` },
                  { id: "selected", label: `Selected (${selectedSetsCount})` },
                  ...(ignoredGroupsCount > 0
                    ? [{ id: "ignored" as const, label: `Ignored (${ignoredGroupsCount})` }]
                    : []),
                ] as { id: TriageFilter; label: string }[]
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTriageFilter(item.id)}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                    triageFilter === item.id
                      ? "bg-neutral-800 text-neutral-100"
                      : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <select
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value as LocationFilter)}
              aria-label="Filter by location"
              className="py-1.5 px-2 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-300 focus:outline-none focus:border-emerald-500/70 cursor-pointer"
            >
              <option value="all">Any location</option>
              <option value="sameFolder">Same folder</option>
              <option value="crossFolder">Different folders</option>
              {multiDrive && <option value="crossDrive">Across drives</option>}
            </select>

            <select
              value={minSize}
              onChange={(e) => setMinSize(Number(e.target.value))}
              aria-label="Minimum duplicate file size"
              className="py-1.5 px-2 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-300 focus:outline-none focus:border-emerald-500/70 cursor-pointer"
            >
              {MIN_SIZE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as GroupSort)}
              aria-label="Sort duplicate sets"
              className="py-1.5 px-2.5 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-300 focus:outline-none focus:border-emerald-500/70 cursor-pointer"
            >
              <option value="wasted">Most space wasted</option>
              <option value="size">Largest files</option>
              <option value="count">Most copies</option>
              <option value="name">Name (A–Z)</option>
            </select>
        </div>
      )}

      {/* Visual Recoverable Space Breakdown Bar */}
      {optionsOpen && activeGroups.length > 0 && kindCounts.length > 1 && totalWasted > 0 && (
        <div className="px-4 py-1.5 border-b border-neutral-800/70 bg-neutral-950 flex items-center gap-3 shrink-0">
          <div
            className="flex-1 h-2 rounded-full bg-neutral-900 overflow-hidden flex gap-px"
            aria-label="Recoverable space by file type"
          >
            {kindCounts.map(([k, info]) => {
              const pct = (info.wasted / totalWasted) * 100;
              if (pct <= 0) return null;
              const isSelected = kindFilter === k;
              const dimmed = kindFilter !== "all" && !isSelected;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKindFilter(isSelected ? "all" : k)}
                  style={{ width: `${Math.max(pct, 1.5)}%` }}
                  title={`${KIND_LABELS[k]}: ${formatBytes(info.wasted)} (${Math.round(pct)}%) — click to filter`}
                  aria-label={`Filter space bar by ${KIND_LABELS[k]}`}
                  className={`h-full transition-opacity cursor-pointer ${KIND_BAR_COLOR[k]} ${
                    dimmed ? "opacity-25 hover:opacity-60" : "opacity-85 hover:opacity-100"
                  }`}
                />
              );
            })}
          </div>
          <div className="hidden lg:flex items-center gap-2.5 text-[11px] text-neutral-400 shrink-0 tabular-nums">
            {kindCounts.slice(0, 4).map(([k, info]) => (
              <button
                key={k}
                type="button"
                onClick={() => setKindFilter(kindFilter === k ? "all" : k)}
                className={`inline-flex items-center gap-1 hover:text-neutral-200 transition-colors cursor-pointer ${
                  kindFilter === k ? "text-emerald-300 font-medium" : ""
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${KIND_BAR_COLOR[k]}`} />
                <span>{KIND_LABELS[k]}</span>
                <span className="text-neutral-500">{formatBytes(info.wasted)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Slim non-blocking progress strip when re-checking with existing results */}
      {loading && groups.length > 0 && progress && (
        <div className="px-4 py-2 border-b border-emerald-900/50 bg-emerald-950/25 flex items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
            <span className="text-emerald-200 truncate">{phaseLabel(progress.phase)}</span>
            {progressPct !== null && (
              <div className="hidden sm:flex items-center gap-2 w-40 shrink-0">
                <div className="h-1.5 flex-1 rounded-full bg-neutral-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 rounded-full transition-[width] duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <span className="text-[12px] text-emerald-300 tabular-nums w-9 text-right">
                  {progressPct}%
                </span>
              </div>
            )}
            {progressRateAndEta && (
              <span className="hidden md:inline text-[12px] text-neutral-400 tabular-nums shrink-0">
                {progressRateAndEta.rate}
                {progressRateAndEta.eta ? ` · ETA ${progressRateAndEta.eta}` : ""}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleStopScan}
            className="flex items-center gap-1 px-2 py-1 rounded-md border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-[12px] text-neutral-200 transition-colors cursor-pointer shrink-0"
          >
            <Square className="w-3 h-3" />
            Stop
          </button>
        </div>
      )}

      {/* Compact error banner when results are already shown */}
      {errorMsg && groups.length > 0 && (
        <div className="mx-3 mt-3 shrink-0">
          <ErrorState
            compact
            title="Duplicate check failed"
            message={errorMsg}
            onRetry={() => void fetchDuplicates()}
          />
        </div>
      )}

      {/* Main Split: Optional Folders Panel + Groups List + Optional Preview Inspector */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {foldersPanelOpen && activeGroups.length > 0 && (
          <DuplicatesFoldersPanel
            folders={folderCleanupStats}
            volumes={volumeSummaries}
            driveById={driveById}
            includeSubfolders={includeSubfolders}
            activeFolderFilter={folderFilter}
            onToggleSubfolders={setIncludeSubfolders}
            onFilterFolder={setFolderFilter}
            onPreferFolder={(dir) => handlePreferFolder(dir, includeSubfolders)}
            onSelectInFolder={(dir) => handleSelectInFolder(dir, includeSubfolders)}
            onPreferVolume={handlePreferVolume}
            onSelectInVolume={handleSelectInVolume}
            onClose={() => setFoldersPanelOpen(false)}
          />
        )}

        <div className="flex-1 flex min-w-0 min-h-0 px-3 pt-3 overflow-hidden">
          {loading && groups.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-6">
              <div className="w-full max-w-lg rounded-2xl border border-neutral-800 bg-neutral-900/70 p-6 flex flex-col items-center text-center gap-4 shadow-lg">
                <div className="w-11 h-11 rounded-xl bg-emerald-950/70 border border-emerald-800/70 flex items-center justify-center text-emerald-400">
                  <Loader2 className="w-5 h-5 animate-spin" />
                </div>

                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-neutral-100">
                    {progress ? phaseLabel(progress.phase) : "Looking for duplicates…"}
                  </h3>
                  <p className="text-xs text-neutral-400">
                    The first time can take a while. Next time is much quicker.
                  </p>
                </div>

                <div className="w-full space-y-1.5">
                  <div className="h-2 w-full rounded-full bg-neutral-800 overflow-hidden">
                    {progressPct !== null ? (
                      <div
                        className="h-full bg-emerald-500 rounded-full transition-[width] duration-150"
                        style={{ width: `${progressPct}%` }}
                      />
                    ) : (
                      <div className="progress-indeterminate h-full w-1/3 bg-emerald-500/80 rounded-full" />
                    )}
                  </div>
                  {progress && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-neutral-400 tabular-nums">
                      <span>
                        {progress.total > 0
                          ? `${progress.done.toLocaleString()} / ${progress.total.toLocaleString()} files`
                          : "Preparing…"}
                      </span>
                      <span className="flex items-center gap-2">
                        {progressRateAndEta && (
                          <span className="text-emerald-400/90">
                            {progressRateAndEta.rate}
                            {progressRateAndEta.eta ? ` · ${progressRateAndEta.eta} left` : ""}
                          </span>
                        )}
                        {progress.bytesTotal > 0 ? (
                          <span>
                            {formatBytes(progress.bytesDone)} / {formatBytes(progress.bytesTotal)}
                          </span>
                        ) : progress.cachedCount > 0 ? (
                          <span>{progress.cachedCount.toLocaleString()} cached</span>
                        ) : null}
                      </span>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleStopScan}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-neutral-700 bg-neutral-800 hover:bg-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
                >
                  <Square className="w-3 h-3" />
                  Stop
                </button>
              </div>
            </div>
          ) : errorMsg && groups.length === 0 ? (
            <ErrorState
              title="Couldn't check for duplicates"
              message={errorMsg}
              onRetry={() => void fetchDuplicates()}
            />
          ) : cancelled && groups.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-6">
              <div className="flex flex-col items-center text-center gap-3 max-w-sm">
                <div className="w-11 h-11 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center justify-center text-neutral-400">
                  <Copy className="w-5 h-5" />
                </div>
                <h3 className="text-sm font-semibold text-neutral-200">Stopped looking</h3>
                <p className="text-xs text-neutral-500">
                  What was found so far is remembered, so looking again is quicker.
                </p>
                <button
                  type="button"
                  onClick={() => void fetchDuplicates()}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Look again
                </button>
              </div>
            </div>
          ) : groups.length === 0 ? (
            <Empty
              title="No extra copies"
              description={
                leftOutCopies > 0
                  ? "Only system and app files have copies, and those are best left alone."
                  : "Every file is there just once."
              }
              action={
                leftOutCopies > 0
                  ? { label: "Show system and app files", onClick: () => setLeaveOutSystem(false) }
                  : undefined
              }
              icon={CheckCircle2}
            />
          ) : visibleGroups.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-neutral-500 p-6 text-center">
              <span>
                {activeGroups.length === 0 && ignoredGroupsCount > 0 && triageFilter !== "ignored"
                  ? `All ${ignoredGroupsCount} duplicate ${ignoredGroupsCount === 1 ? "set is" : "sets are"} marked as Keep all (ignored).`
                  : `No duplicate sets match ${filter.trim() ? `“${filter.trim()}”` : "the selected filters"}.`}
              </span>
              {activeGroups.length === 0 && ignoredGroupsCount > 0 && triageFilter !== "ignored" ? (
                <button
                  type="button"
                  onClick={() => setTriageFilter("ignored")}
                  className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                >
                  Show ignored sets ({ignoredGroupsCount})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <div ref={parentRef} className="flex-1 min-h-0 overflow-auto pr-1 pb-4 text-xs select-none">
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                }}
              >
                {virtualItems.map((virtualRow) => {
                  const group = visibleGroups[virtualRow.index];
                  if (!group) return null;
                  const thumbCand = thumbCandidateOf(group);
                  const cached = thumbCand ? getCachedThumb(thumbCand.id) : null;
                  const thumbLoading = thumbCand !== undefined && cached === undefined;
                  return (
                    <div
                      key={virtualRow.key}
                      data-index={virtualRow.index}
                      ref={rowVirtualizer.measureElement}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        transform: `translateY(${virtualRow.start}px)`,
                        paddingBottom: "12px",
                      }}
                    >
                      <GroupCard
                        group={group}
                        selected={selectedFileIds}
                        collapsed={collapsedHashes.has(group.hash)}
                        expandedAllCopies={expandedCopyHashes.has(group.hash)}
                        focused={inspectorOpen && focusedGroup?.hash === group.hash}
                        ignored={ignoredHashes.has(group.hash)}
                        thumbUrl={cached}
                        thumbLoading={thumbLoading}
                        driveById={driveById}
                        tagById={tagById}
                        multiDrive={multiDrive}
                        onToggleFile={handleToggleFile}
                        onKeepOnly={handleKeepOnly}
                        onKeepOldestInGroup={handleKeepOldestInGroup}
                        onClearGroup={handleClearGroup}
                        onToggleCollapse={handleToggleCollapse}
                        onExpandCopies={handleExpandCopies}
                        onToggleIgnore={handleToggleIgnore}
                        onFocusGroup={handleFocusGroup}
                        onInspect={setDetailFile}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {inspectorOpen && focusedGroup && (
          <DuplicatesInspector
            group={focusedGroup}
            groupIndex={focusedIndex}
            totalGroups={visibleGroups.length}
            selected={selectedFileIds}
            ignored={ignoredHashes.has(focusedGroup.hash)}
            thumbUrl={inspectorThumbCached}
            thumbLoading={inspectorThumbLoading}
            driveById={driveById}
            tagById={tagById}
            multiDrive={multiDrive}
            onPrev={() => stepFocus(-1)}
            onNext={() => stepFocus(1)}
            onClose={() => setInspectorOpen(false)}
            onToggleFile={handleToggleFile}
            onKeepOnly={handleKeepOnly}
            onKeepStrategy={handleKeepStrategyInGroup}
            onClearGroup={handleClearGroup}
            onToggleIgnore={handleToggleIgnore}
            onInspectFile={setDetailFile}
          />
        )}
      </div>

      {/* Sticky Bottom Action Bar */}
      {selectedFileIds.size > 0 && (
        <div
          role="region"
          aria-label="Selected duplicates"
          className="px-4 py-2.5 border-t border-red-900/50 bar-in bg-neutral-900 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0 shadow-[0_-8px_24px_-12px_rgba(0,0,0,0.45)]"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
            <span className="font-semibold text-neutral-100 tabular-nums">
              {selectedFileIds.size.toLocaleString()}{" "}
              {selectedFileIds.size === 1 ? "copy" : "copies"} across{" "}
              {selectedGroupCount.toLocaleString()}{" "}
              {selectedGroupCount === 1 ? "set" : "sets"}
            </span>
            <span className="text-emerald-400 font-semibold tabular-nums">
              Frees {formatBytes(selectedBytes)}
            </span>
            <div
              className="hidden md:flex items-center gap-2 w-28"
              title={`${Math.round(selectionPct)}% of recoverable space`}
            >
              <div className="h-1.5 flex-1 rounded-full bg-neutral-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-[width] duration-150"
                  style={{ width: `${selectionPct}%` }}
                />
              </div>
              <span className="text-[11px] text-neutral-500 tabular-nums">
                {Math.round(selectionPct)}%
              </span>
            </div>
            <span className="hidden sm:inline text-[12px] text-neutral-500">
              At least 1 copy kept per set
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => commitSelection(() => new Set(), true)}
              disabled={isTrashing}
              className="px-3 py-1.5 rounded-lg text-neutral-300 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
            >
              Clear
            </button>

            <div className="relative" ref={moreActionsRef}>
              <button
                type="button"
                onClick={() => setMoreActionsOpen((o) => !o)}
                disabled={isTrashing}
                aria-label="More cleanup actions"
                title="Move to folder or permanently shred"
                className="p-1.5 rounded-lg border border-neutral-700 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-neutral-100 transition-colors cursor-pointer disabled:opacity-50"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {moreActionsOpen && (
                <div
                  role="menu"
                  className="absolute bottom-full right-0 mb-1.5 w-56 rounded-xl border border-neutral-700 bg-neutral-900 shadow-2xl py-1.5 z-30 text-xs"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreActionsOpen(false);
                      setMoveModalOpen(true);
                    }}
                    className="w-full px-3 py-2 flex items-center gap-2 text-left text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer"
                  >
                    <FolderInput className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <div>
                      <div className="font-medium">Move to folder…</div>
                      <div className="text-[11px] text-neutral-500">Quarantine copies for later</div>
                    </div>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreActionsOpen(false);
                      setShredOpen(true);
                    }}
                    className="w-full px-3 py-2 flex items-center gap-2 text-left text-red-300 hover:bg-red-950/40 transition-colors cursor-pointer"
                  >
                    <Flame className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    <div>
                      <div className="font-medium">Safe delete permanently…</div>
                      <div className="text-[11px] text-neutral-500">Overwrite &amp; destroy (no undo)</div>
                    </div>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setReviewTrashOpen(true)}
              disabled={isTrashing}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-medium shadow-sm transition-colors cursor-pointer disabled:opacity-60"
            >
              {isTrashing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              Move to safe trash
            </button>
          </div>
        </div>
      )}

      <DuplicatesReviewModal
        open={reviewTrashOpen}
        groups={groups}
        selectedIds={selectedFileIds}
        selectedBytes={selectedBytes}
        selectedGroupCount={selectedGroupCount}
        tagById={tagById}
        systemIds={systemIds}
        isTrashing={isTrashing}
        onDeselectOffline={handleDeselectOffline}
        onDeselectSystem={() =>
          commitSelection((prev) => new Set([...prev].filter((id) => !systemIds.has(id))), true)
        }
        onConfirm={(preserveTags) => void handleTrashSelected(preserveTags)}
        onCancel={() => setReviewTrashOpen(false)}
      />

      <MoveModal
        open={moveModalOpen}
        onClose={() => setMoveModalOpen(false)}
        selectedFiles={selectedFilesList}
        currentPath="Duplicates_Review"
        onConfirmMove={handleMoveSelected}
      />

      <ShredDialog
        open={shredOpen}
        title={`Safely delete ${selectedFileIds.size.toLocaleString()} duplicate ${
          selectedFileIds.size === 1 ? "copy" : "copies"
        }?`}
        items={selectedFilesList.map((f) => ({ name: f.name, size: f.size }))}
        summary={{ files: selectedFileIds.size, bytes: selectedBytes }}
        run={(method, onProgress) => shredFiles(Array.from(selectedFileIds), method, onProgress)}
        onClose={() => setShredOpen(false)}
        onDone={(report) => {
          setShredOpen(false);
          const ids = new Set(selectedFileIds);
          setSelectedFileIds(new Set());
          setSelectionUndoStack([]);
          if (report.failed.length === 0) {
            toast.success(describeShred(report));
            setGroups((prev) => pruneTrashedFromGroups(prev, ids));
            suppressNextReloadRef.current = true;
            notifyCatalogChanged();
          } else {
            toast.error(`${describeShred(report)}, ${report.failed.length} failed`);
            notifyCatalogChanged();
            void fetchDuplicates();
          }
        }}
      />

      <FileDetailModal
        file={detailFile}
        tags={tags}
        onClose={() => setDetailFile(null)}
      />
    </div>
  );
};
