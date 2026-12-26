import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { errorMessage, isTauri, openFile, revealFile } from "../api";
import { formatBytes, getKindIcon } from "../format";
import { takenAt } from "../galleryLayout";
import { canPlay, mediaUrl } from "../media";
import { loadPreview } from "../previewLoader";
import { useToast } from "../toast";
import type { GalleryFile } from "../types";
import { useThumb } from "./FileThumb";

const SLIDE_MS = 4000;
const QUIET_MS = 2500;
const MAX_ZOOM = 8;
/** Largest video fetched whole for web views that can't stream it. */
const MAX_FETCH = 150 * 1024 * 1024;

const setFullScreen = async (on: boolean) => {
  if (isTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setFullscreen(on);
  } else if (on) await document.documentElement.requestFullscreen?.();
  else if (document.fullscreenElement) await document.exitFullscreen();
};

/** Photos and videos over the whole window. Always dark, whatever the theme. */
export const GalleryViewer: React.FC<{
  total: number;
  index: number;
  /** undefined while it is still being fetched. */
  file: GalleryFile | undefined;
  next: GalleryFile | undefined;
  onIndex: (index: number) => void;
  onClose: () => void;
  onDelete: (file: GalleryFile) => void;
  /** Another window lies on top: keys are not for this one. */
  covered: boolean;
}> = ({ total, index, file, next, onIndex, onClose, onDelete, covered }) => {
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  const openedAt = useRef(Date.now());
  const [playing, setPlaying] = useState(false);
  const [full, setFull] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [ready, setReady] = useState<number | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const isVideo = file?.kind === "video";
  const away = !!file && (file.offline || file.missing);

  const step = useCallback(
    (by: number, around = false) => {
      const to = index + by;
      if (to >= 0 && to < total) onIndex(to);
      else if (around && total > 1) onIndex((to + total) % total);
    },
    [index, total, onIndex],
  );
  useEffect(() => setZoom(1), [index]);

  const toggleFull = useCallback(() => {
    setFull((was) => {
      void setFullScreen(!was).catch((e) => toast.error(errorMessage(e)));
      return !was;
    });
  }, [toast]);
  const wasFull = useRef(false);
  wasFull.current = full;
  useEffect(
    () => () => {
      if (wasFull.current) void setFullScreen(false).catch(() => {});
    },
    [],
  );

  // The next slide comes once this one could be seen. A video plays to its end.
  const shown = !!file && (ready === file.id || away);
  useEffect(() => {
    if (!playing || !shown || covered) return;
    if (isVideo && !away && video.current) return;
    const t = setTimeout(() => step(1, true), SLIDE_MS);
    return () => clearTimeout(t);
  }, [playing, shown, covered, isVideo, away, step]);

  // The buttons get out of the way while nobody moves the mouse.
  const quietTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stir = useCallback(() => {
    setQuiet(false);
    clearTimeout(quietTimer.current);
    if (playing || full) quietTimer.current = setTimeout(() => setQuiet(true), QUIET_MS);
  }, [playing, full]);
  useEffect(() => {
    stir();
    return () => clearTimeout(quietTimer.current);
  }, [stir]);

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (covered) return;
    e.stopImmediatePropagation();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const onButton = (e.target as HTMLElement)?.matches?.("button:focus-visible");
    const did = () => {
      e.preventDefault();
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") stir();
    };
    switch (e.key) {
      case "ArrowRight":
      case "PageDown":
        did();
        return step(1);
      case "ArrowLeft":
      case "PageUp":
        did();
        return step(-1);
      case "Home":
        did();
        return onIndex(0);
      case "End":
        did();
        return onIndex(total - 1);
      case "Escape":
        did();
        if (e.repeat) return;
        return zoom > 1 ? setZoom(1) : onClose();
      case " ":
        if (onButton) return;
        did();
        if (e.repeat) return;
        if (isVideo && video.current) return void (video.current.paused ? video.current.play().catch(() => {}) : video.current.pause());
        return setPlaying((p) => !p);
      case "+":
      case "=":
        did();
        return setZoom((z) => Math.min(MAX_ZOOM, z * 1.5));
      case "-":
        did();
        return setZoom((z) => Math.max(1, z / 1.5));
      case "0":
        did();
        return setZoom(1);
      case "f":
      case "F11":
        did();
        return e.repeat ? undefined : toggleFull();
      case "Delete":
        did();
        setPlaying(false);
        return file && !away ? onDelete(file) : undefined;
      case "Tab": {
        const all = Array.from(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled), video") ?? []);
        const at = all.indexOf(document.activeElement as HTMLElement);
        stir();
        if (all.length && (at < 0 || at === (e.shiftKey ? 0 : all.length - 1))) {
          e.preventDefault();
          all[e.shiftKey ? all.length - 1 : 0].focus();
        }
      }
    }
  };
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  // Have the next picture ready.
  useEffect(() => {
    if (!next || next.offline || next.missing || next.kind === "video" || ready !== file?.id) return;
    const url = mediaUrl(next);
    if (url) new Image().src = url;
    else void loadPreview(next).catch(() => {});
  }, [next, ready, file?.id]);

  const facts = file && [
    takenAt(file.taken),
    file.width && file.height ? `${file.width.toLocaleString()} × ${file.height.toLocaleString()}` : null,
    formatBytes(file.size),
  ];
  const hide = quiet ? "opacity-0" : "";
  const button =
    "shrink-0 p-2 rounded-lg hover:bg-[#ffffff26] disabled:opacity-30 transition-colors cursor-pointer disabled:cursor-default";
  const arrow = `absolute z-10 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center bg-[#0009] hover:bg-[#333c] disabled:opacity-0 transition-opacity cursor-pointer ${hide}`;

  return (
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label={file ? `Looking at ${file.name}` : "Looking at a picture"}
      tabIndex={-1}
      className="page-enter fixed inset-0 z-[45] overflow-hidden select-none"
      style={{ backgroundColor: "#0b0b0d", color: "#f4f4f5", outline: "none", cursor: quiet ? "none" : undefined }}
      onMouseMove={stir}
      inert={covered}
    >
      {file ? (
        <Stage
          key={file.id}
          file={file}
          zoom={zoom}
          onZoom={setZoom}
          video={video}
          loop={!playing}
          onReady={() => setReady(file.id)}
          onEnded={() => playing && step(1, true)}
          onOutside={() => Date.now() - openedAt.current > 350 && !playing && onClose()}
        />
      ) : (
        <div className="late absolute inset-0 flex items-center justify-center">
          <Loader2 className="w-7 h-7 animate-spin opacity-60" />
        </div>
      )}

      <div className={`absolute inset-x-0 top-0 z-10 flex items-center gap-1 px-3 py-2 transition-opacity ${hide}`} style={{ background: "linear-gradient(#000b, #0000)" }}>
        <div className="min-w-0 flex-1 px-1">
          <h2 className="text-sm font-semibold truncate" title={file?.absPath || file?.name}>
            {file?.name ?? "…"}
          </h2>
          <p className="text-[12px] opacity-75 tabular-nums truncate">{facts?.filter(Boolean).join(" · ")}</p>
        </div>
        <span className="shrink-0 px-2 text-[12px] opacity-75 tabular-nums">
          {(index + 1).toLocaleString()} of {total.toLocaleString()}
        </span>
        <button type="button" aria-label="Close" title="Close (Esc)" onClick={onClose} className={button}>
          <X className="w-5 h-5" />
        </button>
      </div>

      {total > 1 && (
        <>
          <button type="button" aria-label="Previous" title="Previous (←)" disabled={index === 0} onClick={() => step(-1)} className={`${arrow} left-3`}>
            <ChevronLeft className="w-6 h-6" />
          </button>
          <button type="button" aria-label="Next" title="Next (→)" disabled={index === total - 1} onClick={() => step(1)} className={`${arrow} right-3`}>
            <ChevronRight className="w-6 h-6" />
          </button>
        </>
      )}

      {/* A video has its own controls at the bottom. */}
      <div
        className={`absolute z-10 left-1/2 -translate-x-1/2 flex items-center gap-0.5 p-1 rounded-xl transition-opacity ${hide} ${
          isVideo && !away ? "top-14" : "bottom-3"
        }`}
        style={{ backgroundColor: "#000a" }}
      >
        {total > 1 && (
          <button
            type="button"
            aria-pressed={playing}
            aria-label={playing ? "Stop the slideshow" : "Start a slideshow"}
            title={playing ? "Stop the slideshow (Space)" : "Slideshow (Space)"}
            onClick={() => setPlaying((p) => !p)}
            className={button}
          >
            {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
          </button>
        )}
        {!isVideo && (
          <>
            <button type="button" aria-label="Smaller" title="Smaller (-)" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z / 1.5))} className={button}>
              <ZoomOut className="w-5 h-5" />
            </button>
            <button type="button" aria-label="Larger" title="Larger (+, or the mouse wheel)" disabled={!file || zoom >= MAX_ZOOM} onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z * 1.5))} className={button}>
              <ZoomIn className="w-5 h-5" />
            </button>
          </>
        )}
        <button type="button" aria-label={full ? "Leave full screen" : "Full screen"} title="Full screen (F)" onClick={toggleFull} className={button}>
          {full ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}
        </button>
        <button type="button" aria-label="Open with its app" title="Open with its app" disabled={!file || away} onClick={() => file && void openFile(file.id)} className={button}>
          <ExternalLink className="w-5 h-5" />
        </button>
        <button type="button" aria-label="Show in folder" title="Show in folder" disabled={!file || away} onClick={() => file && void revealFile(file.id)} className={button}>
          <FolderOpen className="w-5 h-5" />
        </button>
        <button type="button" aria-label="Move to trash" title="Move to trash (Del)" disabled={!file || away} onClick={() => file && onDelete(file)} className={button}>
          <Trash2 className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
};

/** One picture or video: the file itself, else a drawn preview, else its small picture. */
const Stage: React.FC<{
  file: GalleryFile;
  zoom: number;
  onZoom: (z: number) => void;
  video: React.RefObject<HTMLVideoElement | null>;
  loop: boolean;
  onReady: () => void;
  onEnded: () => void;
  onOutside: () => void;
}> = ({ file, zoom, onZoom, video, loop, onReady, onEnded, onOutside }) => {
  const away = file.offline || file.missing;
  const direct = away ? null : mediaUrl(file);
  const thumb = useThumb(file);
  const [how, setHow] = useState<"file" | "fetched" | "preview" | "small">(away ? "small" : direct ? "file" : "preview");
  const [drawn, setDrawn] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const plays = canPlay(file.name) && (how === "file" || how === "fetched");
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    if (how !== "preview") return;
    let on = true;
    loadPreview(file).then(
      (p) => on && (p.image ? setDrawn(p.image) : setHow("small")),
      () => on && setHow("small"),
    );
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [how, file.id]);

  // Some web views on Linux can't stream a video from the app, but play it from memory.
  useEffect(() => {
    if (how !== "fetched" || !direct) return;
    let url: string | null = null;
    let on = true;
    fetch(direct)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        if (!on) return;
        url = URL.createObjectURL(b);
        setDrawn(url);
      })
      .catch(() => on && setHow("preview"));
    return () => {
      on = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [how, direct]);

  useEffect(() => {
    if (how === "small") ready.current();
  }, [how]);

  const failed = () => {
    setLoaded(false);
    setDrawn(null);
    setHow((h) =>
      h === "file" && canPlay(file.name) && file.size <= MAX_FETCH ? "fetched" : h === "file" || h === "fetched" ? "preview" : "small",
    );
  };
  const src = how === "file" ? direct : how === "small" ? null : drawn;

  // Zoom towards the mouse, and move around by dragging.
  const frame = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const last = useRef(zoom);
  const point = useRef({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const within = (p: { x: number; y: number }, z: number) => {
    const r = frame.current?.getBoundingClientRect();
    const mx = ((r?.width ?? 0) * (z - 1)) / 2;
    const my = ((r?.height ?? 0) * (z - 1)) / 2;
    return { x: Math.max(-mx, Math.min(mx, p.x)), y: Math.max(-my, Math.min(my, p.y)) };
  };
  useLayoutEffect(() => {
    if (last.current === zoom) return;
    const by = zoom / last.current;
    last.current = zoom;
    const at = point.current;
    point.current = { x: 0, y: 0 };
    setPan((p) => (zoom === 1 ? { x: 0, y: 0 } : within({ x: at.x - (at.x - p.x) * by, y: at.y - (at.y - p.y) * by }, zoom)));
  }, [zoom]);
  const fromMiddle = (e: { clientX: number; clientY: number }) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };
  const canZoom = !plays && !!(src || thumb);

  const Icon = getKindIcon(file.kind);
  const picture = "max-w-full max-h-full object-contain";
  return (
    <div
      ref={frame}
      className="absolute inset-0 flex items-center justify-center"
      style={{ cursor: zoom > 1 ? "grab" : undefined, touchAction: "none" }}
      onWheel={(e) => {
        if (!canZoom || !e.deltaY) return;
        const z = Math.max(1, Math.min(MAX_ZOOM, zoom * Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * 0.0022)));
        point.current = fromMiddle(e);
        onZoom(z < 1.02 ? 1 : z);
      }}
      onDoubleClick={(e) => {
        if (!canZoom || e.target === e.currentTarget) return;
        point.current = fromMiddle(e);
        onZoom(zoom > 1 ? 1 : 2.5);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || plays) return;
        drag.current = { x: e.clientX, y: e.clientY, moved: false };
        if (zoom > 1) e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || zoom <= 1) return;
        const [dx, dy] = [e.clientX - d.x, e.clientY - d.y];
        drag.current = { x: e.clientX, y: e.clientY, moved: true };
        setPan((p) => within({ x: p.x + dx, y: p.y + dy }, zoom));
      }}
      onPointerUp={() => {
        // Kept until the click that follows was looked at.
        setTimeout(() => (drag.current = null));
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && zoom === 1 && !drag.current?.moved) onOutside();
      }}
    >
      {/* The small picture right away, underneath until the real one is there. */}
      {thumb && !loaded && how !== "small" && (
        <img src={thumb} alt="" draggable={false} className="pointer-events-none absolute w-full h-full object-contain opacity-70" />
      )}
      {src && plays ? (
        <video
          ref={video}
          src={src}
          controls
          autoPlay
          loop={loop}
          onLoadedData={() => {
            setLoaded(true);
            onReady();
          }}
          onEnded={onEnded}
          onError={failed}
          className="relative w-full h-full object-contain"
          style={{ outline: "none" }}
        />
      ) : src ? (
        <img
          src={src}
          alt={file.name}
          draggable={false}
          decoding="async"
          onLoad={() => {
            setLoaded(true);
            onReady();
          }}
          onError={failed}
          className={`relative ${picture}`}
          style={{
            transform: zoom > 1 || pan.x || pan.y ? `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` : undefined,
            opacity: loaded ? 1 : 0,
            // Clear parts on white, as on paper.
            backgroundColor: loaded ? "#fff" : undefined,
          }}
        />
      ) : how === "small" ? (
        <div className="relative flex flex-col items-center gap-3 text-center px-6">
          {thumb ? <img src={thumb} alt={file.name} draggable={false} className="rounded-lg max-h-[60vh]" /> : <Icon className="w-16 h-16 opacity-50" />}
          <p className="text-xs opacity-80" role="status">
            {file.missing
              ? "This file is not where it was."
              : file.offline
                ? "Plug in its drive to see it large."
                : "Arkiv can't show this one large. Open it with its app."}
          </p>
          {!away && (
            <button
              type="button"
              onClick={() => void openFile(file.id)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-emerald-600 hover:bg-emerald-500 cursor-pointer"
              style={{ color: "#fff" }}
            >
              <ExternalLink className="w-4 h-4" /> Open
            </button>
          )}
        </div>
      ) : (
        !thumb && <Loader2 className="late w-7 h-7 animate-spin opacity-60" />
      )}
    </div>
  );
};
