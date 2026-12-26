import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "../api";
import { ThemeProvider } from "../context/ThemeContext";
import { ToastProvider } from "../toast";
import type { FileRow } from "../types";
import { Gallery } from "./Gallery";

const file = (id: number, name: string, date: string, more: Partial<FileRow> = {}): FileRow => ({
  id,
  volumeId: 1,
  relPath: `Photos/${name}`,
  parentPath: "Photos",
  name,
  ext: name.split(".").pop()!,
  size: 1000,
  mtimeNs: new Date(`${date}T12:00:00`).getTime() * 1e6,
  kind: /webm|mp4/.test(name) ? "video" : /txt/.test(name) ? "doc" : "image",
  hasThumb: false,
  missing: false,
  offline: false,
  ...more,
});
const FILES = [
  file(1, "beach.jpg", "2025-03-05"),
  file(2, "party.gif", "2025-03-04"),
  file(3, "clip.webm", "2025-03-03"),
  file(4, "snow.png", "2024-01-02", { parentPath: "Winter", relPath: "Winter/snow.png" }),
  file(5, "notes.txt", "2025-03-05"),
  file(6, "app.ico", "2025-03-05"),
];
const open = async () => {
  api.saveStoredFiles(FILES);
  render(
    <ThemeProvider>
      <ToastProvider>
        <Gallery />
      </ToastProvider>
    </ThemeProvider>,
  );
  await screen.findByRole("button", { name: "beach.jpg" });
};
const shown = () => Array.from(document.querySelectorAll("[data-tile]")).map((t) => t.getAttribute("aria-label"));
const press = (key: string, more = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });

afterEach(() => vi.restoreAllMocks());

describe("Gallery page", () => {
  it("shows pictures and videos by month, newest first, and nothing else", async () => {
    await open();
    expect(shown()).toEqual(["beach.jpg", "party.gif", "clip.webm", "snow.png"]);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["March 2025", "January 2024"]);
    expect(screen.getByText("GIF")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Animated/ }));
    await waitFor(() => expect(shown()).toEqual(["party.gif"]));
    await user.click(screen.getByRole("button", { name: /^Videos/ }));
    await waitFor(() => expect(shown()).toEqual(["clip.webm"]));
    await user.click(screen.getByRole("button", { name: /^All/ }));
    await user.click(await screen.findByRole("button", { name: /Also show 1 icon/ }));
    await waitFor(() => expect(shown()).toContain("app.ico"));
  });

  it("finds by name and opens folders", async () => {
    await open();
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "Find in the gallery" }), "winter");
    await waitFor(() => expect(shown()).toEqual(["snow.png"]));
    await user.clear(screen.getByRole("textbox", { name: "Find in the gallery" }));
    await user.type(screen.getByRole("textbox", { name: "Find in the gallery" }), "zebra");
    await user.click(await screen.findByRole("button", { name: "Show everything" }));
    await waitFor(() => expect(shown()).toHaveLength(4));

    await user.click(screen.getByRole("button", { name: "By folder" }));
    await user.click(await screen.findByRole("button", { name: /Winter/ }));
    await waitFor(() => expect(shown()).toEqual(["snow.png"]));
    press("Escape");
    expect(await screen.findByRole("button", { name: /Photos.*3 files/ })).toBeInTheDocument();
  });

  it("looks at pictures large, steps through them, and closes with Escape", async () => {
    await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "party.gif" }));
    const viewer = await screen.findByRole("dialog", { name: "Looking at party.gif" });
    expect(within(viewer).getByText("2 of 4")).toBeInTheDocument();
    press("ArrowRight");
    press("ArrowRight");
    await screen.findByRole("dialog", { name: "Looking at snow.png" });
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    press("ArrowRight");
    press("Home");
    await screen.findByRole("dialog", { name: "Looking at beach.jpg" });
    press("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("goes on with the next picture after one was deleted, and asks first", async () => {
    await open();
    const user = userEvent.setup();
    const trash = vi.spyOn(api, "trashFiles");
    await user.click(screen.getByRole("button", { name: "party.gif" }));
    await screen.findByRole("dialog", { name: "Looking at party.gif" });
    press("Delete");
    const ask = await screen.findByRole("heading", { name: "Move this file to the trash?" });
    // Keys belong to the question now.
    press("ArrowRight");
    expect(document.querySelector('[aria-label="Looking at party.gif"]')).not.toBeNull();
    expect(trash).not.toHaveBeenCalled();
    await user.click(within(ask.closest('[role="dialog"]') as HTMLElement).getByRole("button", { name: "Move to trash" }));
    expect(trash).toHaveBeenCalledWith([2]);
    await screen.findByRole("dialog", { name: "Looking at clip.webm" });
    expect(screen.getByText("2 of 3")).toBeInTheDocument();
  });

  it("chooses with clicks, a range and a whole month", async () => {
    await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "Choose beach.jpg" }));
    fireEvent.click(screen.getByRole("button", { name: "clip.webm" }), { shiftKey: true });
    const chosen = () => screen.getAllByRole("checkbox", { checked: true }).map((c) => c.getAttribute("aria-label"));
    expect(chosen()).toEqual(["Choose beach.jpg", "Choose party.gif", "Choose clip.webm"]);
    await user.click(screen.getByRole("button", { name: "party.gif" })); // while choosing, a click chooses
    expect(chosen()).toEqual(["Choose beach.jpg", "Choose clip.webm"]);
    await user.click(screen.getAllByRole("button", { name: "Choose all" })[1]);
    expect(chosen()).toContain("Choose snow.png");
    press("Escape");
    expect(screen.queryAllByRole("checkbox", { checked: true })).toHaveLength(0);
    press("a", { ctrlKey: true });
    expect(chosen()).toHaveLength(4);
  });

  it("reads when photos were taken in the background, and stops when all are read", async () => {
    const real = api.galleryIndex;
    let left = 2;
    vi.spyOn(api, "galleryIndex").mockImplementation(async (f) => ({ ...(await real(f)), unread: left }));
    const read = vi.spyOn(api, "readGallery").mockImplementation(async () => ({ read: 1, done: --left === 0 }));
    await open();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/Looking up when/)).toBeNull());
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(read).toHaveBeenCalledTimes(2);
  });
});
