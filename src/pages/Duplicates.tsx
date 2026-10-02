import React, { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Copy, ExternalLink, Folder, Trash2 } from "lucide-react";
import { errorMessage, getDuplicates, openFile, revealFile, trashFiles } from "../api";
import { Confirm } from "../components/Confirm";
import { Empty } from "../components/Empty";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { DupGroup } from "../types";

export const Duplicates: React.FC = () => {
  const [groups, setGroups] = useState<DupGroup[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Set of file IDs selected for deletion / trash
  const [selectedFileIds, setSelectedFileIds] = useState<Set<number>>(new Set());
  const [confirmTrashOpen, setConfirmTrashOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const parentRef = useRef<HTMLDivElement>(null);

  const fetchDuplicates = async (reset = true) => {
    if (reset) {
      setLoading(true);
    } else {
      setIsLoadingMore(true);
    }

    try {
      const res = await getDuplicates(reset ? null : cursor);
      if (reset) {
        setGroups(res.groups);
      } else {
        setGroups((prev) => [...prev, ...res.groups]);
      }
      setCursor(res.cursor);
    } catch (err) {
      console.error("Failed to load duplicates:", err);
      setNotice({ text: `Failed to find duplicates: ${errorMessage(err)}`, error: true });
    } finally {
      setLoading(false);
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    fetchDuplicates(true);
  }, []);

  const totalWasted = groups.reduce((acc, g) => acc + g.wasted, 0);

  const rowVirtualizer = useVirtualizer({
    count: cursor !== null ? groups.length + 1 : groups.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 140,
    overscan: 5,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1];
    if (!last) return;
    if (last.index >= groups.length - 1 && cursor !== null && !isLoadingMore) {
      fetchDuplicates(false);
    }
  }, [virtualItems, groups.length, cursor, isLoadingMore]);

  const handleToggleFile = (group: DupGroup, fileId: number) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) {
        next.delete(fileId);
      } else {
        // Enforce rule: never allow checking ALL files in a group.
        // There must always remain at least one unchecked copy.
        const checkedInGroup = group.files.filter((f) => next.has(f.id)).length;
        if (checkedInGroup < group.files.length - 1) {
          next.add(fileId);
        }
      }
      return next;
    });
  };

  const handleTrashSelected = async () => {
    const ids = Array.from(selectedFileIds);
    try {
      const report = await trashFiles(ids);
      const problems = report.failed || report.skipped
        ? ` (${report.skipped} skipped, ${report.failed} failed${report.messages?.[0] ? ` — ${report.messages[0]}` : ""})`
        : "";
      setNotice({
        text: `Moved ${report.ok} duplicate(s) to safe trash${problems}. Undo from Settings › History.`,
        error: report.failed > 0,
      });
    } catch (err) {
      setNotice({ text: `Trash failed: ${errorMessage(err)}`, error: true });
    } finally {
      setConfirmTrashOpen(false);
      setSelectedFileIds(new Set());
      fetchDuplicates(true);
    }
  };

  return (
    <div id="page-duplicates" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200">
      {/* Header bar */}
      <div className="h-12 px-4 border-b border-neutral-800 bg-neutral-900/50 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Copy className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-neutral-100">Exact File Duplicates</h2>
          </div>
          <span className="text-xs text-neutral-400 font-mono">
            {groups.length} duplicate sets · {formatBytes(totalWasted)} recoverable
          </span>
        </div>

        {selectedFileIds.size > 0 && (
          <button
            type="button"
            onClick={() => setConfirmTrashOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-red-950/80 hover:bg-red-900 border border-red-800 text-red-300 text-xs font-medium transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Trash {selectedFileIds.size} Selected</span>
          </button>
        )}
      </div>

      {notice && (
        <div
          className={`mx-3 mt-3 px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-3 ${
            notice.error
              ? "bg-red-950/60 border-red-800 text-red-200"
              : "bg-emerald-950/60 border-emerald-800 text-emerald-200"
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}
      {loading && groups.length === 0 && (
        <div className="mx-3 mt-3 text-xs text-neutral-400">
          Comparing file contents (BLAKE3)… large catalogs can take a while the first time.
        </div>
      )}

      {/* Main Container */}
      <div className="flex-1 flex min-h-0 p-3 overflow-hidden">
        {loading ? (
          <div className="flex-1 flex items-center justify-center text-xs text-neutral-500">
            Scanning for duplicate file hashes...
          </div>
        ) : groups.length === 0 ? (
          <Empty
            title="No duplicate files found"
            description="Your catalog has no identical files with matching cryptographic hashes."
            icon={Copy}
          />
        ) : (
          <div
            ref={parentRef}
            className="flex-1 overflow-auto rounded-lg border border-neutral-800/80 p-3 space-y-3 font-mono text-xs select-none"
          >
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {virtualItems.map((virtualRow) => {
                const isLoader = virtualRow.index >= groups.length;
                if (isLoader) {
                  return (
                    <div
                      key="dup-loader"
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
                      Loading more duplicate groups...
                    </div>
                  );
                }

                const group = groups[virtualRow.index];
                const checkedCountInGroup = group.files.filter((f) =>
                  selectedFileIds.has(f.id)
                ).length;

                return (
                  <div
                    key={group.hash}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className="p-3 bg-neutral-900/60 border border-neutral-800 rounded-lg mb-3"
                  >
                    {/* Group Header */}
                    <div className="flex items-center justify-between pb-2 mb-2 border-b border-neutral-800/80 text-[11px] text-neutral-400">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-neutral-200">
                          {group.files[0]?.name || "Duplicate File"}
                        </span>
                        <span className="text-neutral-500">({group.count} copies)</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span>Size each: {formatBytes(group.size)}</span>
                        <span className="text-emerald-400 font-semibold">
                          Wasting: {formatBytes(group.wasted)}
                        </span>
                      </div>
                    </div>

                    {/* Group File List */}
                    <div className="divide-y divide-neutral-900">
                      {group.files.map((file) => {
                        const isChecked = selectedFileIds.has(file.id);
                        // The last unchecked file in a group must have a disabled checkbox
                        // (i.e. if this is unchecked AND all other files are checked, or count - 1 are checked)
                        const isLastUnchecked =
                          !isChecked && checkedCountInGroup >= group.files.length - 1;
                        const Icon = getKindIcon(file.kind);

                        return (
                          <div
                            key={file.id}
                            className={`flex items-center justify-between py-1.5 px-2 rounded transition-colors ${
                              isChecked ? "bg-red-950/20 text-red-200" : "hover:bg-neutral-800/50"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                disabled={isLastUnchecked}
                                onChange={() => handleToggleFile(group, file.id)}
                                title={
                                  isLastUnchecked
                                    ? "At least one original copy must be preserved"
                                    : "Select duplicate for removal"
                                }
                                className="w-3.5 h-3.5 rounded border-neutral-700 bg-neutral-800 text-red-500 focus:ring-0 focus:ring-offset-0 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                              />

                              <Icon className="w-4 h-4 text-neutral-500 shrink-0" />

                              <div className="truncate min-w-0">
                                <span className="font-medium text-neutral-300 font-sans text-xs">
                                  {file.name}
                                </span>
                                <span className="text-[11px] text-neutral-500 ml-2 truncate">
                                  {file.relPath}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-3 text-[11px] text-neutral-400 shrink-0">
                              <span>{formatDate(file.mtimeNs)}</span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  title="Open file"
                                  onClick={() => openFile(file.id)}
                                  className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title="Reveal in folder"
                                  onClick={() => revealFile(file.id)}
                                  className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800"
                                >
                                  <Folder className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <Confirm
        open={confirmTrashOpen}
        title="Trash Duplicate Files"
        description={`Are you sure you want to move ${selectedFileIds.size} duplicate copies to trash? Keep in mind that at least one original copy of each file is kept safe.`}
        confirmLabel="Trash Duplicates"
        isDestructive
        onConfirm={handleTrashSelected}
        onCancel={() => setConfirmTrashOpen(false)}
      />
    </div>
  );
};
