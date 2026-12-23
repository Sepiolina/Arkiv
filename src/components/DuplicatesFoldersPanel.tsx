import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  Filter,
  FolderTree,
  HardDrive,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { FolderCleanupSummary, VolumeDuplicateSummary } from "../duplicatesUtils";
import { formatBytes } from "../format";
import type { DriveInfo } from "../types";

interface DuplicatesFoldersPanelProps {
  folders: FolderCleanupSummary[];
  volumes: VolumeDuplicateSummary[];
  driveById: Map<number, DriveInfo>;
  includeSubfolders: boolean;
  activeFolderFilter: string | null;
  onToggleSubfolders: (next: boolean) => void;
  onFilterFolder: (folder: string | null) => void;
  onPreferFolder: (folder: string) => void;
  onSelectInFolder: (folder: string) => void;
  onPreferVolume: (volumeId: number) => void;
  onSelectInVolume: (volumeId: number) => void;
  onClose: () => void;
}

export const DuplicatesFoldersPanel: React.FC<DuplicatesFoldersPanelProps> = ({
  folders,
  volumes,
  driveById,
  includeSubfolders,
  activeFolderFilter,
  onToggleSubfolders,
  onFilterFolder,
  onPreferFolder,
  onSelectInFolder,
  onPreferVolume,
  onSelectInVolume,
  onClose,
}) => {
  const [query, setQuery] = useState("");

  const filteredFolders = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? folders.filter((f) => f.folder.toLowerCase().includes(q)) : folders;
    return list.slice(0, 40);
  }, [folders, query]);

  const maxFolderBytes = filteredFolders[0]?.removableBytes || 1;

  return (
    <aside
      aria-label="Folders and drives cleanup"
      className="w-72 xl:w-80 shrink-0 border-r border-neutral-800 bg-neutral-900/75 flex flex-col min-h-0 select-none"
    >
      <div className="px-3 py-2.5 border-b border-neutral-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FolderTree className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="text-xs font-semibold text-neutral-100 truncate">
            Folders &amp; drives
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Close folders panel (F)"
          aria-label="Close folders panel"
          className="p-1 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Multi-drive section */}
      {volumes.length > 1 && (
        <div className="p-3 border-b border-neutral-800/80 space-y-2 shrink-0">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500 flex items-center gap-1.5">
            <HardDrive className="w-3 h-3" />
            <span>By drive ({volumes.length})</span>
          </div>
          <div className="space-y-1.5">
            {volumes.map((v) => {
              const drive = driveById.get(v.volumeId);
              const label = drive?.label || `Drive #${v.volumeId}`;
              return (
                <div
                  key={v.volumeId}
                  className="p-2 rounded-lg border border-neutral-800 bg-neutral-950/60 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-neutral-200 truncate" title={drive?.mountPath || label}>
                      {label}
                    </span>
                    <span className="text-[10px] font-mono text-emerald-300 tabular-nums shrink-0">
                      {formatBytes(v.removableBytes)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {v.preferKeepRemovableFiles > 0 && (
                      <button
                        type="button"
                        onClick={() => onPreferVolume(v.volumeId)}
                        title={`Keep copies on ${label} and mark ${v.preferKeepRemovableFiles} copies on other drives for removal`}
                        className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded border border-emerald-800/70 bg-emerald-950/40 hover:bg-emerald-950/70 text-[10px] font-medium text-emerald-300 transition-colors cursor-pointer"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        Keep here
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onSelectInVolume(v.volumeId)}
                      title={`Select ${v.removableFiles} copies on ${label} for removal (keeps at least 1 copy per set)`}
                      className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded border border-red-900/70 bg-red-950/35 hover:bg-red-950/70 text-[10px] font-medium text-red-300 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Remove ({v.removableFiles})
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Folder search & subfolder toggle */}
      <div className="p-2.5 border-b border-neutral-800/80 space-y-2 shrink-0">
        <div className="relative">
          <Search className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a folder…"
            aria-label="Find a duplicate folder"
            className="w-full pl-7 pr-6 py-1 rounded-md bg-neutral-950 border border-neutral-800 text-[11px] text-neutral-200 placeholder:text-neutral-500 focus:outline-none focus:border-emerald-500/70"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear folder search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <label className="flex items-center justify-between gap-2 text-[11px] text-neutral-400 cursor-pointer">
          <span>Include subfolders</span>
          <input
            type="checkbox"
            checked={includeSubfolders}
            onChange={(e) => onToggleSubfolders(e.target.checked)}
            className="w-3.5 h-3.5 rounded border-neutral-600 bg-neutral-950 text-emerald-500 focus:ring-0 focus:ring-offset-0 cursor-pointer"
          />
        </label>

        {activeFolderFilter && (
          <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-emerald-950/50 border border-emerald-800/70 text-[11px] text-emerald-300">
            <span className="truncate font-mono" title={activeFolderFilter}>
              Filter: {activeFolderFilter}
            </span>
            <button
              type="button"
              onClick={() => onFilterFolder(null)}
              aria-label="Clear folder filter"
              className="shrink-0 hover:text-white cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {/* Folder hotspots list */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {filteredFolders.length === 0 ? (
          <div className="py-8 text-center text-[11px] text-neutral-500">
            No matching folders
          </div>
        ) : (
          filteredFolders.map((item) => {
            const isFiltered = activeFolderFilter === item.folder;
            const barPct = Math.max(4, Math.round((item.removableBytes / maxFolderBytes) * 100));
            return (
              <div
                key={item.folder}
                className={`p-2 rounded-lg border transition-colors space-y-1.5 ${
                  isFiltered
                    ? "bg-emerald-950/25 border-emerald-800/80"
                    : "bg-neutral-950/60 border-neutral-800/90 hover:border-neutral-700"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span
                    className="font-mono text-[11px] text-neutral-200 break-all leading-snug"
                    title={item.folder}
                  >
                    {item.folder}
                  </span>
                  <span className="shrink-0 text-[10px] font-mono text-emerald-300 tabular-nums">
                    {formatBytes(item.removableBytes)}
                  </span>
                </div>

                {/* Proportional waste bar */}
                <div className="h-1 w-full rounded-full bg-neutral-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500/70 rounded-full"
                    style={{ width: `${barPct}%` }}
                  />
                </div>

                <div className="text-[10px] text-neutral-500 tabular-nums">
                  {item.removableFiles.toLocaleString()} removable across{" "}
                  {item.groupCount.toLocaleString()} {item.groupCount === 1 ? "set" : "sets"}
                </div>

                <div className="flex items-center gap-1 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onFilterFolder(isFiltered ? null : item.folder)}
                    title={isFiltered ? "Show all folders" : `Show only sets touching ${item.folder}`}
                    className={`px-2 py-1 rounded border text-[10px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                      isFiltered
                        ? "bg-emerald-900/60 border-emerald-700 text-emerald-200"
                        : "bg-neutral-900 border-neutral-700/80 text-neutral-300 hover:bg-neutral-800"
                    }`}
                  >
                    <Filter className="w-2.5 h-2.5" />
                    {isFiltered ? "Shown" : "Focus"}
                  </button>
                  {item.preferKeepRemovableFiles > 0 && (
                    <button
                      type="button"
                      onClick={() => onPreferFolder(item.folder)}
                      title={`Keep copies in ${item.folder} and select ${item.preferKeepRemovableFiles} copies outside (${formatBytes(item.preferKeepRemovableBytes)})`}
                      className="flex-1 px-2 py-1 rounded border border-emerald-800/70 bg-emerald-950/35 hover:bg-emerald-950/70 text-[10px] font-medium text-emerald-300 transition-colors cursor-pointer truncate"
                    >
                      Keep here
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectInFolder(item.folder)}
                    title={`Select ${item.removableFiles} copies in ${item.folder} for removal (keeps at least 1 copy per set)`}
                    className="flex-1 px-2 py-1 rounded border border-red-900/70 bg-red-950/35 hover:bg-red-950/70 text-[10px] font-medium text-red-300 transition-colors cursor-pointer truncate"
                  >
                    Remove here
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
