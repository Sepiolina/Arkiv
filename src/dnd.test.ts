import { describe, expect, it, vi } from "vitest";
import type React from "react";
import { FILES_MIME, isFileDrag, readFileDrop, startFileDrag } from "./dnd";

const fakeDrag = (store: Record<string, string> = {}) => {
  const dataTransfer = {
    get types() {
      return Object.keys(store);
    },
    setData: vi.fn((k: string, v: string) => {
      store[k] = v;
    }),
    getData: (k: string) => store[k] ?? "",
    setDragImage: vi.fn(),
    effectAllowed: "none",
  };
  return { dataTransfer } as unknown as React.DragEvent & { dataTransfer: typeof dataTransfer };
};

describe("drag and drop payload", () => {
  it("drags the whole selection when the grabbed file is part of it", () => {
    const e = fakeDrag();
    startFileDrag(e, 2, new Set([1, 2, 3]));
    expect(JSON.parse(e.dataTransfer.setData.mock.calls[0][1])).toEqual([1, 2, 3]);
  });

  it("drags only the grabbed file when it is outside the selection", () => {
    const e = fakeDrag();
    startFileDrag(e, 9, new Set([1, 2]));
    expect(JSON.parse(e.dataTransfer.setData.mock.calls[0][1])).toEqual([9]);
  });

  it("does not leave the drag ghost element behind", async () => {
    startFileDrag(fakeDrag(), 1, new Set());
    await new Promise((r) => setTimeout(r, 5));
    expect(document.body.textContent).not.toContain("1 file");
  });

  it("recognises only Arkiv drags", () => {
    expect(isFileDrag(fakeDrag({ [FILES_MIME]: "[1]" }))).toBe(true);
    expect(isFileDrag(fakeDrag({ "text/plain": "x" }))).toBe(false);
  });

  it("reads ids back and rejects garbage", () => {
    expect(readFileDrop(fakeDrag({ [FILES_MIME]: "[1,2,3]" }))).toEqual([1, 2, 3]);
    expect(readFileDrop(fakeDrag({ [FILES_MIME]: '[1,"x",null,4]' }))).toEqual([1, 4]);
    expect(readFileDrop(fakeDrag({ [FILES_MIME]: "{not json" }))).toEqual([]);
    expect(readFileDrop(fakeDrag({ [FILES_MIME]: '{"a":1}' }))).toEqual([]);
    expect(readFileDrop(fakeDrag())).toEqual([]);
  });
});
