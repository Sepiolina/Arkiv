import { describe, expect, it } from "vitest";
import { createTag, deleteTag, listTags, saveStoredFiles, tagFiles, untagFiles, updateTag } from "./api";
import type { FileRow } from "./types";

const file = (id: number): FileRow => ({
  id,
  volumeId: 1,
  relPath: `f${id}.txt`,
  parentPath: "",
  name: `f${id}.txt`,
  ext: "txt",
  size: 1,
  mtimeNs: 0,
  kind: "doc",
  hasThumb: false,
  missing: false,
  offline: false,
});

describe("browser-mode tags", () => {
  it("gives every tag a unique id even when created in the same millisecond", async () => {
    const created = [];
    for (let i = 0; i < 25; i++) created.push(await createTag(`t${i}`));
    expect(new Set(created.map((t) => t.id)).size).toBe(25);
    expect((await listTags()).length).toBe(25);
  });

  it("stores trimmed categories and treats blank ones as none", async () => {
    const a = await createTag("a", "  Work  ");
    const b = await createTag("b", "   ");
    expect(a.category).toBe("Work");
    expect(b.category).toBeNull();
  });

  it("tags and untags files with live counts", async () => {
    saveStoredFiles([file(1), file(2), file(3)]);
    const t = await createTag("x");
    await tagFiles([1, 2], t.id);
    await tagFiles([2, 3], t.id); // 2 is already tagged
    expect((await listTags())[0].count).toBe(3);
    await untagFiles([1], t.id);
    expect((await listTags())[0].count).toBe(2);
  });

  it("deleting a tag removes it from files", async () => {
    saveStoredFiles([file(1)]);
    const t = await createTag("x");
    await tagFiles([1], t.id);
    await deleteTag(t.id);
    expect(await listTags()).toEqual([]);
    expect(JSON.parse(localStorage.getItem("arkiv_files") || "[]")[0].tagIds).toEqual([]);
  });

  it("updateTag renames and recategorises", async () => {
    const t = await createTag("old", "A");
    const u = await updateTag(t.id, "new", "B", "#ff0000");
    expect(u).toMatchObject({ name: "new", category: "B", color: "#ff0000" });
    expect((await listTags())[0]).toMatchObject({ name: "new", category: "B" });
  });
});
