import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ShredDialog, describeShred } from "./ShredDialog";
import { CleanUp } from "../pages/CleanUp";
import { ToastProvider } from "../toast";

describe("ShredDialog", () => {
  it("needs an explicit acknowledgement and passes the chosen method", async () => {
    const user = userEvent.setup();
    const run = vi.fn(async (_m: string, onProgress: (d: number, t: number, n: string) => void) => {
      onProgress(5, 10, "a.txt");
      return { files: 2, folders: 0, bytes: 10, failed: [] as [string, string][] };
    });
    const onDone = vi.fn();
    render(
      <ShredDialog
        open
        title="Delete 2 files safely?"
        items={[
          { name: "a.txt", size: 4 },
          { name: "b.txt", size: 6 },
        ]}
        run={run}
        onClose={() => {}}
        onDone={onDone}
      />,
    );
    expect(screen.getByText(/can't be undone/)).toBeInTheDocument();
    expect(screen.getByText(/SSDs and USB sticks/)).toBeInTheDocument();
    const go = screen.getByRole("button", { name: /Delete safely/ });
    expect(go).toBeDisabled();
    await user.click(screen.getByLabelText(/Thorough/));
    await user.click(screen.getByRole("checkbox", { name: /can't be recovered/ }));
    await user.click(go);
    expect(run).toHaveBeenCalledWith("thorough", expect.any(Function));
    expect(onDone).toHaveBeenCalledWith({ files: 2, folders: 0, bytes: 10, failed: [] });
  });

  it("shows what will be skipped", () => {
    render(
      <ShredDialog
        open
        title="x"
        items={[]}
        summary={{ files: 0, folders: 0, bytes: 0 }}
        refused={[["/", "Whole drives can't be shredded."]]}
        run={vi.fn()}
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    expect(screen.getByText(/Whole drives can't be shredded/)).toBeInTheDocument();
  });

  it("summarises results", () => {
    expect(describeShred({ files: 1, folders: 2, bytes: 2048, failed: [] })).toBe("Safely deleted 1 file and 2 folders (2 KB)");
  });
});

describe("Clean up › Safe delete", () => {
  it("is a tab with disk and trash sections", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <CleanUp />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("tab", { name: /safe delete/i }));
    expect(screen.getByRole("heading", { name: "Delete files or folders safely" })).toBeInTheDocument();
    expect(await screen.findByText("The trash is empty.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Empty trash safely/ })).toBeDisabled();
  });
});
