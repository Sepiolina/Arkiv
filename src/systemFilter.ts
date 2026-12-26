import { useCallback, useSyncExternalStore } from "react";

/**
 * "Leave out system and app files" on the Clean up page. On unless switched
 * off, remembered, and shared by every tab of the page.
 */
const KEY = "arkiv_leave_out_system_files";
const listeners = new Set<() => void>();
/** Used when nothing can be stored. */
let unsaved: boolean | null = null;

const read = (): boolean => {
  if (unsaved !== null) return unsaved;
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
};

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export const useLeaveOutSystemFiles = (): [boolean, (on: boolean) => void] => {
  const on = useSyncExternalStore(subscribe, read);
  const set = useCallback((next: boolean) => {
    try {
      localStorage.setItem(KEY, next ? "1" : "0");
      unsaved = null;
    } catch {
      unsaved = next;
    }
    listeners.forEach((fn) => fn());
  }, []);
  return [on, set];
};
