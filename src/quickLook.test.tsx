import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const file = (id: number, name: string, more = {}) =>
  ({ id, volumeId: 1, relPath: name, parentPath: "Photos", name, ext: name.split(".").pop(), size: 2048, mtimeNs: 1.7e18 + id, kind: "image", hasThumb: true, missing: false, offline: false, ...more }) as FileRow;

vi.mock("./api", async (orig) => ({ ...(await orig<object>()), getThumb: vi.fn(), previewFile: vi.fn(), openFile: vi.fn() }));

import { getThumb, previewFile } from "./api";
import { Confirm } from "./components/Confirm";
import { FileThumb } from "./components/FileThumb";
import { QuickLook } from "./components/QuickLook";
import { closeLook, lookAtChosen, openLook, useSpaceToLook } from "./quickLook";
import { __resetThumbsForTests } from "./thumbLoader";
import { ToastProvider } from "./toast";
import type { FileRow } from "./types";

const key = (k: string, el: Element | Window = document.body) => fireEvent.keyDown(el, { key: k });
const show = (ui: React.ReactNode = null) => render(<ToastProvider>{ui}<QuickLook /></ToastProvider>);
const look = () => document.querySelector('[role="dialog"][aria-label^="Preview of"]');

beforeEach(() => {
  act(closeLook);
  __resetThumbsForTests();
  vi.mocked(getThumb).mockReset().mockResolvedValue("data:image/jpeg;base64,SMALL");
  vi.mocked(previewFile).mockReset().mockImplementation(async (id) => ({ image: `data:image/jpeg;base64,BIG${id}`, width: 4000, height: 3000, textCut: false }));
});

describe("small pictures", () => {
  it("shows the picture, or the icon when there is none, without asking for files that can't have one", async () => {
    vi.mocked(getThumb).mockImplementation(async (id) => (id === 101 ? "data:image/jpeg;base64,A" : null));
    const { container } = show(<><FileThumb file={file(101, "a.jpg")} /><FileThumb file={file(102, "b.jpg")} /><FileThumb file={file(103, "c.exe", { hasThumb: false })} /></>);
    await waitFor(() => expect(container.querySelectorAll("svg")).toHaveLength(2));
    expect(container.querySelector("img")?.getAttribute("src")).toContain("base64,A");
    expect(vi.mocked(getThumb).mock.calls.map((c) => c[0]).sort()).toEqual([101, 102]);
  });

  it("looks again when the drive is back", async () => {
    vi.mocked(getThumb).mockResolvedValueOnce(null);
    const ui = (offline: boolean) => <ToastProvider><FileThumb file={file(110, "a.jpg", { offline })} /></ToastProvider>;
    const { container, rerender } = render(ui(true));
    await waitFor(() => expect(container.querySelector("svg")).not.toBeNull());
    rerender(ui(false));
    await waitFor(() => expect(container.querySelector("img")).not.toBeNull());
  });
});

describe("big look", () => {
  const files = [file(1, "one.jpg"), file(2, "two.jpg"), file(3, "three.jpg")];

  it("steps through the files with the arrows, stops at the ends, and closes with Space", async () => {
    show();
    act(() => openLook(files, files[1], (f) => `note ${f.id}`));
    expect(await screen.findByText(/4,000 × 3,000/)).toBeTruthy();
    expect(screen.getByText("2 of 3")).toBeTruthy();
    expect(screen.getByText("note 2")).toBeTruthy();
    key("ArrowRight");
    expect(screen.getByText("three.jpg")).toBeTruthy();
    key("ArrowRight");
    expect(screen.getByText("3 of 3")).toBeTruthy();
    await waitFor(() => expect(document.querySelector('img[src$="BIG3"]')).not.toBeNull());
    key(" ");
    expect(look()).toBeNull();
  });

  it("keeps its keys to itself, so nothing behind it is confirmed or closed", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    show(<Confirm open title="Delete?" description="" itemsPreview={[{ name: "one.jpg", file: files[0] }]} onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.click(screen.getByLabelText("Look at one.jpg"));
    expect(look()).not.toBeNull();
    key("Enter");
    key("Delete");
    key("Escape");
    expect(look()).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    key("Escape");
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("shows text, and says so plainly when there is nothing to show", async () => {
    show();
    vi.mocked(previewFile).mockResolvedValueOnce({ text: "Hello there", textCut: true });
    act(() => openLook([file(20, "notes.txt", { kind: "doc", hasThumb: false })]));
    expect(await screen.findByText(/Hello there/)).toBeTruthy();
    expect(screen.getByText(/and more/)).toBeTruthy();
    vi.mocked(previewFile).mockRejectedValueOnce(new Error("gone"));
    act(() => openLook([file(21, "x.exe", { kind: "other", hasThumb: false })]));
    expect(await screen.findByText(/No preview for this one/)).toBeTruthy();
    act(() => openLook([file(22, "y.exe", { offline: true, hasThumb: false })]));
    expect(screen.getByText(/Plug in its drive/)).toBeTruthy();
    expect(previewFile).toHaveBeenCalledTimes(2);
  });

  it("opens with Space for the chosen files, but not while typing or on a button", () => {
    const Page = ({ chosen }: { chosen: number[] }) => {
      useSpaceToLook(() => lookAtChosen(files, new Set(chosen)));
      return <><input aria-label="box" /><button>Go</button></>;
    };
    const { rerender } = show(<Page chosen={[]} />);
    key(" ");
    expect(look()).toBeNull();
    rerender(<ToastProvider><Page chosen={[2]} /><QuickLook /></ToastProvider>);
    key(" ", screen.getByLabelText("box"));
    key(" ", screen.getByText("Go"));
    expect(look()).toBeNull();
    key(" ");
    expect(screen.getByText("2 of 3")).toBeTruthy();
    key("Escape");
    rerender(<ToastProvider><Page chosen={[1, 3]} /><QuickLook /></ToastProvider>);
    key(" ");
    expect(screen.getByText("1 of 2")).toBeTruthy();
  });
});
