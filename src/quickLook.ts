import { useEffect } from "react";
import { usePageActive } from "./components/KeepAlive";
import type { FileRow } from "./types";

/** What the big look shows: a list of files to step through, and where it is. */
export interface Look {
  files: FileRow[];
  index: number;
  /** One extra line per file, such as "3 identical copies". */
  note?: (file: FileRow) => string | undefined;
}

let look: Look | null = null;
const listeners = new Set<() => void>();
const set = (next: Look | null) => {
  look = next;
  listeners.forEach((l) => l());
};

export const currentLook = () => look;
export const subscribeLook = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Show a file large. With more files, the arrows step through them. */
export const openLook = (files: FileRow[], file?: FileRow, note?: Look["note"]) => {
  if (!files.length) return;
  const at = file ? files.findIndex((f) => f.id === file.id) : 0;
  set(at < 0 ? { files: [file!], index: 0, note } : { files, index: at, note });
};
export const closeLook = () => set(null);
export const stepLook = (by: number) => {
  if (!look) return;
  const index = Math.max(0, Math.min(look.files.length - 1, look.index + by));
  if (index !== look.index) set({ ...look, index });
};

/** Space opens the big look, as in Finder. `open` does nothing when nothing is chosen. */
export const useSpaceToLook = (open: () => void) => {
  const active = usePageActive();
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== " " || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      // Space already means something on these.
      if (el?.closest?.("input, textarea, select, button, a, summary, [role=button], [role=switch], [contenteditable]")) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      e.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
};

/** Space on a file list: the chosen files, or from the one chosen file through the whole list. */
export const lookAtChosen = (files: FileRow[], chosen: ReadonlySet<number>) => {
  if (!chosen.size) return;
  const picked = files.filter((f) => chosen.has(f.id));
  if (picked.length === 1) openLook(files, picked[0]);
  else openLook(picked);
};
