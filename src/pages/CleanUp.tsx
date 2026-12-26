import React, { useState } from "react";
import { Copy, Flame, PieChart } from "lucide-react";
import { KeepAlive } from "../components/KeepAlive";
import { Duplicates } from "./Duplicates";
import { SafeDelete } from "./SafeDelete";
import { Stats } from "./Stats";

type View = "duplicates" | "space" | "shred";

const VIEWS: { id: View; label: string; hint: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "duplicates", label: "Duplicates", hint: "Same file stored more than once", icon: Copy },
  { id: "space", label: "What takes space", hint: "By type, and the biggest files", icon: PieChart },
  { id: "shred", label: "Trash & safe delete", hint: "Empty Arkiv's trash, or destroy files so they can't be recovered", icon: Flame },
];

const KEY = "arkiv_cleanup_view";

/** Free up space: duplicate copies, and what is big. */
export const CleanUp: React.FC = () => {
  const [view, setView] = useState<View>(() => {
    try {
      const v = localStorage.getItem(KEY);
      return v === "space" || v === "shred" ? v : "duplicates";
    } catch {
      return "duplicates";
    }
  });
  // Mount tabs lazily on first visit and keep them alive so switching is instant
  // and preserves scroll position, filters, and selection.
  const [visited, setVisited] = useState<Set<View>>(() => new Set([view]));

  const choose = (v: View) => {
    setView(v);
    setVisited((prev) => {
      if (prev.has(v)) return prev;
      const next = new Set(prev);
      next.add(v);
      return next;
    });
    try {
      localStorage.setItem(KEY, v);
    } catch {
      /* per-viewer convenience only */
    }
  };

  return (
    <div id="page-cleanup" className="flex-1 flex flex-col min-h-0 bg-neutral-950">
      <div className="px-4 pt-3 pb-2 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-base font-semibold text-neutral-100">Clean up</h1>
          <p className="text-xs text-neutral-500 [@media(max-height:560px)]:hidden">Get space back. Arkiv always asks first, and you can undo it.</p>
        </div>
        <div role="tablist" aria-label="Clean up" className="flex gap-1 p-0.5 rounded-lg bg-neutral-900 border border-neutral-800">
          {VIEWS.map((v) => {
            const Icon = v.icon;
            const active = v.id === view;
            return (
              <button
                key={v.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={v.hint}
                onClick={() => choose(v.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-neutral-800 text-emerald-300 border border-neutral-700 shadow-xs"
                    : "border border-transparent text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800/50"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {v.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="relative flex-1 min-h-0">
        {visited.has("duplicates") && (
          <KeepAlive active={view === "duplicates"}>
            <Duplicates onOpenTrash={() => choose("shred")} />
          </KeepAlive>
        )}
        {visited.has("space") && (
          <KeepAlive active={view === "space"}>
            <Stats />
          </KeepAlive>
        )}
        {visited.has("shred") && (
          <KeepAlive active={view === "shred"}>
            <SafeDelete />
          </KeepAlive>
        )}
      </div>
    </div>
  );
};
