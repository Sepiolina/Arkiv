import { useSyncExternalStore } from "react";
import { errorMessage, getCatalogStatus } from "./api";
import { CATALOG_CHANGED } from "./toast";

export interface HealthState {
  status: "unknown" | "ok" | "busy" | "error";
  catalogError: string | null;
  saveError: string | null;
  failure: string | null;
  checkedAt: number | null;
  failures: number;
}

const CHECK_INTERVAL_MS = 20_000;
const CHECK_TIMEOUT_MS = 10_000;
const CATALOG_DEBOUNCE_MS = 500;

const initialState = (): HealthState => ({
  status: "unknown",
  catalogError: null,
  saveError: null,
  failure: null,
  checkedAt: null,
  failures: 0,
});

let state: HealthState = initialState();
const listeners = new Set<() => void>();
let inFlight = false;
let intervalId: ReturnType<typeof setInterval> | null = null;
let debounceId: ReturnType<typeof setTimeout> | null = null;
let listening = false;

const emit = (next: HealthState) => {
  state = next;
  listeners.forEach((l) => l());
};

const TIMEOUT = Symbol("health-timeout");

export const checkHealthNow = async (): Promise<void> => {
  if (inFlight) return;
  inFlight = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      getCatalogStatus(),
      new Promise<typeof TIMEOUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT), CHECK_TIMEOUT_MS);
      }),
    ]);
    if (res === TIMEOUT) {
      const failures = state.failures + 1;
      emit({
        ...state,
        failures,
        checkedAt: Date.now(),
        status: failures >= 2 ? "busy" : state.status,
      });
      return;
    }
    const catalogError = res.error ?? null;
    const saveError = res.saveError ?? null;
    emit({
      status: catalogError || saveError ? "error" : "ok",
      catalogError,
      saveError,
      failure: null,
      checkedAt: Date.now(),
      failures: 0,
    });
  } catch (err) {
    const failures = state.failures + 1;
    emit({
      ...state,
      failures,
      failure: errorMessage(err),
      checkedAt: Date.now(),
      status: failures >= 2 ? "error" : state.status,
    });
  } finally {
    if (timer) clearTimeout(timer);
    inFlight = false;
  }
};

const onFocus = () => {
  void checkHealthNow();
};

const onCatalogChanged = () => {
  if (debounceId) clearTimeout(debounceId);
  debounceId = setTimeout(() => {
    debounceId = null;
    void checkHealthNow();
  }, CATALOG_DEBOUNCE_MS);
};

const startMonitoring = () => {
  if (listening || typeof window === "undefined") return;
  listening = true;
  void checkHealthNow();
  intervalId = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    void checkHealthNow();
  }, CHECK_INTERVAL_MS);
  window.addEventListener("focus", onFocus);
  window.addEventListener(CATALOG_CHANGED, onCatalogChanged);
};

const stopMonitoring = () => {
  if (!listening) return;
  listening = false;
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
  if (debounceId) {
    clearTimeout(debounceId);
    debounceId = null;
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("focus", onFocus);
    window.removeEventListener(CATALOG_CHANGED, onCatalogChanged);
  }
};

const subscribe = (listener: () => void) => {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty) startMonitoring();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopMonitoring();
  };
};

const getSnapshot = () => state;

export const useHealth = (): HealthState =>
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

export const __resetHealthForTests = () => {
  stopMonitoring();
  listeners.clear();
  inFlight = false;
  state = initialState();
};
