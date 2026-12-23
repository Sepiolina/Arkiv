import { describe, expect, it } from "vitest";
import { File, FileCode, FileText, Film, Image, Music, Archive } from "lucide-react";
import { formatBytes, formatDate, formatEta, getKindIcon, sortFileRows } from "./format";
import type { FileRow } from "./types";

const row = (over: Partial<FileRow>): FileRow => ({
  id: 1,
  volumeId: 1,
  relPath: "a.txt",
  parentPath: "",
  name: "a.txt",
  ext: "txt",
  size: 0,
  mtimeNs: 0,
  kind: "doc",
  hasThumb: false,
  missing: false,
  offline: false,
  ...over,
});

describe("formatBytes", () => {
  it("handles zero, negative and missing values", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(NaN)).toBe("0 B");
  });

  it("scales through the units", () => {
    expect(formatBytes(1)).toBe("1 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024 ** 2)).toBe("1 MB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5 GB");
    expect(formatBytes(1024 ** 4)).toBe("1 TB");
  });

  it("respects the decimals argument", () => {
    expect(formatBytes(1234567, 2)).toBe("1.18 MB");
    expect(formatBytes(1234567, 0)).toBe("1 MB");
  });
});

describe("formatDate", () => {
  it("returns a dash for empty or invalid input", () => {
    expect(formatDate(0)).toBe("-");
    expect(formatDate("not a date")).toBe("-");
  });

  it("treats seconds, milliseconds and nanoseconds as the same instant", () => {
    const sec = 1_700_000_000;
    const a = formatDate(sec);
    expect(a).not.toBe("-");
    expect(formatDate(sec * 1000)).toBe(a);
    expect(formatDate(sec * 1_000_000_000)).toBe(a);
  });

  it("accepts Date objects and ISO strings", () => {
    expect(formatDate(new Date("2024-03-05T10:00:00Z"))).not.toBe("-");
    expect(formatDate("2024-03-05T10:00:00Z")).not.toBe("-");
  });
});

describe("getKindIcon", () => {
  it("maps every kind to an icon with a sensible fallback", () => {
    expect(getKindIcon("image")).toBe(Image);
    expect(getKindIcon("video")).toBe(Film);
    expect(getKindIcon("audio")).toBe(Music);
    expect(getKindIcon("pdf")).toBe(FileText);
    expect(getKindIcon("doc")).toBe(FileText);
    expect(getKindIcon("archive")).toBe(Archive);
    expect(getKindIcon("code")).toBe(FileCode);
    expect(getKindIcon("other")).toBe(File);
    expect(getKindIcon(null)).toBe(File);
    expect(getKindIcon(undefined)).toBe(File);
  });
});

describe("sortFileRows", () => {
  const rows = [
    row({ id: 1, name: "file10.txt", size: 300, mtimeNs: 3 }),
    row({ id: 2, name: "file2.txt", size: 100, mtimeNs: 1 }),
    row({ id: 3, name: "File1.txt", size: 200, mtimeNs: 2 }),
  ];

  it("sorts names naturally and case-insensitively", () => {
    expect(sortFileRows(rows, "name", "asc").map((r) => r.id)).toEqual([3, 2, 1]);
    expect(sortFileRows(rows, "name", "desc").map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it("sorts by size and modified time in both directions", () => {
    expect(sortFileRows(rows, "size", "asc").map((r) => r.size)).toEqual([100, 200, 300]);
    expect(sortFileRows(rows, "size", "desc").map((r) => r.size)).toEqual([300, 200, 100]);
    expect(sortFileRows(rows, "modified", "desc").map((r) => r.id)).toEqual([1, 3, 2]);
  });

  it("breaks ties by name and never mutates the input", () => {
    const tie = [row({ id: 1, name: "b", ext: "x" }), row({ id: 2, name: "a", ext: "x" })];
    const snapshot = tie.map((r) => r.id);
    expect(sortFileRows(tie, "ext", "asc").map((r) => r.id)).toEqual([2, 1]);
    expect(tie.map((r) => r.id)).toEqual(snapshot);
  });
});

describe("formatEta", () => {
  it("formats seconds, minutes, and hours compactly", () => {
    expect(formatEta(12)).toBe("12s");
    expect(formatEta(185)).toBe("3m 05s");
    expect(formatEta(3720)).toBe("1h 02m");
    expect(formatEta(null)).toBe("…");
    expect(formatEta(-5)).toBe("…");
  });
});
