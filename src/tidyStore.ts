import { useSyncExternalStore } from "react";
import { cancelTidy, errorMessage, runTidy, undoBatch } from "./api";
import type { Report, TidyPlan, TidyProgress, TidyReport } from "./types";

/**
 * The running tidy lives here, outside the page, so it keeps going (and
 * keeps reporting) if you look at another page meanwhile.
 */
export interface TidyState {
  running: null | { plan: TidyPlan; progress: TidyProgress | null; stopping: boolean };
  /** The last finished tidy (and the plan it came from). */
  result: null | { plan: TidyPlan; report: TidyReport };
  undoing: boolean;
  /** Set once the last tidy was undone. */
  undone: Report | null;
  error: string | null;
}

let state: TidyState = { running: null, result: null, undoing: false, undone: null, error: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<TidyState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const getTidyState = () => state;
export const subscribeTidy = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useTidy = () => useSyncExternalStore(subscribeTidy, getTidyState, getTidyState);

const notifyCatalogChanged = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("arkiv-catalog-changed"));
};

export const startTidy = async (plan: TidyPlan): Promise<TidyReport | null> => {
  if (state.running) return null;
  set({ running: { plan, progress: null, stopping: false }, result: null, undone: null, error: null });
  try {
    const report = await runTidy(plan.planId, (p) => {
      if (state.running) set({ running: { ...state.running, progress: p } });
    });
    set({ result: { plan, report } });
    return report;
  } catch (e) {
    set({ error: errorMessage(e) });
    return null;
  } finally {
    set({ running: null });
    notifyCatalogChanged();
  }
};

export const stopTidy = async () => {
  if (!state.running) return;
  set({ running: { ...state.running, stopping: true } });
  await cancelTidy();
};

/** Put every file of the last tidy back where it was. */
export const undoLastTidy = async (): Promise<Report | null> => {
  const batch = state.result?.report.batch;
  if (!batch || state.undoing) return null;
  set({ undoing: true, error: null });
  try {
    const r = await undoBatch(batch);
    set({ undone: r });
    return r;
  } catch (e) {
    set({ error: errorMessage(e) });
    return null;
  } finally {
    set({ undoing: false });
    notifyCatalogChanged();
  }
};

/** Back to the start (after looking at the result). */
export const forgetTidy = () => set({ result: null, undone: null, error: null });
