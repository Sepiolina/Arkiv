import React, { useLayoutEffect, useRef } from "react";
import { canAnimate } from "../platform";

const CLOSE_MS = 130;

/**
 * The dark layer behind every dialog. Fades in with its dialog, and fades out
 * when the dialog closes: what fades is a lifeless copy, so the real dialog is
 * gone at once and nothing can be clicked twice.
 */
export const Overlay: React.FC<React.HTMLAttributes<HTMLDivElement> & { align?: "center" | "top" }> = ({
  align = "center",
  className = "",
  ...props
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      if (el) fadeCopy(el);
    };
  }, []);
  return (
    <div
      role="dialog"
      aria-modal="true"
      {...props}
      ref={ref}
      className={`dialog-backdrop fixed inset-0 z-50 flex justify-center p-4 bg-black/60 ${
        align === "top" ? "items-start pt-[14vh]" : "items-center"
      } ${className}`}
    />
  );
};

function fadeCopy(el: HTMLElement) {
  if (!canAnimate()) return;
  const copy = el.cloneNode(true) as HTMLElement;
  const from = el.querySelectorAll<HTMLElement>("*");
  if (from.length > 3000) return; // a very long list: copying it would cost more than it's worth
  const to = copy.querySelectorAll<HTMLElement>("*");
  const scrolled: [HTMLElement, number][] = [];
  from.forEach((f, i) => {
    if (f.scrollTop > 0 && to[i]) scrolled.push([to[i], f.scrollTop]);
  });
  // Nothing may find or use the copy.
  for (const n of [copy, ...Array.from(to)]) {
    for (const a of ["id", "role", "aria-modal", "aria-live", "autofocus", "name"]) n.removeAttribute(a);
  }
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  copy.className = copy.className.replace("dialog-backdrop", "dialog-closing");
  queueMicrotask(() => {
    if (el.isConnected) return; // still open (React checks effects twice while developing)
    document.body.appendChild(copy);
    for (const [n, top] of scrolled) n.scrollTop = top;
    setTimeout(() => copy.remove(), CLOSE_MS);
  });
}
