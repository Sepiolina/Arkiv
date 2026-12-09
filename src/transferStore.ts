import { useSyncExternalStore } from "react";
import { cancelTransfer, checkTransfer, errorMessage, runTransfer } from "./api";
import type { TransferCheckReport, TransferOptions, TransferProgress, TransferReport } from "./types";

/**
 * The running transfer lives here, outside any page, so it keeps going (and
 * keeps reporting) while you use the rest of Arkiv.
 */
export interface TransferState {
  running: null | { kind: "copy" | "check"; dest: string; progress: TransferProgress | null; stopping: boolean };
  report: TransferReport | null;
  check: TransferCheckReport | null;
  error: string | null;
}

const LAST_KEY = "arkiv_transfer_last";

let state: TransferState = { running: null, report: null, check: null, error: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<TransferState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const getTransferState = () => state;
export const subscribeTransfer = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useTransfer = () => useSyncExternalStore(subscribeTransfer, getTransferState, getTransferState);

/** The last transfer that was started, so it can be resumed after a restart. */
export const loadLastTransfer = (): TransferOptions | null => {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    const o = raw ? (JSON.parse(raw) as TransferOptions) : null;
    return o && Array.isArray(o.sources) && typeof o.dest === "string" ? o : null;
  } catch {
    return null;
  }
};
const saveLastTransfer = (o: TransferOptions | null) => {
  try {
    if (o) localStorage.setItem(LAST_KEY, JSON.stringify(o));
    else localStorage.removeItem(LAST_KEY);
  } catch {
    /* private window */
  }
};

const onProgress = (p: TransferProgress) => {
  if (state.running) set({ running: { ...state.running, progress: p } });
};

export const startTransfer = async (options: TransferOptions): Promise<TransferReport | null> => {
  if (state.running) return null;
  saveLastTransfer(options);
  set({ running: { kind: "copy", dest: options.dest, progress: null, stopping: false }, report: null, check: null, error: null });
  try {
    const report = await runTransfer(options, onProgress);
    set({ report });
    return report;
  } catch (e) {
    set({ error: errorMessage(e) });
    return null;
  } finally {
    set({ running: null });
  }
};

export const startCheck = async (dest: string): Promise<TransferCheckReport | null> => {
  if (state.running) return null;
  set({ running: { kind: "check", dest, progress: null, stopping: false }, check: null, error: null });
  try {
    const check = await checkTransfer(dest, onProgress);
    set({ check });
    return check;
  } catch (e) {
    set({ error: errorMessage(e) });
    return null;
  } finally {
    set({ running: null });
  }
};

export const stopTransfer = async () => {
  if (!state.running) return;
  set({ running: { ...state.running, stopping: true } });
  await cancelTransfer();
};

export const forgetTransferResult = () => set({ report: null, check: null, error: null });
export const forgetLastTransfer = () => saveLastTransfer(null);

/** Test hook. */
export const resetTransferStore = () => {
  state = { running: null, report: null, check: null, error: null };
  listeners.forEach((l) => l());
};
