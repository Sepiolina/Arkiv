import { describe, expect, it } from "vitest";
import {
  buildFolderBreakdown,
  buildGroupSearchText,
  classifyGroupLocation,
  computeDuplicateFolders,
  computeFolderCleanupStats,
  computePathHighlights,
  computeVolumeSummaries,
  findTagTransferCandidates,
  folderOf,
  isCopyLikeName,
  leaveOutSystemFiles,
  pickExtras,
  pickKeeper,
  pruneTrashedFromGroups,
  selectByStrategy,
  selectInFolder,
  selectInVolume,
  selectKeepOnly,
  selectPreferFolder,
  selectPreferVolume,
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

  it("detects copy-like filenames and picks cleanest name / most tagged keepers", () => {
    expect(isCopyLikeName("photo (1).jpg")).toBe(true);
    expect(isCopyLikeName("report - Copy.pdf")).toBe(true);
    expect(isCopyLikeName("Copy of budget.xlsx")).toBe(true);
    expect(isCopyLikeName("notes_copy2.txt")).toBe(true);
    expect(isCopyLikeName("photo.jpg")).toBe(false);
    expect(isCopyLikeName("copyright.txt")).toBe(false);

    const copyFile = { ...makeFile(1, "photo (1).jpg", "Downloads", 100), tagIds: [1, 2] };
    const cleanFile = { ...makeFile(2, "photo.jpg", "Pictures", 200), tagIds: [] };
    expect(pickKeeper([copyFile, cleanFile], "cleanName").id).toBe(2);
    expect(pickKeeper([copyFile, cleanFile], "mostTagged").id).toBe(1);
  });

  it("supports subfolder matching, prefer-folder, and prefer-volume rules safely", () => {
    const g1 = makeGroup("h1", 500, [
      { ...makeFile(1, "a.jpg", "Archive/2024/Trip", 100), volumeId: 1 },
      { ...makeFile(2, "a.jpg", "Downloads/Temp", 200), volumeId: 2 },
    ]);
    const g2 = makeGroup("h2", 200, [
      { ...makeFile(3, "b.jpg", "Archive/2023", 100), volumeId: 1 },
      { ...makeFile(4, "b.jpg", "Archive/2024", 200), volumeId: 1 },
    ]);

    // Subtree prefer-folder keeps /Archive copies and removes /Downloads copy (leaves g2 untouched)
    const keptArchive = selectPreferFolder([g1, g2], "/Archive", new Set(), true);
    expect([...keptArchive]).toEqual([2]);

    // Subtree selectInFolder on /Archive removes copy 1 (since 2 is outside) and copy 4 (keeping oldest 3)
    const remArchive = selectInFolder([g1, g2], "/Archive", new Set(), true);
    expect([...remArchive].sort()).toEqual([1, 4]);

    // Volume summaries and prefer/remove volume
    const vols = computeVolumeSummaries([g1, g2]);
    expect(vols.map((v) => v.volumeId)).toEqual([1, 2]);
    expect([...selectPreferVolume([g1, g2], 1, new Set())]).toEqual([2]);
    expect([...selectInVolume([g1, g2], 2, new Set())]).toEqual([2]);

    // Location classification
    expect(classifyGroupLocation(g1)).toBe("crossDrive");
    expect(classifyGroupLocation(g2)).toBe("crossFolder");
    expect(
      classifyGroupLocation(
        makeGroup("h3", 10, [makeFile(5, "x", "Same", 1), makeFile(6, "y", "Same", 2)])
      )
    ).toBe("sameFolder");

    // Folder cleanup stats with subtree rollup
    const stats = computeFolderCleanupStats([g1, g2], true);
    const archiveStat = stats.find((s) => s.folder === "/Archive");
    expect(archiveStat).toMatchObject({
      removableFiles: 2,
      removableBytes: 700,
      groupCount: 2,
      preferKeepRemovableFiles: 1,
      preferKeepRemovableBytes: 500,
    });
  });

  it("computes path diff highlights, tag transfer candidates, and folder breakdown", () => {
    const f1 = { ...makeFile(1, "img.png", "Media/2024/Vacation/RAW", 100, 400), tagIds: [10] };
    const f2 = { ...makeFile(2, "img.png", "Media/Backups/Old/RAW", 200, 400), tagIds: [10, 20, 30] };
    const hl = computePathHighlights([f1, f2]);
    expect(hl.get(1)).toEqual({ prefix: "/Media", diff: "/2024/Vacation", suffix: "/RAW" });
    expect(hl.get(2)).toEqual({ prefix: "/Media", diff: "/Backups/Old", suffix: "/RAW" });

    const g = makeGroup("h1", 400, [f1, f2]);
    const plan = findTagTransferCandidates([g], new Set([2]));
    expect(plan.affectedGroups).toBe(1);
    expect(plan.uniqueTagIds.sort()).toEqual([20, 30]);
    expect(plan.transfers).toEqual([
      { tagId: 20, targetFileIds: [1] },
      { tagId: 30, targetFileIds: [1] },
    ]);

    expect(buildFolderBreakdown([g], new Set([2]))).toEqual([
      { folder: "/Media/Backups/Old/RAW", count: 1, bytes: 400 },
    ]);
  });
});

describe("Clean up for me", () => {
  const set = (hash: string, files: FileRow[], systemIds?: number[]): DupGroup => ({
    hash,
    size: 1000,
    count: files.length,
    wasted: 1000 * (files.length - 1),
    files,
    systemIds,
  });

  it("keeps tagged, cleanly named and properly filed copies", () => {
    const inbox = makeFile(1, "a.jpg", "Downloads", 1);
    const copy = makeFile(2, "a (1).jpg", "Photos", 2);
    const filed = makeFile(3, "a.jpg", "Photos/2024", 3);
    expect(pickKeeper([inbox, copy, filed], "best").id).toBe(3);
    expect(pickKeeper([inbox, copy, { ...copy, id: 4, tagIds: [1] }, filed], "best").id).toBe(4);
  });

  it("leaves a copy on every drive, because the other one may be the backup", () => {
    const here = makeFile(1, "a.jpg", "Photos", 1);
    const hereToo = makeFile(2, "a.jpg", "Downloads", 2);
    const backup = { ...makeFile(3, "a.jpg", "Photos", 3), volumeId: 2 };
    expect([...pickExtras([set("x", [here, hereToo, backup])], new Set())]).toEqual([2]);
    expect(pickExtras([set("x", [here, backup])], new Set()).size).toBe(0);
  });

  it("respects what was already picked by hand", () => {
    const g = set("x", [makeFile(1, "a.jpg", "Photos", 1), makeFile(2, "a.jpg", "Downloads", 2)]);
    expect([...pickExtras([g], new Set([1]))]).toEqual([1]);
  });

  it("drops system copies, and sets with nothing else to compare", () => {
    const a = makeFile(1, "a.jpg", "Photos", 1);
    const b = makeFile(2, "a.jpg", "Downloads", 2);
    const app = makeFile(3, "a.jpg", "Program Files/App", 3);
    const plain = set("p", [a, b]);
    const out = leaveOutSystemFiles([plain, set("x", [a, b, app], [3]), set("y", [a, app], [3])]);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(plain);
    expect(out[1]).toMatchObject({ hash: "x", count: 2, wasted: 1000 });
  });
});
