import { describe, expect, it } from "vitest";
import { getStats, saveStoredFiles, search } from "./api";
import type { FileRow, Kind } from "./types";

const f = (id: number, kind: Kind | null, size: number): FileRow => ({
  id,
  volumeId: 1,
  relPath: `x/f${id}`,
  parentPath: "x",
  name: `f${id}`,
  ext: null,
  size,
  mtimeNs: 0,
  kind: kind as Kind,
  hasThumb: false,
  missing: false,
  offline: false,
});

describe("browser preview data", () => {
  it("stats count every kind, including PDFs and files without a kind", async () => {
    saveStoredFiles([f(1, "pdf", 10), f(2, "pdf", 20), f(3, "image", 5), f(4, null, 1), f(5, "other", 2)]);
    const s = await getStats();
    const by = Object.fromEntries(s.byKind.map((k) => [k.kind, [k.count, k.bytes]]));
    expect(by.pdf).toEqual([2, 30]);
    expect(by.image).toEqual([1, 5]);
    expect(by.other).toEqual([2, 3]);
    expect(s.byKind.reduce((n, k) => n + k.count, 0)).toBe(s.totalFiles);
  });

  it("search reports how many files matched", async () => {
    saveStoredFiles([f(1, "pdf", 10), f(2, "pdf", 20), f(3, "image", 5)]);
    const filters = { kind: "pdf" as const, ext: null, minSize: null, maxSize: null, modifiedAfter: null, tagId: null, volumeId: null };
    const page = await search("", filters, "name", null);
    expect(page.rows).toHaveLength(2);
    expect(page.total).toBe(2);
    expect(page.totalBytes).toBe(30);
  });
});
