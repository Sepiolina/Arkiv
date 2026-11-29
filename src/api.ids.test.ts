import { describe, expect, it } from "vitest";
import { addRoot, getStoredFiles, mergeDiscoveredFiles, mountDrive, nextId, saveStoredFiles } from "./api";
import type { FileRow } from "./types";

const found = (relPath: string): FileRow => ({
  id: 0,
  volumeId: 1,
  relPath,
  parentPath: "",
  name: relPath,
  ext: null,
  size: 1,
  mtimeNs: 0,
  kind: "other",
  hasThumb: false,
  missing: false,
  offline: false,
});

describe("browser-mode ids", () => {
  it("nextId goes past every id and survives very large lists", () => {
    expect(nextId([])).toBe(1);
    expect(nextId([{ id: 4 }, { id: 9 }, { id: 2 }])).toBe(10);
    // Math.max(...ids) throws RangeError on lists this long.
    const big = Array.from({ length: 300_000 }, (_, i) => ({ id: i + 1 }));
    expect(nextId(big)).toBe(300_001);
  });

  it("gives every discovered file a unique id and skips known paths", () => {
    saveStoredFiles([{ ...found("a.txt"), id: 7 }]);
    const added = mergeDiscoveredFiles(
      Array.from({ length: 5_000 }, (_, i) => found(`f${i}.txt`)).concat([found("a.txt"), found("f1.txt")]),
    );
    expect(added).toBe(5_000);
    const files = getStoredFiles();
    expect(files.length).toBe(5_001);
    expect(new Set(files.map((f) => f.id)).size).toBe(files.length);
    expect(Math.min(...files.filter((f) => f.relPath !== "a.txt").map((f) => f.id))).toBe(8);
  });

  it("drives and roots created in the same millisecond get distinct ids", async () => {
    const d = await Promise.all([mountDrive("/a", "A"), mountDrive("/b", "B"), mountDrive("/c", "C")]);
    expect(new Set(d.map((x) => x.id)).size).toBe(3);
    const r = await Promise.all([addRoot("x"), addRoot("y"), addRoot("z")]);
    expect(new Set(r.map((x) => x.id)).size).toBe(3);
  });
});
