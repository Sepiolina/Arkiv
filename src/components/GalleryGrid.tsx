import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, Play, Unplug } from "lucide-react";
import { GAP, HEADER, layOut, monthName, sectionAt, step, topOf, visible } from "../galleryLayout";
import { mediaUrl } from "../media";
import { canAnimate } from "../platform";
import type { GalleryFile, GalleryIndex } from "../types";
import { FileThumb } from "./FileThumb";
import { Skeleton } from "./Skeleton";

export interface GalleryGridHandle {
  /** Bring this file on screen. */
  show: (index: number) => void;
}

/** All pictures as squares, month by month. Draws only what is on screen. */
export const GalleryGrid = React.forwardRef<
  GalleryGridHandle,
  {
    index: GalleryIndex;
    size: number;
    file: (id: number) => GalleryFile | undefined;
    /** These are on screen: get them ready. */
    onNeed: (ids: number[]) => void;
    chosen: ReadonlySet<number>;
    onOpen: (at: number) => void;
    /** With `range`: everything from the last one chosen up to here. */
    onChoose: (at: number, range: boolean) => void;
    onChooseMonth: (from: number, count: number, on: boolean) => void;
    onMenu: (file: GalleryFile, e: React.MouseEvent) => void;
  }
>(({ index, size, file, onNeed, chosen, onOpen, onChoose, onChooseMonth, onMenu }, ref) => {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [top, setTop] = useState(0);
  const [at, setAt] = useState(0);

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      if (el.clientWidth) setView((v) => (v.width === el.clientWidth && v.height === el.clientHeight ? v : { width: el.clientWidth, height: el.clientHeight }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(measure);
    o.observe(el);
    return () => o.disconnect();
  }, []);

  const width = (view.width || 900) - 32;
  const height = view.height || 700;
  const layout = useMemo(() => layOut(index.months, width, size), [index.months, width, size]);

  // Whatever changes (window, size of the squares, new photos): the same picture stays on top.
  const anchor = useRef<{ id: number; off: number } | null>(null);
  const note = useCallback(
    (y: number) => {
      const row = visible(layout, y, y + 1)[0];
      const i = row ? Math.min(row.from, index.ids.length - 1) : -1;
      anchor.current = y > 60 && i >= 0 ? { id: index.ids[i], off: y - topOf(layout, i) } : null;
    },
    [layout, index.ids],
  );
  const drawn = useRef(layout);
  useLayoutEffect(() => {
    if (drawn.current === layout) return;
    drawn.current = layout;
    const a = anchor.current;
    const i = a ? index.ids.indexOf(a.id) : -1;
    const el = box.current!;
    if (a && i >= 0) el.scrollTop = topOf(layout, i) + a.off;
    setTop(el.scrollTop);
  }, [layout, index.ids]);

  const show = useCallback(
    (i: number) => {
      const el = box.current!;
      const y = topOf(layout, i);
      const h = el.clientHeight || height;
      if (y - HEADER < el.scrollTop) el.scrollTop = Math.max(0, y - HEADER - GAP);
      else if (y + layout.tile > el.scrollTop + h) el.scrollTop = y + layout.tile - h + 12;
      setAt(i);
    },
    [layout, height],
  );
  useImperativeHandle(ref, () => ({ show }), [show]);

  const parts = visible(layout, top - height * 0.6, top + height * 1.6);
  const need = parts.flatMap((p) => index.ids.slice(p.from, p.to));
  const needKey = `${need[0]}-${need[need.length - 1]}-${need.length}`;
  useEffect(() => {
    onNeed(need);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needKey, index, onNeed]);

  const total = index.ids.length;
  const focus = Math.min(at, total - 1);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!/^(Arrow|Home$|End$)/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!(e.target as HTMLElement).closest("[data-tile]") && e.target !== box.current) return;
    e.preventDefault();
    const to = step(layout, focus, e.key, total);
    show(to);
    if (e.shiftKey) onChoose(to, true);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-tile="${to}"]`)?.focus({ preventScroll: true }));
  };

  // Years to jump to, for long lists.
  const years = useMemo(() => {
    const out: { year: number; y: number }[] = [];
    for (const s of layout.sections) if (out[out.length - 1]?.year !== s.year) out.push({ year: s.year, y: s.y });
    return out;
  }, [layout]);
  const yearNow = layout.sections[sectionAt(layout, top + 8)]?.year;

  return (
    <div className="relative flex-1 min-h-0 flex">
      <div
        ref={box}
        onScroll={(e) => {
          const y = e.currentTarget.scrollTop;
          note(y);
          setTop(y);
        }}
        onKeyDown={onKeyDown}
        className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-4"
        style={{ overflowAnchor: "none" }}
        data-gallery-scroll
      >
        <div className="relative" style={{ height: layout.height }}>
          {parts.map(({ section: s, from, to }) => {
            const all = chosen.size > 0 && index.ids.slice(s.start, s.start + s.count).every((id) => chosen.has(id));
            return (
              <section key={`${s.year}-${s.month}`} aria-label={monthName(s)} className="absolute inset-x-0" style={{ top: s.y, height: s.height }}>
                <div className="group/month sticky top-0 z-10 flex items-center gap-2 bg-neutral-950" style={{ height: HEADER }}>
                  <h2 className="text-[13px] font-semibold text-neutral-100">{monthName(s)}</h2>
                  <span className="text-[12px] text-neutral-500 tabular-nums">{s.count.toLocaleString()}</span>
                  <button
                    type="button"
                    onClick={() => onChooseMonth(s.start, s.count, !all)}
                    className={`text-[12px] text-neutral-400 hover:text-emerald-400 cursor-pointer transition-opacity focus-visible:opacity-100 ${
                      chosen.size ? "" : "opacity-0 group-hover/month:opacity-100"
                    }`}
                  >
                    {all ? "Choose none" : "Choose all"}
                  </button>
                </div>
                {index.ids.slice(from, to).map((id, n) => {
                  const i = from + n;
                  const inside = i - s.start;
                  return (
                    <Tile
                      key={id}
                      at={i}
                      file={file(id)}
                      chosen={chosen.has(id)}
                      choosing={chosen.size > 0}
                      focusable={i === focus}
                      style={{
                        left: (inside % layout.cols) * (layout.tile + GAP),
                        top: HEADER + Math.floor(inside / layout.cols) * (layout.tile + GAP),
                        width: layout.tile,
                        height: layout.tile,
                      }}
                      onOpen={onOpen}
                      onChoose={onChoose}
                      onFocus={setAt}
                      onMenu={onMenu}
                    />
                  );
                })}
              </section>
            );
          })}
        </div>
      </div>
      {years.length > 1 && layout.height > height * 2 && (
        <nav aria-label="Years" className="hidden sm:flex flex-col gap-0.5 w-14 shrink-0 py-2 pr-2 overflow-y-auto">
          {years.map((y) => (
            <button
              key={y.year}
              type="button"
              aria-current={y.year === yearNow ? "true" : undefined}
              onClick={() => (box.current!.scrollTop = y.y)}
              className={`py-1 rounded-md text-[12px] tabular-nums cursor-pointer transition-colors ${
                y.year === yearNow ? "bg-neutral-800 text-emerald-300 font-semibold" : "text-neutral-400 hover:text-neutral-100 hover:bg-neutral-900"
              }`}
            >
              {y.year}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
});
GalleryGrid.displayName = "GalleryGrid";

interface TileProps {
  at: number;
  file: GalleryFile | undefined;
  chosen: boolean;
  /** Something is chosen already: a click chooses, too. */
  choosing: boolean;
  focusable: boolean;
  style: React.CSSProperties;
  onOpen: (at: number) => void;
  onChoose: (at: number, range: boolean) => void;
  onFocus: (at: number) => void;
  onMenu: (file: GalleryFile, e: React.MouseEvent) => void;
}

const Tile = React.memo<TileProps>(
  ({ at, file, chosen, choosing, focusable, style, onOpen, onChoose, onFocus, onMenu }) => {
    const [moves, setMoves] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);
    const url = file?.moving && !file.offline ? mediaUrl(file) : null;
    const video = file?.kind === "video";
    return (
      <div
        className="group absolute rounded-md overflow-hidden bg-neutral-900"
        style={style}
        onContextMenu={(e) => {
          e.preventDefault();
          if (file) onMenu(file, e);
        }}
        onMouseEnter={() => {
          if (url && canAnimate()) timer.current = setTimeout(() => setMoves(true), 200);
        }}
        onMouseLeave={() => {
          clearTimeout(timer.current);
          setMoves(false);
        }}
      >
        <button
          type="button"
          data-tile={at}
          tabIndex={focusable ? 0 : -1}
          aria-label={file?.name ?? "Loading"}
          title={file?.name}
          onFocus={() => onFocus(at)}
          onClick={(e) => {
            if (e.shiftKey) onChoose(at, true);
            else if (choosing || e.ctrlKey || e.metaKey) onChoose(at, false);
            else onOpen(at);
          }}
          className={`block w-full h-full cursor-pointer transition-transform ${chosen ? "scale-[0.88]" : ""}`}
          style={{ outlineOffset: -3 }}
        >
          {file ? (
            <FileThumb
              file={file}
              className={`w-full h-full ${chosen ? "rounded-md" : ""}`}
              iconClassName="w-8 h-8 text-neutral-500"
              emptyClassName="bg-neutral-900"
            />
          ) : (
            <Skeleton className="w-full h-full" />
          )}
          {moves && url && <img src={url} alt="" draggable={false} className="absolute inset-0 w-full h-full object-cover" />}
        </button>
        {file && (video || file.moving || file.offline) && (
          <span
            className="pointer-events-none absolute right-1.5 bottom-1.5 flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold"
            style={{ backgroundColor: "#000a", color: "#fff" }}
          >
            {file.offline && <Unplug className="w-3 h-3" aria-label="Drive not plugged in" />}
            {video ? <Play className="w-3 h-3 fill-current" aria-label="Video" /> : file.moving ? (/gif$/i.test(file.ext ?? "") ? "GIF" : "Animated") : null}
          </span>
        )}
        <button
          type="button"
          role="checkbox"
          aria-checked={chosen}
          aria-label={`Choose ${file?.name ?? "this one"}`}
          tabIndex={-1}
          onClick={(e) => onChoose(at, e.shiftKey)}
          className={`absolute left-0 top-0 p-1.5 cursor-pointer transition-opacity ${chosen || choosing ? "" : "opacity-0 group-hover:opacity-100"}`}
        >
          <span
            className={`w-5 h-5 rounded-full flex items-center justify-center border-2 ${chosen ? "bg-emerald-600 border-emerald-600" : ""}`}
            style={chosen ? { color: "#fff" } : { borderColor: "#fff", backgroundColor: "#0006" }}
          >
            {chosen && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
          </span>
        </button>
      </div>
    );
  },
  (a, b) =>
    a.at === b.at &&
    a.file === b.file &&
    a.chosen === b.chosen &&
    a.choosing === b.choosing &&
    a.focusable === b.focusable &&
    a.style.left === b.style.left &&
    a.style.top === b.style.top &&
    a.style.width === b.style.width &&
    a.onOpen === b.onOpen &&
    a.onChoose === b.onChoose &&
    a.onMenu === b.onMenu,
);
Tile.displayName = "Tile";
