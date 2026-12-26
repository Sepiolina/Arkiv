import type { GalleryMonth } from "./types";

export const GAP = 4;
export const HEADER = 40;
/** Space under each month. */
const AFTER = 16;

export interface Section extends GalleryMonth {
  /** From the top of the list. */
  y: number;
  height: number;
  /** Place of its first file among all files. */
  start: number;
}

export interface Layout {
  cols: number;
  /** Side of one square. */
  tile: number;
  sections: Section[];
  height: number;
}

/** Where everything goes. Exact for any number of files, because all squares are the same size. */
export const layOut = (months: GalleryMonth[], width: number, size: number): Layout => {
  const cols = Math.max(2, Math.floor((width + GAP) / (size + GAP)));
  const tile = Math.max(40, (width - GAP * (cols - 1)) / cols);
  let y = 0;
  let start = 0;
  const sections = months.map((m) => {
    const height = HEADER + Math.ceil(m.count / cols) * (tile + GAP) - GAP + AFTER;
    const s = { ...m, y, height, start };
    y += height;
    start += m.count;
    return s;
  });
  return { cols, tile, sections, height: y };
};

/** The month that covers this height, or this file. */
const find = (sections: Section[], before: (s: Section) => boolean) => {
  let lo = 0;
  let hi = sections.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (before(sections[mid])) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};
export const sectionAt = (l: Layout, y: number) => find(l.sections, (s) => s.y <= y);

/** Top of the row that holds file number `i`. */
export const topOf = (l: Layout, i: number) => {
  const s = l.sections[find(l.sections, (x) => x.start <= i)];
  return s ? s.y + HEADER + Math.floor((i - s.start) / l.cols) * (l.tile + GAP) : 0;
};

export interface Visible {
  section: Section;
  /** First and last file (not included) to draw, among all files. */
  from: number;
  to: number;
}

/** What to draw between two heights. */
export const visible = (l: Layout, top: number, bottom: number): Visible[] => {
  const out: Visible[] = [];
  const row = l.tile + GAP;
  for (let i = sectionAt(l, top); i < l.sections.length; i++) {
    const section = l.sections[i];
    if (section.y > bottom) break;
    const inside = section.y + HEADER;
    const first = Math.max(0, Math.floor((top - inside) / row));
    const last = Math.max(0, Math.ceil((bottom - inside) / row));
    const from = section.start + Math.min(section.count, first * l.cols);
    const to = section.start + Math.min(section.count, last * l.cols);
    out.push({ section, from, to });
  }
  return out;
};

/** File number after pressing an arrow key. Up and down go through months, too. */
export const step = (l: Layout, i: number, key: string, total: number): number => {
  const at = l.sections.findIndex((s) => i >= s.start && i < s.start + s.count);
  const s = l.sections[at];
  if (!s) return Math.max(0, Math.min(total - 1, i));
  const col = (i - s.start) % l.cols;
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, i - 1);
    case "ArrowRight":
      return Math.min(total - 1, i + 1);
    case "ArrowDown": {
      const below = i + l.cols;
      const end = s.start + s.count;
      if (below < end) return below;
      // A shorter last row, then the next month.
      if (Math.floor((i - s.start) / l.cols) < Math.floor((s.count - 1) / l.cols)) return end - 1;
      const n = l.sections[at + 1];
      return n ? n.start + Math.min(col, n.count - 1) : i;
    }
    case "ArrowUp": {
      if (i - l.cols >= s.start) return i - l.cols;
      const p = l.sections[at - 1];
      if (!p) return i;
      const lastRow = Math.floor((p.count - 1) / l.cols) * l.cols;
      return p.start + Math.min(lastRow + col, p.count - 1);
    }
    case "Home":
      return 0;
    case "End":
      return total - 1;
    default:
      return i;
  }
};

export const monthName = (m: { year: number; month: number }) =>
  new Date(Date.UTC(m.year, m.month - 1, 1)).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });

/** `taken` is what the clock on the wall said, so it is shown without shifting it. */
export const takenAt = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
