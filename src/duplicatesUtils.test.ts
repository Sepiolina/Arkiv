import { describe, expect, it } from "vitest";
import {
  buildGroupSearchText,
  computeDuplicateFolders,
  folderOf,
  pickKeeper,
  pruneTrashedFromGroups,
  selectByStrategy,
  selectInFolder,
  selectKeepOnly,
} from "./duplicatesUtils";
import type { DupGroup, FileRow } from "./types";

const makeFile = (
  id: number,
  name: string,
  parentPath: string,
  mtimeNs: number,
  size = 1000,
  kind: FileRow["kind"] = "doc"
): FileRow => {
  const cleanParent = parentPath.replace(/^\/+|\/+$/g, "");
  const relPath = cleanParent ? `${cleanParent}/${name}` : name;
  return {
    id,
    volumeId: 1,
    relPath,
    parentPath: cleanParent || "/",
    name,
    ext: name.includes(".") ? name.split(".").pop() || null : null,
    size,
    mtimeNs,
    kind,
    hasThumb: false,
    missing: false,
    offline: false,
  };
};

const makeGroup = (hash: string, size: number, files: FileRow[]): DupGroup => ({
  hash,
  size,
  count: files.length,
  wasted: size * Math.max(0, files.length - 1),
  files,
});

describe("duplicatesUtils", () => {
  it("normalizes folder paths consistently", () => {
    expect(folderOf(makeFile(1, "a.txt", "", 1))).toBe("/");
    expect(folderOf(makeFile(2, "b.txt", "Photos/2025/", 1))).toBe("/Photos/2025");
    expect(folderOf(makeFile(3, "c.txt", "Work\\Docs", 1))).toBe("/Work/Docs");
  });

  it("picks keepers for every strategy deterministically", () => {
    const fOldDeep = makeFile(1, "a.jpg", "Archive/2020/Trip", 100);
    const fNewShort = makeFile(2, "a.jpg", "Inbox", 500);
    const fMid = makeFile(3, "a.jpg", "Photos/2022", 300);
    const files = [fOldDeep, fNewShort, fMid];

    expect(pickKeeper(files, "oldest").id).toBe(1);
    expect(pickKeeper(files, "newest").id).toBe(2);
    expect(pickKeeper(files, "shortestPath").id).toBe(2);
    expect(pickKeeper(files, "longestPath").id).toBe(1);
  });

  it("selectByStrategy selects all copies except the keeper per group", () => {
    const g1 = makeGroup("h1", 100, [
      makeFile(1, "a.txt", "A", 100),
      makeFile(2, "a.txt", "B", 200),
      makeFile(3, "a.txt", "C", 300),
    ]);
    const g2 = makeGroup("h2", 50, [
      makeFile(4, "b.txt", "X", 400),
      makeFile(5, "b.txt", "Deep/Nested/Y", 150),
    ]);

    expect([...selectByStrategy([g1, g2], "oldest")].sort()).toEqual([2, 3, 4]);
    expect([...selectByStrategy([g1, g2], "newest")].sort()).toEqual([1, 2, 5]);
    expect([...selectByStrategy([g1, g2], "shortestPath")].sort()).toEqual([2, 3, 5]);
    expect([...selectByStrategy([g1, g2], "longestPath")].sort()).toEqual([2, 3, 4]);
  });

  it("selectKeepOnly keeps the chosen file and selects all siblings without touching other groups", () => {
    const g1 = makeGroup("h1", 100, [
      makeFile(1, "a.txt", "A", 100),
      makeFile(2, "a.txt", "B", 200),
      makeFile(3, "a.txt", "C", 300),
    ]);
    const initial = new Set([1, 99]);
    const next = selectKeepOnly(g1, 2, initial);
    expect(next.has(99)).toBe(true);
    expect(next.has(2)).toBe(false);
    expect(next.has(1)).toBe(true);
    expect(next.has(3)).toBe(true);
  });

  it("selectInFolder never selects every copy of a group", () => {
    // Group 1: all copies live inside /Downloads
    const g1 = makeGroup("h1", 100, [
      makeFile(1, "x.zip", "Downloads", 100),
      makeFile(2, "x (1).zip", "Downloads", 200),
    ]);
    // Group 2: one copy in /Downloads, one in /Backup
    const g2 = makeGroup("h2", 200, [
      makeFile(3, "y.pdf", "Downloads", 100),
      makeFile(4, "y.pdf", "Backup", 300),
    ]);

    // Selecting /Downloads keeps oldest copy (1) in g1, and selects copy (3) in g2.
    const sel = selectInFolder([g1, g2], "/Downloads", new Set());
    expect([...sel].sort()).toEqual([2, 3]);

    // Now if user tries to select /Backup while 3 is already selected, 4 must stay kept.
    const sel2 = selectInFolder([g1, g2], "/Backup", sel);
    expect(sel2.has(3)).toBe(true);
    expect(sel2.has(4)).toBe(false);
  });

  it("pruneTrashedFromGroups updates counts/wasted and drops singletons", () => {
    const g1 = makeGroup("h1", 100, [
      makeFile(1, "a.txt", "A", 100),
      makeFile(2, "a.txt", "B", 200),
    ]);
    const g2 = makeGroup("h2", 500, [
      makeFile(3, "b.mp4", "A", 100),
      makeFile(4, "b.mp4", "B", 200),
      makeFile(5, "b.mp4", "C", 300),
    ]);

    const next = pruneTrashedFromGroups([g1, g2], new Set([2, 4]));
    expect(next).toHaveLength(1);
    expect(next[0].hash).toBe("h2");
    expect(next[0].count).toBe(2);
    expect(next[0].wasted).toBe(500);
    expect(next[0].files.map((f) => f.id)).toEqual([3, 5]);
  });

  it("computeDuplicateFolders counts only removable copies and sorts by bytes", () => {
    const g1 = makeGroup("h1", 1000, [
      makeFile(1, "big.bin", "Downloads", 100),
      makeFile(2, "big-copy.bin", "Downloads", 200),
    ]);
    const g2 = makeGroup("h2", 300, [
      makeFile(3, "doc.pdf", "Work", 100),
      makeFile(4, "doc.pdf", "Temp", 200),
    ]);
    const summary = computeDuplicateFolders([g1, g2]);
    expect(summary).toEqual([
      { folder: "/Downloads", removableFiles: 1, removableBytes: 1000 },
      { folder: "/Temp", removableFiles: 1, removableBytes: 300 },
      { folder: "/Work", removableFiles: 1, removableBytes: 300 },
    ]);
  });

  it("buildGroupSearchText includes name, path, ext, and hash prefix", () => {
    const g = makeGroup("abcdef1234567890", 100, [makeFile(1, "Report.PDF", "Docs/2025", 100)]);
    const text = buildGroupSearchText(g);
    expect(text).toContain("report.pdf");
    expect(text).toContain("docs/2025/report.pdf");
    expect(text).toContain("pdf");
    expect(text).toContain("abcdef123456");
  });
});
