import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, FolderOpen, X } from "lucide-react";
import { errorMessage, openFile, revealFile } from "../api";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { loadPreview } from "../previewLoader";
import { closeLook, currentLook, stepLook, subscribeLook } from "../quickLook";
import { useToast } from "../toast";
import type { FilePreview, FileRow } from "../types";
import { useThumb } from "./FileThumb";
import { Overlay } from "./Overlay";

const KIND: Record<string, string> = {
  image: "Picture",
  video: "Video",
  audio: "Sound",
  pdf: "PDF",
  doc: "Document",
  archive: "Archive",
  code: "Code",
};

/** Shows one file large, over everything else. Lives once in the app; see `openLook`. */
export const QuickLook: React.FC = () => {
  const look = useSyncExternalStore(subscribeLook, currentLook);
  if (!look) return null;
  const file = look.files[look.index];
  return (
    <LookWindow
      file={file}
      next={look.files[look.index + 1]}
      place={look.files.length > 1 ? `${(look.index + 1).toLocaleString()} of ${look.files.length.toLocaleString()}` : null}
      first={look.index === 0}
      last={look.index === look.files.length - 1}
      note={look.note?.(file)}
    />
  );
};

const LookWindow: React.FC<{
  file: FileRow;
  next?: FileRow;
  place: string | null;
  first: boolean;
  last: boolean;
  note?: string;
}> = ({ file, next, place, first, last, note }) => {
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  const openedAt = useRef(Date.now());
  const thumb = useThumb(file);
  const [got, setGot] = useState<{ id: number; preview: FilePreview | null } | null>(null);
  const preview = got?.id === file.id ? got.preview : undefined;
  const away = file.offline || file.missing;

  useEffect(() => {
    let on = true;
    if (away) return;
    loadPreview(file).then(
      (preview) => {
        if (!on) return;
        setGot({ id: file.id, preview });
        if (next && !next.offline && !next.missing) void loadPreview(next).catch(() => {});
      },
      () => on && setGot({ id: file.id, preview: null })
    );
    return () => {
      on = false;
    };
    // `next` only matters once this one is here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id, away]);

  // Keys belong to this window while it is open, also over another dialog.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (step) {
        e.preventDefault();
        stepLook(step);
      } else if (e.key === "Escape" || e.key === " ") {
        // Space on a button reached with Tab presses that button.
        if (e.key === " " && (e.target as HTMLElement)?.matches?.("button:focus-visible")) return;
        e.preventDefault();
        if (!e.repeat) closeLook();
      } else if (e.key === "Tab") {
        const all = Array.from(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []);
        const at = all.indexOf(document.activeElement as HTMLElement);
        if (all.length && (at < 0 || at === (e.shiftKey ? 0 : all.length - 1))) {
          e.preventDefault();
          all[e.shiftKey ? all.length - 1 : 0].focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const Icon = getKindIcon(file.kind);
  const waiting = preview === undefined && !away;
  const facts = [
    KIND[file.kind ?? ""] ?? (file.ext ? `${file.ext.toUpperCase()} file` : "File"),
    preview?.width && preview?.height ? `${preview.width.toLocaleString()} × ${preview.height.toLocaleString()}` : null,
    formatBytes(file.size),
    formatDate(file.mtimeNs),
  ].filter(Boolean);
  const run = (what: Promise<unknown>) => void what.catch((e) => toast.error(errorMessage(e)));
  const arrow =
    "absolute top-1/2 -translate-y-1/2 w-10 h-10 rounded-full border border-neutral-700 bg-neutral-900/90 text-neutral-200 flex items-center justify-center hover:bg-neutral-800 disabled:opacity-0 transition-opacity";
  const button =
    "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-700 bg-neutral-800/60 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40";

  return (
    <Overlay
      aria-label={`Preview of ${file.name}`}
      style={{ zIndex: 60 }}
      onClick={(e) => {
        e.stopPropagation();
        // The second half of a double-click is not meant for closing.
        if (Date.now() - openedAt.current > 350) closeLook();
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div
        ref={box}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl h-full max-h-[860px] flex flex-col bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden"
        style={{ outline: "none" }}
      >
        <div className="px-4 py-3 border-b border-neutral-800 flex items-center gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-neutral-100 truncate" title={file.name}>
              {file.name}
            </h2>
            <p className="text-[12px] text-neutral-400 tabular-nums truncate">{facts.join(" · ")}</p>
          </div>
          {place && <span className="shrink-0 text-[12px] text-neutral-500 tabular-nums">{place}</span>}
          <button
            type="button"
            onClick={closeLook}
            aria-label="Close preview"
            title="Close (Space)"
            className="shrink-0 p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="relative flex-1 min-h-0 bg-neutral-950">
          {preview?.text ? (
            <pre
              key={file.id}
              className="h-full overflow-auto px-6 py-4 text-xs leading-relaxed text-neutral-200 whitespace-pre-wrap break-words font-mono select-text"
            >
              {preview.text}
              {preview.textCut && <span className="block pt-3 text-neutral-500">… and more. Open the file to read the rest.</span>}
            </pre>
          ) : (
            <div key={file.id} className="absolute inset-3 flex items-center justify-center">
              {preview?.image ? (
                <img
                  src={preview.image}
                  alt={file.name}
                  decoding="async"
                  className="thumb-in max-w-full max-h-full object-contain"
                  style={{ backgroundColor: "#fff" }}
                  onError={() => setGot({ id: file.id, preview: { ...preview, image: null } })}
                />
              ) : thumb ? (
                <img src={thumb} alt={file.name} className={`w-full h-full object-contain ${waiting ? "late" : ""}`} />
              ) : (
                <div className={`flex flex-col items-center gap-3 text-center ${waiting ? "late" : ""}`}>
                  <Icon className="w-16 h-16 text-neutral-600" />
                  <p className="text-xs text-neutral-400" role="status">
                    {waiting
                      ? "Getting the preview…"
                      : file.missing
                      ? "This file is not where it was."
                      : file.offline
                      ? "Plug in its drive to see it."
                      : "No preview for this one. Open it to see what it is."}
                  </p>
                </div>
              )}
            </div>
          )}
          {place && (
            <>
              <button type="button" aria-label="Previous file" title="Previous (←)" disabled={first} onClick={() => stepLook(-1)} className={`${arrow} left-3`}>
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button type="button" aria-label="Next file" title="Next (→)" disabled={last} onClick={() => stepLook(1)} className={`${arrow} right-3`}>
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}
        </div>

        <div className="px-4 py-3 border-t border-neutral-800 flex items-center gap-2 shrink-0">
          <div className="min-w-0 flex-1 text-[12px]">
            {note && <div className="text-emerald-300 truncate">{note}</div>}
            <div className="text-neutral-500 truncate" title={file.absPath || file.parentPath}>
              {file.parentPath || "/"}
            </div>
          </div>
          <button type="button" disabled={away} onClick={() => run(openFile(file.id))} className={button}>
            <ExternalLink className="w-3.5 h-3.5" /> Open
          </button>
          <button type="button" disabled={away} onClick={() => run(revealFile(file.id))} className={button}>
            <FolderOpen className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Show in folder</span>
            <span className="sm:hidden">Folder</span>
          </button>
        </div>
      </div>
    </Overlay>
  );
};
