import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FolderInput,
  FolderTree,
  History as HistoryIcon,
  Loader2,
  PenLine,
  RefreshCw,
  Search,
  Shapes,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { errorMessage, listBatches, undoBatch } from "../api";
import { notifyCatalogChanged, useCatalogChanged, useToast } from "../toast";
import type { BatchInfo } from "../types";
import { timeAgo } from "./Drives";

const ACTIONS: Record<
  string,
  { verb: string; icon: React.ComponentType<{ className?: string }>; badge: string }
> = {
  organize: {
    verb: "Sorted into folders",
    icon: FolderTree,
    badge: "bg-emerald-950/70 border-emerald-800/70 text-emerald-300",
  },
  tidy: {
    verb: "Organized a drive",
    icon: Shapes,
    badge: "bg-emerald-950/70 border-emerald-800/70 text-emerald-300",
  },
  move: {
    verb: "Moved",
    icon: FolderInput,
    badge: "bg-blue-950/70 border-blue-800/70 text-blue-300",
  },
  rename: {
    verb: "Renamed",
    icon: PenLine,
    badge: "bg-amber-950/70 border-amber-800/70 text-amber-300",
  },
  trash: {
    verb: "Moved to trash",
    icon: Trash2,
    badge: "bg-red-950/70 border-red-800/70 text-red-300",
  },
};

type ActionFilter = "all" | "trash" | "move" | "organize" | "rename";

const FILTER_LABELS: { id: ActionFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "trash", label: "Trash" },
  { id: "move", label: "Moved" },
  { id: "organize", label: "Organized" },
  { id: "rename", label: "Renamed" },
];

const filterCategoryOf = (action: string): ActionFilter => {
  if (action === "trash") return "trash";
  if (action === "move") return "move";
  if (action === "organize" || action === "tidy") return "organize";
  if (action === "rename") return "rename";
  return "all";
};

/** Batch times are milliseconds; older preview data used seconds. */
const toMs = (ts: number) => (ts > 0 && ts < 1e12 ? ts * 1000 : ts);

/** "Moved 12 files" */
export const describeBatch = (b: BatchInfo) => {
  const a = ACTIONS[b.action] || { verb: b.action.charAt(0).toUpperCase() + b.action.slice(1) };
  return `${a.verb}: ${b.count.toLocaleString()} ${b.count === 1 ? "file" : "files"}`;
};

const MAX_PREVIEW_ITEMS = 12;

/** Everything Arkiv did to files, newest first, each undoable. */
export const History: React.FC = () => {
  const toast = useToast();
  const [batches, setBatches] = useState<BatchInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState<ActionFilter>("all");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      const list = await listBatches(500);
      setBatches(list.map((b) => ({ ...b, ts: toMs(b.ts) })).sort((a, b) => b.ts - a.ts));
    } catch (e) {
      toast.error(`Couldn't read the history: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  useCatalogChanged(() => {
    void load(true);
  });

  const undo = async (b: BatchInfo) => {
    setUndoing(b.batch);
    try {
      const r = await undoBatch(b.batch);
      if (r.failed > 0) {
        toast.error(`Put back ${r.ok} of ${b.count}. ${r.messages[0] || ""}`);
      } else {
        toast.success(`Undone: ${r.ok.toLocaleString()} ${r.ok === 1 ? "file" : "files"} put back`);
      }
      notifyCatalogChanged();
      await load(true);
    } catch (e) {
      toast.error(`Couldn't undo: ${errorMessage(e)}`);
    } finally {
      setUndoing(null);
    }
  };

  const toggleExpand = (batchId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  };

  const { undoableCount, availableFilters } = useMemo(() => {
    const categories = new Set<ActionFilter>();
    let undoable = 0;
    for (const b of batches) {
      if (!b.undone) undoable++;
      const cat = filterCategoryOf(b.action);
      if (cat !== "all") categories.add(cat);
    }
    return { undoableCount: undoable, availableFilters: categories };
  }, [batches]);

  const visibleBatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return batches.filter((b) => {
      if (actionFilter !== "all" && filterCategoryOf(b.action) !== actionFilter) return false;
      if (!q) return true;
      if (describeBatch(b).toLowerCase().includes(q)) return true;
      if (b.items?.some((it) => it.originalPath.toLowerCase().includes(q) || it.newPath.toLowerCase().includes(q))) {
        return true;
      }
      return false;
    });
  }, [batches, actionFilter, search]);

  return (
    <div id="page-history" className="flex-1 overflow-y-auto bg-neutral-950 text-neutral-200">
      <div className="max-w-3xl mx-auto p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-neutral-100">History</h1>
            <p className="text-xs text-neutral-500">
              Every move, sort, rename and trash. Undo puts the files back where they were. Trashed files are kept until you
              undo or empty them, never deleted.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {batches.length > 0 && (
              <span className="text-[11px] text-neutral-400 tabular-nums">
                {batches.length.toLocaleString()} total · {undoableCount.toLocaleString()} undoable
              </span>
            )}
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={refreshing}
              title="Refresh history"
              aria-label="Refresh history"
              className="p-1.5 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-neutral-100 disabled:opacity-40 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Filter bar */}
        {batches.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none" />
              <input
                data-page-filter
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && search) {
                    e.stopPropagation();
                    setSearch("");
                  }
                }}
                placeholder="Filter actions or file paths…"
                className="w-56 pl-8 pr-7 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-200 placeholder:text-neutral-500 focus:outline-none focus:border-emerald-500/70 transition-colors"
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Clear filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : (
                <kbd className="hidden sm:inline-flex items-center px-1 py-px rounded border border-neutral-700 bg-neutral-800 text-[10px] font-mono text-neutral-500 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                  /
                </kbd>
              )}
            </div>

            {availableFilters.size > 1 && (
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by action">
                {FILTER_LABELS.filter((f) => f.id === "all" || availableFilters.has(f.id)).map((f) => {
                  const active = actionFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setActionFilter(f.id)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                        active
                          ? "bg-emerald-950/70 border-emerald-800/80 text-emerald-300"
                          : "bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200 hover:border-neutral-700"
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-xs text-neutral-500 py-4">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" /> Reading history…
          </div>
        ) : batches.length === 0 ? (
          <div className="p-8 rounded-lg border border-dashed border-neutral-800 text-center">
            <HistoryIcon className="w-6 h-6 text-neutral-600 mx-auto mb-2" />
            <p className="text-sm text-neutral-200">Nothing yet</p>
            <p className="text-xs text-neutral-500 mt-1">When you move, sort, rename or trash files, it shows up here.</p>
          </div>
        ) : visibleBatches.length === 0 ? (
          <div className="p-8 rounded-lg border border-dashed border-neutral-800 text-center text-xs text-neutral-500 space-y-2">
            <div>No history entries match your filter.</div>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setActionFilter("all");
              }}
              className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
            >
              Reset filters
            </button>
          </div>
        ) : (
          <ol className="rounded-xl border border-neutral-800 divide-y divide-neutral-800/70 bg-neutral-900/50 overflow-hidden">
            {visibleBatches.map((b) => {
              const meta = ACTIONS[b.action];
              const Icon = meta?.icon || HistoryIcon;
              const badgeCls = b.undone
                ? "bg-neutral-800/60 border-neutral-700/60 text-neutral-500"
                : meta?.badge || "bg-neutral-800 border-neutral-700 text-neutral-300";
              const items = b.items || [];
              const isOpen = expanded.has(b.batch);

              return (
                <li key={b.batch} className="px-3.5 py-2.5 transition-colors hover:bg-neutral-900/80">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${badgeCls}`}>
                        <Icon className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0">
                        <div className={`text-xs font-medium truncate ${b.undone ? "text-neutral-500 line-through" : "text-neutral-200"}`}>
                          {describeBatch(b)}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-500">
                          <span title={new Date(b.ts).toLocaleString()}>{timeAgo(b.ts)}</span>
                          {items.length > 0 && (
                            <button
                              type="button"
                              onClick={() => toggleExpand(b.batch)}
                              className="inline-flex items-center gap-0.5 text-emerald-400 hover:text-emerald-300 cursor-pointer"
                            >
                              {isOpen ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                              <span>
                                {isOpen ? "Hide" : "Show"} files ({items.length})
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                    {b.undone ? (
                      <span className="px-2 py-0.5 rounded-full bg-neutral-800 border border-neutral-700/70 text-[11px] text-neutral-400 shrink-0">
                        Undone
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void undo(b)}
                        disabled={undoing !== null}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 text-[11px] text-neutral-200 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                      >
                        {undoing === b.batch ? <Loader2 className="w-3 h-3 animate-spin" /> : <Undo2 className="w-3 h-3" />}
                        Undo
                      </button>
                    )}
                  </div>

                  {isOpen && items.length > 0 && (
                    <div className="mt-2 ml-9 rounded-lg border border-neutral-800 bg-neutral-950/70 divide-y divide-neutral-800/60 text-[11px] font-mono">
                      {items.slice(0, MAX_PREVIEW_ITEMS).map((it, idx) => (
                        <div key={`${it.fileId}-${idx}`} className="px-2.5 py-1.5 flex items-center gap-2 min-w-0">
                          <span className="truncate text-neutral-400" title={it.originalPath}>
                            {it.originalPath}
                          </span>
                          <span className="text-neutral-600 shrink-0" aria-hidden="true">→</span>
                          <span className="truncate text-neutral-200" title={it.newPath}>
                            {it.newPath}
                          </span>
                        </div>
                      ))}
                      {items.length > MAX_PREVIEW_ITEMS && (
                        <div className="px-2.5 py-1.5 text-[10px] text-neutral-500 italic">
                          + {(items.length - MAX_PREVIEW_ITEMS).toLocaleString()} more
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
};
