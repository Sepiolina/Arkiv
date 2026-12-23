import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { saveStoredFiles } from "../api";
import { ToastProvider } from "../toast";
import type { FileRow } from "../types";
import { Compare } from "./Compare";

const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 900,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => 500,
  });
});

afterAll(() => {
  if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", origOffsetWidth);
  if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", origOffsetHeight);
});

const makeFile = (
  id: number,
  folder: string,
  name: string,
  size: number
): FileRow => ({
  id,
  volumeId: 1,
  relPath: `${folder}/${name}`,
  parentPath: folder,
  name,
  ext: name.split(".").pop() || null,
  size,
  mtimeNs: 1_700_000_000_000_000_000,
  kind: "doc",
  hasThumb: false,
  missing: false,
  offline: false,
});

const wrap = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>);

describe("Compare page", () => {
  beforeEach(() => {
    localStorage.setItem(
      "arkiv_roots",
      JSON.stringify([
        { id: 1, volumeId: 1, relPath: "FolderA", alias: "Folder A", mounted: true },
        { id: 2, volumeId: 1, relPath: "FolderB", alias: "Folder B", mounted: true },
      ])
    );
    saveStoredFiles([
      makeFile(1, "FolderA", "shared.txt", 100),
      makeFile(2, "FolderB", "shared.txt", 100),
      makeFile(3, "FolderA", "only-a.txt", 250),
      makeFile(4, "FolderB", "only-b.txt", 400),
    ]);
  });

  it("renders virtualized diff rows and filters by status card and search text", async () => {
    const user = userEvent.setup();
    wrap(<Compare />);

    await screen.findByDisplayValue("FolderA");
    await user.click(screen.getByRole("button", { name: /Run Folder Comparison/i }));

    expect(await screen.findByText("3 of 3 items")).toBeInTheDocument();
    expect(screen.getAllByText("shared.txt").length).toBeGreaterThan(0);
    expect(screen.getAllByText("only-a.txt").length).toBeGreaterThan(0);
    expect(screen.getAllByText("only-b.txt").length).toBeGreaterThan(0);

    // Filter by "Only in A" card
    await user.click(screen.getByRole("button", { name: /Only in A/i }));
    expect(screen.getByText("1 of 3 items")).toBeInTheDocument();
    expect(screen.getAllByText("only-a.txt").length).toBeGreaterThan(0);
    expect(screen.queryByText("only-b.txt")).not.toBeInTheDocument();

    // Reset to All Items and search
    await user.click(screen.getByRole("button", { name: /All Items/i }));
    const search = screen.getByPlaceholderText(/Filter by relative path/i);
    await user.type(search, "only-b");
    expect(screen.getByText("1 of 3 items")).toBeInTheDocument();
    expect(screen.getAllByText("only-b.txt").length).toBeGreaterThan(0);
  });

  it("closes the Catalog Folder Picker modal on Escape", async () => {
    const user = userEvent.setup();
    wrap(<Compare />);

    const pickButtons = await screen.findAllByRole("button", { name: /From Catalog/i });
    await user.click(pickButtons[0]);

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/Select Source Folder \(A\)/i)).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
