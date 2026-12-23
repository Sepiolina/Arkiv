import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { saveStoredFiles } from "../api";
import { ToastProvider } from "../toast";
import type { FileRow } from "../types";
import { Duplicates } from "./Duplicates";

const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

beforeAll(() => {
  // jsdom has no layout engine (offsetWidth/offsetHeight are 0), so give
  // @tanstack/react-virtual's scroll container a realistic viewport size.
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

describe("Duplicates page", () => {
  beforeEach(() => {
    saveStoredFiles([
      makeFile({
        id: 1,
        name: "photo.jpg",
        parentPath: "Pictures/2024",
        size: 2048,
        mtimeNs: 1_700_000_000_000_000_000,
        kind: "image",
      }),
      makeFile({
        id: 2,
        name: "photo-copy.jpg",
        parentPath: "Downloads",
        size: 2048,
        mtimeNs: 1_710_000_000_000_000_000,
        kind: "image",
      }),
      makeFile({
        id: 3,
        name: "report.pdf",
        parentPath: "Work",
        size: 1024,
        mtimeNs: 1_700_000_000_000_000_000,
        kind: "pdf",
      }),
      makeFile({
        id: 4,
        name: "report-final.pdf",
        parentPath: "Desktop",
        size: 1024,
        mtimeNs: 1_720_000_000_000_000_000,
        kind: "pdf",
      }),
    ]);
  });

  it("renders duplicate groups with recoverable totals and filters by text and kind", async () => {
    const user = userEvent.setup();
    wrap(<Duplicates />);

    expect(await screen.findByText("3 KB recoverable")).toBeInTheDocument();
    expect(screen.getByText("photo.jpg")).toBeInTheDocument();
    expect(screen.getByText("report.pdf")).toBeInTheDocument();

    // Kind pill filter
    await user.click(screen.getByRole("button", { name: "PDFs (1)" }));
    expect(screen.queryByText("photo.jpg")).not.toBeInTheDocument();
    expect(screen.getByText("report.pdf")).toBeInTheDocument();

    // Reset via All pill, then search
    await user.click(screen.getByRole("button", { name: "All (2)" }));
    const search = screen.getByPlaceholderText(/Filter by name/i);
    await user.type(search, "Downloads");
    expect(screen.getByText("photo.jpg")).toBeInTheDocument();
    expect(screen.queryByText("report.pdf")).not.toBeInTheDocument();
  });

  it("supports Smart select strategies and protects the last remaining copy", async () => {
    const user = userEvent.setup();
    wrap(<Duplicates />);

    await screen.findByText("3 KB recoverable");

    // Smart select -> Keep oldest selects photo-copy.jpg (id 2) and report-final.pdf (id 4)
    await user.click(screen.getByRole("button", { name: /Smart select/i }));
    await user.click(screen.getByRole("menuitem", { name: /Keep oldest/i }));

    const bar = screen.getByRole("region", { name: "Selected duplicates" });
    expect(within(bar).getByText(/2 copies across 2 sets/i)).toBeInTheDocument();

    const keepPhotoCb = screen.getByRole("checkbox", {
      name: /Select photo\.jpg in \/Pictures\/2024/i,
    });
    const removePhotoCb = screen.getByRole("checkbox", {
      name: /Select photo-copy\.jpg in \/Downloads/i,
    });
    expect(keepPhotoCb).toBeDisabled();
    expect(keepPhotoCb).not.toBeChecked();
    expect(removePhotoCb).toBeChecked();

    // Switch via Smart select -> Keep newest
    await user.click(screen.getByRole("button", { name: /Smart select/i }));
    await user.click(screen.getByRole("menuitem", { name: /Keep newest/i }));

    expect(keepPhotoCb).toBeChecked();
    expect(removePhotoCb).toBeDisabled();
    expect(removePhotoCb).not.toBeChecked();
  });

  it("supports Keep only row action and optimistically removes trashed duplicates", async () => {
    const user = userEvent.setup();
    wrap(<Duplicates />);

    await screen.findByText("3 KB recoverable");

    await user.click(
      screen.getByRole("button", { name: /Keep only photo-copy\.jpg in \/Downloads/i })
    );

    const bar = screen.getByRole("region", { name: "Selected duplicates" });
    expect(within(bar).getByText(/1 copy across 1 set/i)).toBeInTheDocument();

    await user.click(within(bar).getByRole("button", { name: /Move to safe trash/i }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/Selected Files \(1\)/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: /Move to trash/i }));

    // Photo duplicate group is optimistically removed, only PDF group remains
    expect(await screen.findByText("1 KB recoverable")).toBeInTheDocument();
    expect(screen.queryByText("photo.jpg")).not.toBeInTheDocument();
    expect(screen.getByText("report.pdf")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Undo/i })).toBeInTheDocument();
  });

  it("supports Folders panel keep-here rule, selection undo, preview panel, and ignoring sets", async () => {
    localStorage.removeItem("arkiv_dup_ignored_hashes");
    const user = userEvent.setup();
    wrap(<Duplicates />);

    await screen.findByText("3 KB recoverable");

    // Open Folders & drives cleanup panel
    await user.click(screen.getByRole("button", { name: /^Folders$/i }));
    const foldersAside = screen.getByRole("complementary", { name: "Folders and drives cleanup" });
    expect(within(foldersAside).getByText("/Downloads")).toBeInTheDocument();

    // Remove copies in /Downloads -> selects photo-copy.jpg
    const removeButtons = within(foldersAside).getAllByRole("button", { name: "Remove here" });
    await user.click(removeButtons[0]);
    expect(screen.getByRole("region", { name: "Selected duplicates" })).toBeInTheDocument();

    // Undo selection restores empty selection
    await user.click(screen.getByRole("button", { name: /Undo select/i }));
    expect(screen.queryByRole("region", { name: "Selected duplicates" })).not.toBeInTheDocument();

    // Open Preview inspector panel
    await user.click(screen.getByRole("button", { name: /^Preview$/i }));
    const inspector = screen.getByRole("complementary", { name: "Duplicate set preview" });
    expect(within(inspector).getByText("1 / 2")).toBeInTheDocument();

    // Ignore the active set ("Keep all") -> hides it from active list and creates Ignored (1) filter
    await user.click(within(inspector).getByRole("button", { name: /Keep all/i }));
    expect(await screen.findByText("1 KB recoverable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ignored (1)" })).toBeInTheDocument();

    localStorage.removeItem("arkiv_dup_ignored_hashes");
  });
});
