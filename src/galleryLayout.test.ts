import { describe, expect, it } from "vitest";
import { GAP, HEADER, layOut, sectionAt, step, topOf, visible } from "./galleryLayout";

const months = [
  { year: 2025, month: 3, count: 7 },
  { year: 2025, month: 1, count: 1 },
  { year: 2024, month: 12, count: 10 },
];
// Four squares of 100 in a row.
const l = layOut(months, 4 * 100 + 3 * GAP, 100);

describe("gallery layout", () => {
  it("puts months below each other without gaps or overlaps", () => {
    expect([l.cols, l.tile]).toEqual([4, 100]);
    expect(l.sections.map((s) => s.start)).toEqual([0, 7, 8]);
    for (let i = 1; i < l.sections.length; i++) expect(l.sections[i].y).toBe(l.sections[i - 1].y + l.sections[i - 1].height);
    expect(l.height).toBe(l.sections[2].y + l.sections[2].height);
    expect(topOf(l, 5)).toBe(HEADER + 104);
    expect(topOf(l, 8)).toBe(l.sections[2].y + HEADER);
    expect(sectionAt(l, l.sections[1].y)).toBe(1);
    expect(layOut([], 400, 100).height).toBe(0);
  });

  it("draws every file on screen, and only a few more, wherever one scrolls", () => {
    const many = layOut(Array.from({ length: 300 }, (_, i) => ({ year: 2026 - Math.floor(i / 12), month: 12 - (i % 12), count: (i * 37) % 700 + 1 })), 1200, 150);
    const total = many.sections.reduce((n, s) => n + s.count, 0);
    for (let top = 0; top < many.height; top += 9137) {
      const drawn = new Set<number>();
      for (const v of visible(many, top, top + 800)) for (let i = v.from; i < v.to; i++) drawn.add(i);
      expect(drawn.size).toBeLessThan(80);
      for (let i = 0; i < total; i += 97) {
        const y = topOf(many, i);
        if (y < top + 800 && y + many.tile > top) expect(drawn.has(i), `file ${i} at ${top}`).toBe(true);
      }
    }
  });

  it("walks with the arrow keys, also from month to month", () => {
    const go = (i: number, key: string) => step(l, i, key, 18);
    expect(go(1, "ArrowDown")).toBe(5);
    expect(go(3, "ArrowDown")).toBe(6); // the last row is shorter
    expect(go(5, "ArrowDown")).toBe(7);
    expect(go(7, "ArrowDown")).toBe(8);
    expect(go(17, "ArrowDown")).toBe(17);
    expect(go(9, "ArrowUp")).toBe(7);
    expect(go(7, "ArrowUp")).toBe(4);
    expect(go(2, "ArrowUp")).toBe(2);
    expect([go(0, "ArrowLeft"), go(17, "ArrowRight"), go(9, "Home"), go(0, "End")]).toEqual([0, 17, 0, 17]);
  });
});
