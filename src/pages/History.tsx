import React, { useCallback, useEffect, useState } from "react";
import { FolderInput, FolderTree, History as HistoryIcon, Loader2, PenLine, Shapes, Trash2, Undo2 } from "lucide-react";
import { errorMessage, listBatches, undoBatch } from "../api";
import { useToast } from "../toast";
import type { BatchInfo } from "../types";
import { timeAgo } from "./Drives";

const ACTIONS: Record<string, { verb: string; icon: React.ComponentType<{ className?: string }> }> = {
  organize: { verb: "Sorted into folders", icon: FolderTree },
  tidy: { verb: "Organized a drive", icon: Shapes },
  move: { verb: "Moved", icon: FolderInput },
  rename: { verb: "Renamed", icon: PenLine },
  trash: { verb: "Moved to trash", icon: Trash2 },
};

/** Batch times are milliseconds; older preview data used seconds. */
const toMs = (ts: number) => (ts > 0 && ts < 1e12 ? ts * 1000 : ts);

/** "Moved 12 files" */
export const describeBatch = (b: BatchInfo) => {
  const a = ACTIONS[b.action] || { verb: b.action.charAt(0).toUpperCase() + b.action.slice(1) };
  return `${a.verb}: ${b.count.toLocaleString()} ${b.count === 1 ? "file" : "files"}`;
};

/** Everything Arkiv did to files, newest first, each undoable. */
export const History: React.FC = () => {
  const toast = useToast();
  const [batches, setBatches] = useState<BatchInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [undoing, setUndoing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await listBatches(500);
      setBatches(list.map((b) => ({ ...b, ts: toMs(b.ts) })).sort((a, b) => b.ts - a.ts));
    } catch (e) {
      toast.error(`Couldn't read the history: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
    const onChange = () => void load();
    window.addEventListener("arkiv-catalog-changed", onChange);
    return () => window.removeEventListener("arkiv-catalog-changed", onChange);
  }, [load]);

  const undo = async (b: BatchInfo) => {
    setUndoing(b.batch);
    try {
      const r = await undoBatch(b.batch);
      if (r.failed > 0) {
        toast.error(`Put back ${r.ok} of ${b.count}. ${r.messages[0] || ""}`);
      } else {
        toast.success(`Undone: ${r.ok.toLocaleString()} ${r.ok === 1 ? "file" : "files"} put back`);
      }
      window.dispatchEvent(new Event("arkiv-catalog-changed"));
      await load();
    } catch (e) {
      toast.error(`Couldn't undo: ${errorMessage(e)}`);
    } finally {
      setUndoing(null);
    }
  };

  return (
    <div id="page-history" className="flex-1 overflow-y-auto bg-neutral-950 text-neutral-200">
      <div className="max-w-3xl mx-auto p-5 space-y-4">
        <div>
          <h1 className="text-base font-semibold text-neutral-100">History</h1>
          <p className="text-xs text-neutral-500">
            Every move, sort, rename and trash. Undo puts the files back where they were. Trashed files are kept until you
            undo or empty them, never deleted.
          </p>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-xs text-neutral-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Reading history…
          </div>
        ) : batches.length === 0 ? (
          <div className="p-8 rounded-lg border border-dashed border-neutral-800 text-center">
            <HistoryIcon className="w-6 h-6 text-neutral-600 mx-auto mb-2" />
            <p className="text-sm text-neutral-200">Nothing yet</p>
            <p className="text-xs text-neutral-500 mt-1">When you move, sort, rename or trash files, it shows up here.</p>
          </div>
        ) : (
          <ol className="rounded-lg border border-neutral-800 divide-y divide-neutral-800/70 bg-neutral-900/50">
            {batches.map((b) => {
              const Icon = ACTIONS[b.action]?.icon || HistoryIcon;
              return (
                <li key={b.batch} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${b.undone ? "text-neutral-600" : "text-neutral-400"}`} />
                    <div className="min-w-0">
                      <div className={`text-xs truncate ${b.undone ? "text-neutral-500 line-through" : "text-neutral-200"}`}>
                        {describeBatch(b)}
                      </div>
                      <div className="text-[11px] text-neutral-500" title={new Date(b.ts).toLocaleString()}>
                        {timeAgo(b.ts)}
                      </div>
                    </div>
                  </div>
                  {b.undone ? (
                    <span className="text-[11px] text-neutral-500">Undone</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void undo(b)}
                      disabled={undoing !== null}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-neutral-700 text-[11px] text-neutral-200 hover:bg-neutral-800 disabled:opacity-50"
                    >
                      {undoing === b.batch ? <Loader2 className="w-3 h-3 animate-spin" /> : <Undo2 className="w-3 h-3" />}
                      Undo
                    </button>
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
