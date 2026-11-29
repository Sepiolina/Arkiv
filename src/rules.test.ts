import { describe, expect, it } from "vitest";
import { planOrganize, saveStoredFiles } from "./api";
import { compileRules, newRule } from "./rules";
import type { FileRow, OrganizeRule, Tag } from "./types";

const file = (id: number, name: string, size: number, mtimeS: number, tagIds: number[] = []): FileRow => {
  const ext = name.includes(".") ? name.split(".").pop()! : null;
  const kind = ext && ["jpg", "png"].includes(ext.toLowerCase()) ? "image" : ext === "mp3" ? "audio" : "doc";
  return {
    id,
    volumeId: 1,
    relPath: name,
    parentPath: "",
    name,
    ext,
    size,
    mtimeNs: mtimeS * 1e9,
    kind,
    hasThumb: false,
    missing: false,
    offline: false,
    tagIds,
  };
};
const rule = (folder: string, extra: Partial<OrganizeRule> = {}): OrganizeRule => ({ ...newRule(1), name: "", folder, ...extra });

// Same cases as crates/arkiv-core/src/rules.rs, so both engines agree.
describe("rule chains (browser engine)", () => {
  const T2024 = 1_709_640_000; // 2024-03-05 UTC

  it("first matching rule wins and conditions combine", () => {
    const c = compileRules([
      rule("Screenshots", { name: "Screens", namePattern: "^screenshot" }),
      rule("Photos/{year}/{month}", { kinds: ["image"], minSize: 1000 }),
      rule("Docs/{ext}", { extensions: [".PDF", "docx"] }),
    ]);
    const pick = (f: FileRow) => {
      const r = c.find((x) => x.matches(f));
      return r ? [r.index, r.folderFor(f, new Map())] : null;
    };
    expect(pick(file(1, "Screenshot 1.png", 5000, T2024))).toEqual([0, "Screenshots"]);
    expect(pick(file(1, "beach.JPG", 5000, T2024))).toEqual([1, "Photos/2024/03"]);
    expect(pick(file(1, "tiny.jpg", 10, T2024))).toBeNull();
    expect(pick(file(1, "cv.Pdf", 10, T2024))).toEqual([2, "Docs/pdf"]);
    expect(pick(file(1, "notes.txt", 10, T2024))).toBeNull();
  });

  it("dates, tags and disabled rules", () => {
    const work: Tag = { id: 7, name: "Work", category: "Life", color: null };
    const tags = new Map([[7, work]]);
    const c = compileRules([
      rule("Never", { enabled: false }),
      rule("{category}/{tag}/{year}", { tagIds: [7] }),
      rule("Old", { modifiedBefore: Date.UTC(2025, 0, 1) }),
      rule("Rest/{kind}"),
    ]);
    const pick = (f: FileRow) => c.find((x) => x.matches(f))!.folderFor(f, tags);
    expect(pick(file(1, "a.txt", 1, 1_740_000_000, [7]))).toBe("Life/Work/2025");
    expect(pick(file(1, "a.txt", 1, T2024))).toBe("Old");
    expect(pick(file(1, "a.mp3", 1, 1_740_000_000))).toBe("Rest/Audio");
  });

  it("templates cannot escape the destination", () => {
    const c = compileRules([rule("../../etc/{ext}"), rule("/abs/x")]);
    expect(c[0].folderFor(file(1, "a.txt", 1, 0), new Map())).toBe("_/_/etc/txt");
    expect(c[1].folderFor(file(1, "a.txt", 1, 0), new Map())).toBe("abs/x");
  });

  it("reports mistakes with the rule", () => {
    const bad = (r: OrganizeRule) => () => compileRules([rule("ok"), r]);
    expect(bad(rule("a", { name: "X", namePattern: "(" }))).toThrow(/^Rule 2 \(“X”\): invalid name pattern/);
    expect(bad(rule("{nope}"))).toThrow(/unknown placeholder \{nope\}/);
    expect(bad(rule("{year"))).toThrow(/unclosed/);
    expect(bad(rule("a", { minSize: 5, maxSize: 1 }))).toThrow(/minimum size/);
    expect(() => compileRules([])).toThrow("Add at least one enabled rule");
  });

  it("plans moves in browser preview mode, with a catch-all folder", async () => {
    saveStoredFiles([file(1, "IMG_0001.jpg", 5000, T2024), file(2, "readme.txt", 5, T2024)]);
    const rules = [rule("Camera/{year}", { namePattern: "^img_\\d+" })];
    const plan = await planOrganize([1, 2], "ByRules", "sorted", { rules });
    expect(plan.map((p) => [p.status, p.to])).toEqual([
      ["move", "sorted/Camera/2024/IMG_0001.jpg"],
      ["skipNoRule", "readme.txt"],
    ]);
    const all = await planOrganize([2], "rules", "sorted", { rules, unmatchedFolder: "Other/{kind}" });
    expect(all[0].to).toBe("sorted/Other/Documents/readme.txt");
    await expect(planOrganize([1], "ByRules", "sorted", { rules: [rule("x", { namePattern: "[" })] })).rejects.toThrow(
      /invalid name pattern/,
    );
  });
});
