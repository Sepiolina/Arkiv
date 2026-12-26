import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NAV_GROUPS, Sidebar } from "./components/Sidebar";
import { PAGE_KEYS } from "./App";
import { Drives, timeAgo } from "./pages/Drives";
import { History, describeBatch } from "./pages/History";
import { CatalogGate } from "./components/CatalogGate";
import { ThemeProvider } from "./context/ThemeContext";
import { ToastProvider } from "./toast";
import { prepareUnplug, saveStoredFiles } from "./api";
import type { FileRow } from "./types";

const wrap = (ui: React.ReactNode) =>
  render(
    <ThemeProvider>
      <ToastProvider>{ui}</ToastProvider>
    </ThemeProvider>,
  );

describe("navigation follows workflows", () => {
  it("groups pages by task and number keys follow the sidebar order", () => {
    wrap(<Sidebar currentPage="browse" onSelectPage={() => {}} />);
    const nav = screen.getByRole("navigation", { name: "Main" });
    for (const g of ["Files", "Tidy up", "Manage"]) expect(within(nav).getByText(g)).toBeInTheDocument();
    for (const label of ["Library", "Search", "Tags", "Gallery", "Organize", "Clean up", "Compare", "Drives", "Secure folders", "History", "Settings"]) {
      expect(within(nav).getByRole("button", { name: new RegExp(`^${label}`) })).toBeInTheDocument();
    }
    for (const g of NAV_GROUPS) for (const item of g.items) expect(PAGE_KEYS[item.shortcut]).toBe(item.id);
    expect(PAGE_KEYS["0"]).toBe("settings");
  });
});

describe("Drives page", () => {
  const file = (id: number, volumeId: number): FileRow => ({
    id,
    volumeId,
    relPath: `Photos/f${id}.jpg`,
    parentPath: "Photos",
    name: `f${id}.jpg`,
    ext: "jpg",
    size: 1000,
    mtimeNs: 0,
    kind: "image",
    hasThumb: false,
    missing: false,
    offline: false,
  });

  it("shows which drives are plugged in, what is cataloged, and drives not cataloged yet", async () => {
    localStorage.setItem(
      "arkiv_drives",
      JSON.stringify([
        { id: 1, uuid: "a", label: "Home", mountPath: "/home/me", totalBytes: 100e9, availableBytes: 40e9 },
        { id: 2, uuid: "b", label: "Travel SSD", mountPath: "E:\\", connected: false, lastSeen: Date.now() - 3 * 86400e3 },
        { id: 3, uuid: "c", label: "Spare stick", mountPath: "F:\\" },
      ]),
    );
    localStorage.setItem("arkiv_roots", JSON.stringify([{ id: 7, volumeId: 1, relPath: "/home/me/Photos", alias: "Photos", mounted: true }]));
    saveStoredFiles([file(1, 1), file(2, 1), file(3, 2)]);
    wrap(<Drives onOpen={() => {}} />);

    const home = await screen.findByRole("article", { name: "Home" });
    expect(within(home).getByText("Connected")).toBeInTheDocument();
    expect(within(home).getByText(/2 files/)).toBeInTheDocument();
    expect(within(home).getByText("Photos")).toBeInTheDocument();

    const ssd = screen.getByRole("article", { name: "Travel SSD" });
    expect(within(ssd).getByText(/Not connected · last seen 3 days ago/)).toBeInTheDocument();
    expect(within(ssd).getByText(/recognised under any drive letter/)).toBeInTheDocument();

    const others = screen.getByRole("region", { name: "Other drives" });
    expect(within(others).getByText("Spare stick")).toBeInTheDocument();
    expect(within(others).getByRole("button", { name: "Catalog this drive" })).toBeInTheDocument();
  });

  it("says how long ago, in words", () => {
    const now = Date.UTC(2026, 0, 10);
    expect(timeAgo(now - 20e3, now)).toBe("just now");
    expect(timeAgo(now - 5 * 60e3, now)).toBe("5 minutes ago");
    expect(timeAgo(now - 3600e3, now)).toBe("1 hour ago");
    expect(timeAgo(now - 40 * 86400e3, now)).toBe("1 month ago");
    expect(timeAgo(null, now)).toBe("never");
  });
});

describe("History page", () => {
  it("lists actions in plain words, newest first", async () => {
    localStorage.setItem(
      "arkiv_batches",
      JSON.stringify([
        { batch: "b1", ts: Date.now() - 7200e3, action: "move", count: 3, undone: false },
        { batch: "b2", ts: Date.now() - 60e3, action: "trash", count: 1, undone: false },
        { batch: "b3", ts: Date.now() - 86400e3, action: "organize", count: 12, undone: true },
      ]),
    );
    wrap(<History />);
    const items = await screen.findAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining("Moved to trash: 1 file"),
      expect.stringContaining("Moved: 3 files"),
      expect.stringContaining("Sorted into folders: 12 files"),
    ]);
    expect(within(items[2]).getByText("Undone")).toBeInTheDocument();
    expect(within(items[0]).getByRole("button", { name: /Undo/ })).toBeInTheDocument();
    expect(describeBatch({ batch: "x", ts: 0, action: "rename", count: 1, undone: false })).toBe("Renamed: 1 file");
  });
});

describe("Prepare to unplug", () => {
  it("closes the catalog, says it is safe, and reopens on request", async () => {
    wrap(
      <CatalogGate>
        <p>app content</p>
      </CatalogGate>,
    );
    expect(await screen.findByText("app content")).toBeInTheDocument();
    await prepareUnplug();
    expect(await screen.findByRole("heading", { name: "Safe to unplug" })).toBeInTheDocument();
    expect(screen.queryByText("app content")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Keep working" }));
    expect(await screen.findByText("app content")).toBeInTheDocument();
  });
});
