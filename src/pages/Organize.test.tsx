import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "../toast";
import { getStoredFiles, saveStoredFiles } from "../api";
import { forgetTidy } from "../tidyStore";
import type { FileRow, Kind } from "../types";
import { Organize } from "./Organize";

const ui = (onGoDrives = () => {}) =>
  render(
    <ToastProvider>
      <Organize onGoDrives={onGoDrives} />
    </ToastProvider>,
  );

let nextId = 1;
const file = (relPath: string, kind: Kind | null, extra: Partial<FileRow> = {}): FileRow => {
  const name = relPath.split("/").pop()!;
  return {
    id: nextId++,
    volumeId: 1,
    relPath,
    parentPath: relPath.slice(0, relPath.lastIndexOf("/")),
    name,
    ext: name.includes(".") ? name.split(".").pop()! : null,
    size: 1000,
    mtimeNs: Date.UTC(2024, 2, 5) * 1e6,
    kind,
    hasThumb: false,
    missing: false,
    offline: false,
    tagIds: [],
    ...extra,
  };
};

/** One drive in the Library with a messy mix of files. */
const seed = () => {
  nextId = 1;
  localStorage.setItem("arkiv_roots", JSON.stringify([{ id: 1, volumeId: 1, relPath: "USB", alias: "USB stick", mounted: true }]));
  localStorage.setItem("arkiv_tags", JSON.stringify([{ id: 1, name: "School", category: null, color: "#22c55e" }]));
  saveStoredFiles([
    file("USB/DCIM/IMG_0001.jpg", "image"),
    file("USB/Phone/IMG_0001.jpg", "image"),
    file("USB/Videos/party.mp4", "video", { mtimeNs: Date.UTC(2019, 6, 1) * 1e6 }),
    file("USB/Downloads/song.mp3", "audio"),
    file("USB/Downloads/homework.pdf", "pdf", { tagIds: [1] }),
    file("USB/Downloads/big.mkv.crdownload", "other"),
    file("USB/site/package.json", "code"),
    file("USB/site/index.js", "code"),
  ]);
};

beforeEach(() => {
  forgetTidy();
});

describe("Organize a drive", () => {
  it("sends you to Drives when the Library is empty", async () => {
    const go = vi.fn();
    ui(go);
    expect(await screen.findByText("No drives in your Library yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Go to Drives/ }));
    expect(go).toHaveBeenCalled();
  });

  it("previews, tidies up and puts everything back", async () => {
    seed();
    const before = getStoredFiles().map((f) => f.relPath);
    ui();
    // The only drive is picked for you; By type is the default.
    expect(await screen.findByRole("radio", { name: /USB stick/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: /By type/ })).toHaveAttribute("aria-checked", "true");
    const summary = await screen.findByTestId("tidy-summary");
    expect(summary).toHaveTextContent("5 files");
    expect(summary).toHaveTextContent("4 folders");
    const cards = screen.getAllByTestId("tidy-group").map((c) => c.textContent || "");
    expect(cards[0]).toMatch(/^Pictures2/);
    expect(cards.some((c) => c.startsWith("Videos1"))).toBe(true);
    // "Videos/party.mp4" does not become "Sorted/Videos/Videos/party.mp4".
    expect(cards.find((c) => c.startsWith("Videos"))).toContain("Sorted/Videos");
    // What stays, and why.
    await userEvent.click(screen.getByText(/3 files stay where they are/));
    expect(screen.getByText(/Programs and projects: 2/)).toBeInTheDocument();
    expect(screen.getByText(/Hidden and system files: 1/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^Tidy up 5 files/ }));
    expect(await screen.findByText("All tidy!", {}, { timeout: 4000 })).toBeInTheDocument();
    const moved = getStoredFiles();
    expect(moved.find((f) => f.name === "party.mp4")!.relPath).toBe("USB/Sorted/Videos/party.mp4");
    expect(moved.find((f) => f.relPath.endsWith("Phone/IMG_0001.jpg"))!.relPath).toBe("USB/Sorted/Pictures/Phone/IMG_0001.jpg");
    expect(moved.find((f) => f.name === "index.js")!.relPath).toBe("USB/site/index.js");

    await userEvent.click(screen.getByRole("button", { name: /Undo, put it all back/ }));
    expect(await screen.findByText("Everything is back where it was.")).toBeInTheDocument();
    expect(getStoredFiles().map((f) => f.relPath)).toEqual(before);

    // Start again: a fresh preview of the same drive.
    await userEvent.click(screen.getByRole("button", { name: /Tidy something else/ }));
    expect(await screen.findByTestId("tidy-summary")).toHaveTextContent("5 files");
  });

  it("numbers files with the same name when folders are not kept", async () => {
    seed();
    ui();
    await screen.findByTestId("tidy-summary");
    await userEvent.click(screen.getByRole("button", { name: /More options/ }));
    await userEvent.click(screen.getByRole("switch", { name: /Keep each file's folder/ }));
    expect(await screen.findByText(/1 file shares a name with another file, so it gets a number/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Tidy up 5 files/ }));
    await screen.findByText("All tidy!", {}, { timeout: 4000 });
    const names = getStoredFiles()
      .filter((f) => f.relPath.startsWith("USB/Sorted/Pictures/"))
      .map((f) => f.relPath)
      .sort();
    expect(names).toEqual(["USB/Sorted/Pictures/IMG_0001 (2).jpg", "USB/Sorted/Pictures/IMG_0001.jpg"]);
  });

  it("sorts by date, newest first", async () => {
    seed();
    ui();
    await screen.findByTestId("tidy-summary");
    await userEvent.click(screen.getByRole("radio", { name: /By date/ }));
    await waitFor(() => expect(screen.getAllByTestId("tidy-group")[0]).toHaveTextContent("2024 · March"));
    expect(screen.getAllByTestId("tidy-group")[1]).toHaveTextContent("2019 · July");
    await userEvent.click(screen.getByRole("radio", { name: /Just years/ }));
    await waitFor(() => expect(screen.getAllByTestId("tidy-group").map((c) => c.querySelector("span")?.textContent)).toEqual(["2024", "2019"]));
  });

  it("makes and remembers your own groups", async () => {
    seed();
    ui();
    await screen.findByTestId("tidy-summary");
    await userEvent.click(screen.getByRole("radio", { name: /My groups/ }));
    expect(screen.getByText(/Tap a ready-made group/)).toBeInTheDocument();
    expect(screen.queryByTestId("tidy-summary")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Photos & videos/ }));
    await userEvent.click(screen.getByRole("button", { name: /Make a group/ }));
    const editors = screen.getAllByTestId("tidy-group-editor");
    await userEvent.type(within(editors[1]).getByRole("textbox", { name: "Group name" }), "School");
    await userEvent.click(within(editors[1]).getByRole("button", { name: "School" }));
    await waitFor(() => {
      const cards = screen.getAllByTestId("tidy-group").map((c) => c.textContent || "");
      expect(cards).toHaveLength(2);
      expect(cards[0]).toMatch(/^Photos & videos3/);
      expect(cards[1]).toMatch(/^School1/);
    });
    // Pictures are drawn, not typed as emoji.
    const pictures = screen.getAllByTestId("tidy-group").map((c) => c.querySelector("[data-picture] svg"));
    expect(pictures.every(Boolean)).toBe(true);
    await waitFor(() => expect(JSON.parse(localStorage.getItem("arkiv_config") || "{}").tidyGroups).toHaveLength(2), { timeout: 2000 });
  });

  it("by tag needs tags", async () => {
    seed();
    localStorage.setItem("arkiv_tags", "[]");
    ui();
    await screen.findByTestId("tidy-summary");
    expect(screen.getByRole("radio", { name: /By tag/ })).toBeDisabled();
  });
});
