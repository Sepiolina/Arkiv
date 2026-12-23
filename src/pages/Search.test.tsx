import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { saveStoredFiles } from "../api";
import { ToastProvider } from "../toast";
import type { FileRow } from "../types";
import { Search } from "./Search";

const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 800,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => 600,
  });
});

afterAll(() => {
  if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", origOffsetWidth);
  if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", origOffsetHeight);
});

const makeFile = (overrides: Partial<FileRow> & { id: number; name: string; size: number }): FileRow => ({
  volumeId: 1,
  relPath: overrides.parentPath ? `${overrides.parentPath}/${overrides.name}` : overrides.name,
  parentPath: overrides.parentPath ?? "Docs",
  ext: overrides.name.split(".").pop() || null,
  mtimeNs: 1_700_000_000_000_000_000,
  kind: "doc",
  hasThumb: false,
  missing: false,
  offline: false,
  ...overrides,
});

const wrap = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>);

describe("Search page", () => {
  beforeEach(() => {
    saveStoredFiles([
      makeFile({ id: 1, name: "invoice-2025.pdf", size: 500_000, kind: "pdf", tagIds: [10] }),
      makeFile({ id: 2, name: "vacation-video.mp4", size: 5_000_000, kind: "video", tagIds: [] }),
      makeFile({ id: 3, name: "notes.txt", size: 1_200, kind: "doc", tagIds: [] }),
    ]);
  });

  it("debounces live search and clears immediately without stale query state", async () => {
    const user = userEvent.setup();
    wrap(<Search />);

    expect(await screen.findByText("invoice-2025.pdf")).toBeInTheDocument();
    expect(screen.getByText("vacation-video.mp4")).toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Search file and folder names/i);
    await user.type(input, "invoice");

    await screen.findByText("1 file found");
    expect(screen.getByText("invoice-2025.pdf")).toBeInTheDocument();
    expect(screen.queryByText("vacation-video.mp4")).not.toBeInTheDocument();

    // Clear (X) button restores all results immediately
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByText("3 files found")).toBeInTheDocument();
    expect(screen.getByText("vacation-video.mp4")).toBeInTheDocument();
  });

  it("filters by minimum file size and untagged toggle", async () => {
    const user = userEvent.setup();
    wrap(<Search />);

    await screen.findByText("3 files found");

    // Min size >= 1 MB
    await user.selectOptions(screen.getByLabelText("Minimum file size"), String(1024 * 1024));
    expect(await screen.findByText("1 file found")).toBeInTheDocument();
    expect(screen.getByText("vacation-video.mp4")).toBeInTheDocument();
    expect(screen.queryByText("invoice-2025.pdf")).not.toBeInTheDocument();

    // Reset filters
    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(await screen.findByText("3 files found")).toBeInTheDocument();

    // Untagged pill excludes invoice-2025.pdf (tagIds: [10])
    await user.click(screen.getByRole("button", { name: "Untagged" }));
    expect(await screen.findByText("2 files found")).toBeInTheDocument();
    expect(screen.queryByText("invoice-2025.pdf")).not.toBeInTheDocument();
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
  });

  it("shows an undoable toast when trashing a selected file", async () => {
    const user = userEvent.setup();
    wrap(<Search />);

    await screen.findByText("invoice-2025.pdf");

    const trashButtons = screen.getAllByTitle("Move to trash");
    await user.click(trashButtons[0]);

    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Delete File/i }));

    expect(await screen.findByRole("button", { name: /Undo/i })).toBeInTheDocument();
  });
});
