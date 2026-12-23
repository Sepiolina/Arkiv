import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, Undo2, X } from "lucide-react";
import { errorMessage, undoBatch } from "./api";

/**
 * App-wide notifications.
 *
 * - `toast.success("Moved 4 files", { undoBatch })` shows an Undo button that
 *   reverses the operation through the existing batch history.
 * - After an undo, a `arkiv-catalog-changed` window event tells open pages to reload.
 * - Errors from `notifyError()`, unhandled promise rejections, and uncaught window
 *   errors also land here.
 * - Identical visible toasts (without an Undo button) collapse with a `×N` count.
 * - A separate `ToastHistoryContext` keeps the last 50 messages for the StatusBar.
 */

export const CATALOG_CHANGED = "arkiv-catalog-changed";
export const notifyCatalogChanged = () => window.dispatchEvent(new Event(CATALOG_CHANGED));

/** Re-run `reload` whenever another part of the app changed the catalog (e.g. an undo). */
export const useCatalogChanged = (reload: () => void) => {
  const ref = useRef(reload);
  ref.current = reload;
  useEffect(() => {
    const h = () => ref.current();
    window.addEventListener(CATALOG_CHANGED, h);
    return () => window.removeEventListener(CATALOG_CHANGED, h);
  }, []);
};

export type ToastTone = "success" | "error" | "info";
interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  count: number;
  ms: number;
  undoBatch?: string;
  state?: "undoing" | "undone";
}
export interface ToastHistoryEntry {
  id: number;
  at: number;
  tone: ToastTone;
  message: string;
}
interface ToastOptions {
  /** Batch id from an operation Report; adds an Undo button. */
  undoBatch?: string;
  ms?: number;
}
interface ToastApi {
  success: (message: string, opts?: ToastOptions) => void;
  error: (message: string, opts?: ToastOptions) => void;
  info: (message: string, opts?: ToastOptions) => void;
}
interface ToastHistoryApi {
  entries: ToastHistoryEntry[];
  unreadErrors: number;
  record: (tone: ToastTone, message: string) => void;
  markAllRead: () => void;
  clear: () => void;
}

const MAX_HISTORY = 50;

const ToastContext = createContext<ToastApi>({
  success: () => {},
  error: () => {},
  info: () => {},
});
const ToastHistoryContext = createContext<ToastHistoryApi>({
  entries: [],
  unreadErrors: 0,
  record: () => {},
  markAllRead: () => {},
  clear: () => {},
});

export const useToast = () => useContext(ToastContext);
export const useToastHistory = () => useContext(ToastHistoryContext);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [entries, setEntries] = useState<ToastHistoryEntry[]>([]);
  const [unreadErrors, setUnreadErrors] = useState(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const nextId = useRef(1);
  const nextHistoryId = useRef(1);
  const itemsRef = useRef<ToastItem[]>([]);
  itemsRef.current = items;

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
  }, []);

  const schedule = useCallback(
    (id: number, ms: number) => {
      const old = timers.current.get(id);
      if (old) clearTimeout(old);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), ms)
      );
    },
    [dismiss]
  );

  const record = useCallback((tone: ToastTone, message: string) => {
    const entry: ToastHistoryEntry = {
      id: nextHistoryId.current++,
      at: Date.now(),
      tone,
      message,
    };
    setEntries((prev) => [...prev.slice(-(MAX_HISTORY - 1)), entry]);
    if (tone === "error") setUnreadErrors((n) => n + 1);
  }, []);

  const markAllRead = useCallback(() => setUnreadErrors(0), []);
  const clearHistory = useCallback(() => {
    setEntries([]);
    setUnreadErrors(0);
  }, []);

  const push = useCallback(
    (tone: ToastTone, message: string, opts: ToastOptions = {}) => {
      const ms = opts.ms ?? (opts.undoBatch ? 10000 : tone === "error" ? 8000 : 4000);
      record(tone, message);

      // Dedupe identical visible toasts that don't have an Undo button.
      if (!opts.undoBatch) {
        const existing = itemsRef.current.find(
          (t) => !t.undoBatch && t.tone === tone && t.message === message
        );
        if (existing) {
          setItems((prev) =>
            prev.map((t) =>
              t.id === existing.id ? { ...t, count: t.count + 1, ms } : t
            )
          );
          schedule(existing.id, ms);
          return;
        }
      }

      const id = nextId.current++;
      // Keep the stack short: newest three.
      setItems((prev) => [
        ...prev.slice(-2),
        { id, tone, message, count: 1, ms, undoBatch: opts.undoBatch },
      ]);
      schedule(id, ms);
    },
    [record, schedule]
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (m, o) => push("success", m, o),
      error: (m, o) => push("error", m, o),
      info: (m, o) => push("info", m, o),
    }),
    [push]
  );

  const historyApi = useMemo<ToastHistoryApi>(
    () => ({ entries, unreadErrors, record, markAllRead, clear: clearHistory }),
    [entries, unreadErrors, record, markAllRead, clearHistory]
  );

  // Errors raised anywhere (notifyError), unhandled rejections, and uncaught window errors.
  useEffect(() => {
    const onNotify = (e: Event) => push("error", (e as CustomEvent<string>).detail);
    const onUnhandled = (e: PromiseRejectionEvent) => push("error", errorMessage(e.reason));
    const onWindowError = (e: ErrorEvent) =>
      push("error", e.message || "Unexpected error");
    window.addEventListener("arkiv-error", onNotify);
    window.addEventListener("unhandledrejection", onUnhandled);
    window.addEventListener("error", onWindowError);
    return () => {
      window.removeEventListener("arkiv-error", onNotify);
      window.removeEventListener("unhandledrejection", onUnhandled);
      window.removeEventListener("error", onWindowError);
    };
  }, [push]);

  const handleUndo = async (item: ToastItem) => {
    if (!item.undoBatch || item.state) return;
    setItems((prev) => prev.map((t) => (t.id === item.id ? { ...t, state: "undoing" } : t)));
    schedule(item.id, 30000);
    try {
      const r = await undoBatch(item.undoBatch);
      const msg =
        r.failed > 0
          ? `Undid ${r.ok}, ${r.failed} couldn't be restored${r.messages[0] ? `: ${r.messages[0]}` : ""}`
          : `Undone — ${r.ok} ${r.ok === 1 ? "file" : "files"} back where they were`;
      const tone: ToastTone = r.failed ? "error" : "success";
      record(tone, msg);
      setItems((prev) =>
        prev.map((t) =>
          t.id === item.id ? { ...t, state: "undone", message: msg, tone, ms: 5000 } : t
        )
      );
      notifyCatalogChanged();
    } catch (err) {
      const msg = `Undo failed: ${errorMessage(err)}`;
      record("error", msg);
      setItems((prev) =>
        prev.map((t) =>
          t.id === item.id ? { ...t, state: undefined, tone: "error", message: msg, ms: 5000 } : t
        )
      );
    }
    schedule(item.id, 5000);
  };

  return (
    <ToastContext.Provider value={api}>
      <ToastHistoryContext.Provider value={historyApi}>
        {children}
        <div
          aria-live="polite"
          className="fixed bottom-14 left-1/2 -translate-x-1/2 z-[70] flex flex-col items-center gap-2 pointer-events-none w-[min(560px,calc(100vw-2rem))]"
        >
          {items.map((t) => (
            <div
              key={t.id}
              role={t.tone === "error" ? "alert" : "status"}
              onMouseEnter={() => schedule(t.id, 60000)}
              onMouseLeave={() => schedule(t.id, t.ms)}
              className={`toast-in pointer-events-auto w-full flex items-center gap-3 pl-3.5 pr-2 py-2 rounded-lg border shadow-2xl text-xs ${
                t.tone === "error"
                  ? "bg-red-950 border-red-800 text-red-100"
                  : "bg-neutral-800 border-neutral-700 text-neutral-100"
              }`}
            >
              {t.tone === "error" ? (
                <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
              ) : t.tone === "info" ? (
                <Info className="w-4 h-4 shrink-0 text-blue-400" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
              )}
              <span className="flex-1 min-w-0 break-words">
                {t.message}
                {t.count > 1 && (
                  <span className="ml-1.5 font-mono tabular-nums text-neutral-400">
                    ×{t.count}
                  </span>
                )}
              </span>
              {t.undoBatch && t.state !== "undone" && (
                <button
                  type="button"
                  onClick={() => handleUndo(t)}
                  disabled={t.state === "undoing"}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium text-emerald-300 hover:bg-neutral-700 disabled:opacity-60"
                >
                  {t.state === "undoing" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Undo2 className="w-3.5 h-3.5" />}
                  Undo
                </button>
              )}
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                aria-label="Dismiss"
                className="p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-700/60"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </ToastHistoryContext.Provider>
    </ToastContext.Provider>
  );
};

/** "Moved 4 files, 1 skipped" from a backend operation report. */
export const describeReport = (
  verb: string,
  r: { ok: number; skipped: number; failed: number; messages?: string[] }
): string => {
  const parts = [`${verb} ${r.ok} ${r.ok === 1 ? "file" : "files"}`];
  if (r.skipped) parts.push(`${r.skipped} skipped`);
  if (r.failed) parts.push(`${r.failed} failed`);
  let msg = parts.join(", ");
  if (r.messages && r.messages.length > 0 && (r.failed || r.skipped)) msg += ` — ${r.messages[0]}`;
  return msg;
};
