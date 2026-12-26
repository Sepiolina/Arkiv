import { useEffect, useState } from "react";

/** On a Mac, where ⌘ is the usual key (and every font has the sign). */
export const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);

/** The key to show in shortcut hints. */
export const MOD_KEY = isMac ? "⌘" : "Ctrl";

/**
 * Can this computer's web viewer draw Arkiv? Without cascade layers (WebView2
 * before 99, WebKit before 15.4) none of the styles apply and the window is a
 * pile of plain text.
 */
export const canDrawArkiv = (w: object = window): boolean => "CSSLayerBlockRule" in w;

/** How to get a newer web viewer on this system. */
export function viewerUpdateHint(userAgent: string = navigator.userAgent): string {
  if (/Windows/i.test(userAgent)) return "Install the newest “Microsoft Edge WebView2 Runtime” (free, from Microsoft), then open Arkiv again.";
  if (/Mac/i.test(userAgent)) return "Install the newest macOS and Safari updates in System Settings, then open Arkiv again.";
  return "Install your system's updates (the package is called WebKitGTK), then open Arkiv again.";
}

/** Whether things may move: not when the system asks for less motion, nor on viewers that can't. */
export const canAnimate = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  typeof Element.prototype.animate === "function" &&
  !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Too narrow for the full sidebar next to a page. */
const NARROW = "(max-width: 759px)";
const narrowQuery = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(NARROW) : null);

export function useNarrowWindow(): boolean {
  const [narrow, setNarrow] = useState(() => narrowQuery()?.matches ?? false);
  useEffect(() => {
    const q = narrowQuery();
    if (!q) return;
    const update = () => setNarrow(q.matches);
    update();
    q.addEventListener?.("change", update);
    return () => q.removeEventListener?.("change", update);
  }, []);
  return narrow;
}
