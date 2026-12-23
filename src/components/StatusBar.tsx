import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Loader2,
  Trash2,
  X,
} from "lucide-react";
import { cancelScan, isTauri } from "../api";
import { formatEta } from "../format";
import { checkHealthNow, useHealth } from "../health";
import { useTidy } from "../tidyStore";
import { notifyCatalogChanged, useToastHistory } from "../toast";
import { useTransfer } from "../transferStore";
import type { Page, Progress } from "../types";

interface StatusBarProps {
  onSelectPage: (page: Page) => void;
}

const PHASE_LABELS: Record<string, string> = {
  walking: "Finding files",
  indexing: "Indexing",
  hashing: "Checking files",
};

const isTerminalPhase = (phase: string) =>
  phase === "completed" || phase === "cancelled" || phase === "error";

export const StatusBar: React.FC<StatusBarProps> = ({ onSelectPage }) => {
  const health = useHealth();
  const transfer = useTransfer();
  const tidy = useTidy();
  const { entries, unreadErrors, record, markAllRead, clear } = useToastHistory();

  const [progress, setProgress] = useState<Progress | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);

  const jobIdRef = useRef<string | null>(null);
  const pendingProgressRef = useRef<Progress | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backendErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sampleRef = useRef<{ jobId: string | null; phase: string; t: number; done: number } | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);

  const inTauri = isTauri();

  // Listen for native scan progress events, throttled to <= 10/s (terminal phases flush immediately).
  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const applyProgress = (p: Progress) => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);

      const jobKey = p.jobId ?? null;
      const sample = sampleRef.current;
      if (!sample || sample.jobId !== jobKey || sample.phase !== p.phase) {
        sampleRef.current = { jobId: jobKey, phase: p.phase, t: Date.now(), done: p.done };
      }

      setProgress(p);
      if (p.jobId) jobIdRef.current = p.jobId;

      if (isTerminalPhase(p.phase)) {
        jobIdRef.current = null;
        sampleRef.current = null;
        if (p.phase === "completed") notifyCatalogChanged();
        hideTimerRef.current = setTimeout(
          () => setProgress(null),
          p.phase === "error" ? 8000 : 2500
        );
      }
    };

    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<Progress>("progress", (event) => {
          const p = event.payload;
          if (isTerminalPhase(p.phase)) {
            if (flushTimerRef.current) {
              clearTimeout(flushTimerRef.current);
              flushTimerRef.current = null;
            }
            pendingProgressRef.current = null;
            applyProgress(p);
            return;
          }
          pendingProgressRef.current = p;
          if (!flushTimerRef.current) {
            flushTimerRef.current = setTimeout(() => {
              flushTimerRef.current = null;
              const next = pendingProgressRef.current;
              pendingProgressRef.current = null;
              if (next) applyProgress(next);
            }, 100);
          }
        })
      )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((err) => console.warn("Progress listener unavailable:", err));

    return () => {
      disposed = true;
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      unlisten?.();
    };
  }, [inTauri]);

  // Listen for uncaught backend panic events.
  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<string>("backend-error", (event) => {
          const msg = event.payload || "Unknown internal error";
          record("error", `Internal error: ${msg}`);
          setBackendError(msg);
          if (backendErrorTimerRef.current) clearTimeout(backendErrorTimerRef.current);
          backendErrorTimerRef.current = setTimeout(() => setBackendError(null), 60_000);
        })
      )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (backendErrorTimerRef.current) clearTimeout(backendErrorTimerRef.current);
      unlisten?.();
    };
  }, [inTauri, record]);

  // Close messages popover on Escape or outside click.
  useEffect(() => {
    if (!messagesOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMessagesOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current?.contains(target) ||
        bellRef.current?.contains(target)
      ) {
        return;
      }
      setMessagesOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [messagesOpen]);

  const handleCancelScan = async () => {
    const id = jobIdRef.current;
    jobIdRef.current = null;
    sampleRef.current = null;
    setProgress(null);
    if (id) {
      try {
        await cancelScan(id);
      } catch (err) {
        console.error("Cancel failed:", err);
      }
    }
  };

  const handleCopyAll = async () => {
    const text = [...entries]
      .reverse()
      .map((e) => `[${new Date(e.at).toLocaleTimeString()}] [${e.tone}] ${e.message}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAll(true);
      setTimeout(() => setCopiedAll(false), 1800);
    } catch {
      /* clipboard unavailable */
    }
  };

  // Compute health segment content.
  const renderHealth = () => {
    if (backendError) {
      return (
        <button
          type="button"
          onClick={() => {
            setMessagesOpen(true);
            markAllRead();
          }}
          className="flex items-center gap-1.5 text-red-400 hover:text-red-300 cursor-pointer shrink-0"
          title={backendError}
        >
          <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />
          <span>Internal error — see messages</span>
        </button>
      );
    }

    if (health.status === "ok") {
      return (
        <div className="flex items-center gap-1.5 text-neutral-400 shrink-0">
          <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
          <span>{inTauri ? "All changes saved" : "Preview — saved in this browser"}</span>
        </div>
      );
    }

    if (health.status === "busy") {
      return (
        <div
          className="flex items-center gap-1.5 text-amber-400 shrink-0"
          title="The catalog is still finishing a long operation. Status will update automatically."
        >
          <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
          <span>Catalog busy…</span>
        </div>
      );
    }

    if (health.status === "error") {
      const label = health.saveError
        ? "Catalog isn't saving"
        : health.catalogError
        ? "Running without saving"
        : "Can't reach Arkiv's engine";
      const detail = health.saveError || health.catalogError || health.failure || undefined;
      return (
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onSelectPage("settings")}
            title={detail}
            className="flex items-center gap-1.5 text-red-400 hover:text-red-300 cursor-pointer"
          >
            <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />
            <span>{label}</span>
          </button>
          <button
            type="button"
            onClick={() => void checkHealthNow()}
            className="px-1.5 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-[10px] text-neutral-200 transition-colors cursor-pointer"
          >
            Retry
          </button>
        </div>
      );
    }

    return (
      <div className="flex items-center gap-1.5 text-neutral-500 shrink-0">
        <span className="w-2 h-2 rounded-full bg-neutral-600 shrink-0" />
        <span>Starting…</span>
      </div>
    );
  };

  // Compute activity segment (scan progress takes priority over transfer/tidy).
  const renderActivity = () => {
    if (progress) {
      if (progress.phase === "completed") {
        return (
          <div className="flex items-center gap-1.5 text-emerald-400 min-w-0 truncate">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              Scan complete · {progress.done.toLocaleString()} {progress.done === 1 ? "file" : "files"}
            </span>
          </div>
        );
      }
      if (progress.phase === "cancelled") {
        return (
          <div className="flex items-center gap-1.5 text-neutral-400 min-w-0 truncate">
            <span>Scan cancelled</span>
          </div>
        );
      }
      if (progress.phase === "error") {
        return (
          <div className="flex items-center gap-1.5 text-red-400 min-w-0 truncate" title={progress.current}>
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Scan failed: {progress.current}</span>
          </div>
        );
      }

      const label = PHASE_LABELS[progress.phase] || progress.phase || "Working";
      const total = progress.total && progress.total > 0 ? progress.total : null;
      const percent = total ? Math.min(100, Math.round((progress.done / total) * 100)) : null;

      let rateText: string | null = null;
      let etaText: string | null = null;
      const sample = sampleRef.current;
      if (sample && sample.jobId === (progress.jobId ?? null) && sample.phase === progress.phase) {
        const elapsedSec = (Date.now() - sample.t) / 1000;
        const delta = progress.done - sample.done;
        if (elapsedSec >= 2 && delta > 0) {
          const rate = delta / elapsedSec;
          rateText = `${Math.round(rate).toLocaleString()}/s`;
          if (total && total > progress.done) {
            etaText = formatEta((total - progress.done) / rate);
          }
        }
      }

      return (
        <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
          <Loader2 className="w-3 h-3 animate-spin text-emerald-400 shrink-0" />
          <span className="text-neutral-300 font-medium shrink-0">{label}</span>
          <span className="font-mono tabular-nums text-neutral-400 shrink-0">
            {progress.done.toLocaleString()}
            {total ? ` / ${total.toLocaleString()}` : ""}
          </span>
          {rateText && (
            <span className="font-mono tabular-nums text-neutral-500 shrink-0 hidden md:inline">
              {rateText}
            </span>
          )}
          {etaText && (
            <span className="font-mono tabular-nums text-neutral-500 shrink-0 hidden lg:inline">
              ETA {etaText}
            </span>
          )}
          <div className="w-28 h-1.5 bg-neutral-800 rounded-full overflow-hidden shrink-0 hidden sm:block">
            {percent !== null ? (
              <div
                className="h-full bg-emerald-500 transition-all duration-150"
                style={{ width: `${percent}%` }}
              />
            ) : (
              <div className="progress-indeterminate h-full w-1/3 bg-emerald-500" />
            )}
          </div>
          {progress.current && (
            <span className="text-neutral-500 font-mono truncate min-w-0 hidden md:inline">
              {progress.current}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleCancelScan()}
            aria-label="Cancel scan"
            title="Cancel scan"
            className="p-0.5 rounded text-neutral-400 hover:text-red-400 hover:bg-neutral-800 transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      );
    }

    if (transfer.running) {
      const tp = transfer.running.progress;
      const pct = tp && tp.bytesTotal ? Math.floor((tp.bytesDone / tp.bytesTotal) * 100) : 0;
      const label = transfer.running.kind === "check" ? "Checking copy" : "Copying";
      return (
        <button
          type="button"
          onClick={() => onSelectPage("transfer")}
          className="flex items-center gap-2 text-emerald-400 hover:text-emerald-300 cursor-pointer min-w-0 truncate"
        >
          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
          <span className="truncate font-medium">
            {label} · {pct}%
          </span>
        </button>
      );
    }

    if (tidy.running) {
      const tdp = tidy.running.progress;
      const pct = tdp && tdp.total ? Math.floor((tdp.done / tdp.total) * 100) : 0;
      return (
        <button
          type="button"
          onClick={() => onSelectPage("organize")}
          className="flex items-center gap-2 text-emerald-400 hover:text-emerald-300 cursor-pointer min-w-0 truncate"
        >
          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
          <span className="truncate font-medium">Tidying up · {pct}%</span>
        </button>
      );
    }

    return null;
  };

  return (
    <footer
      id="status-bar"
      className="relative h-7 shrink-0 border-t border-neutral-800 bg-neutral-900 text-[11px] px-3 flex items-center gap-3 select-none z-30"
    >
      {renderHealth()}

      <div className="flex-1 flex items-center justify-center min-w-0 overflow-hidden">
        {renderActivity()}
      </div>

      {/* Messages bell & upward popover */}
      <button
        ref={bellRef}
        type="button"
        aria-label="Messages"
        onClick={() => {
          setMessagesOpen((open) => {
            const next = !open;
            if (next) markAllRead();
            return next;
          });
        }}
        className="relative p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors shrink-0 cursor-pointer"
        title="Messages"
      >
        <Bell className="w-3.5 h-3.5" />
        {unreadErrors > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-red-600 text-white text-[9px] font-semibold flex items-center justify-center tabular-nums">
            {unreadErrors > 9 ? "9+" : unreadErrors}
          </span>
        )}
      </button>

      {messagesOpen && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Recent messages"
          className="absolute bottom-8 right-2 w-96 max-w-[calc(100vw-1rem)] max-h-80 flex flex-col rounded-lg border border-neutral-700 bg-neutral-900 shadow-2xl overflow-hidden z-50"
        >
          <div className="flex items-center justify-between px-3 py-2 border-b border-neutral-800 shrink-0">
            <span className="text-xs font-semibold text-neutral-100">Messages</span>
            <div className="flex items-center gap-1">
              {entries.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyAll()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 cursor-pointer"
                  >
                    {copiedAll ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    {copiedAll ? "Copied" : "Copy all"}
                  </button>
                  <button
                    type="button"
                    onClick={() => clear()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-neutral-400 hover:text-red-300 hover:bg-neutral-800 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    Clear
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-neutral-800/80">
            {entries.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-neutral-500">
                No messages yet.
              </div>
            ) : (
              [...entries].reverse().map((entry) => (
                <div key={entry.id} className="px-3 py-2 flex items-start gap-2 text-xs">
                  {entry.tone === "error" ? (
                    <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                  ) : entry.tone === "info" ? (
                    <Info className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-neutral-200 break-words">{entry.message}</div>
                    <div className="text-[10px] text-neutral-500 font-mono mt-0.5">
                      {new Date(entry.at).toLocaleTimeString()}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </footer>
  );
};
