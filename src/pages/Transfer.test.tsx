import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "../toast";
import { formatDuration } from "../format";
import { resetTransferStore } from "../transferStore";
import type { TransferPlan, TransferProgress, TransferReport } from "../types";

const api = vi.hoisted(() => ({
  planTransfer: vi.fn(),
  runTransfer: vi.fn(),
  cancelTransfer: vi.fn(),
  checkTransfer: vi.fn(),
  transferPlaces: vi.fn(),
}));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), ...api }));

import { Transfer } from "./Transfer";
import { Sidebar } from "../components/Sidebar";

const plan = (p: Partial<TransferPlan> = {}): TransferPlan => ({
  files: 1000,
  bytes: 500e9,
  newFiles: 600,
  newBytes: 300e9,
  doneFiles: 400,
  doneBytes: 200e9,
  checkFiles: 0,
  checkBytes: 0,
  conflictFiles: 0,
  conflictBytes: 0,
  conflictExamples: [],
  unreadable: [],
  needed: 300e9,
  available: 900e9,
  enoughSpace: true,
  targets: ["C:\\Backup\\SSD"],
  ...p,
});

const report = (r: Partial<TransferReport> = {}): TransferReport => ({
  dest: "C:\\Backup",
  copiedFiles: 600,
  copiedBytes: 300e9,
  alreadyFiles: 400,
  alreadyBytes: 200e9,
  skipped: [],
  skippedCount: 0,
  keptBoth: 0,
  failed: [],
  failedCount: 0,
  cancelled: false,
  seconds: 900,
  ...r,
});

const remember = () =>
  localStorage.setItem("arkiv_transfer_last", JSON.stringify({ sources: ["E:\\"], dest: "C:\\Backup", contentsOnly: false, onConflict: "skip", workers: 0 }));

const wrap = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>);

beforeEach(() => {
  localStorage.clear();
  resetTransferStore();
  Object.values(api).forEach((f) => f.mockReset());
  api.transferPlaces.mockResolvedValue({
    drives: [
      { mount: "C:\\", label: "Local Disk (C:)", totalBytes: 1e12, availableBytes: 6e11, system: true },
      { mount: "E:\\", label: "WD Blue (E:)", totalBytes: 1e12, availableBytes: 1e11, system: false },
    ],
    home: "C:\\Users\\you",
  });
});
afterEach(() => resetTransferStore());

describe("formatDuration", () => {
  it("reads like a person would say it", () => {
    expect(formatDuration(20)).toBe("under a minute");
    expect(formatDuration(12 * 60)).toBe("12 min");
    expect(formatDuration(3 * 3600 + 5 * 60)).toBe("3 h 05 min");
    expect(formatDuration(null)).toBe("…");
  });
});

describe("Transfer", () => {
  it("picks up the last transfer and offers to resume it", async () => {
    remember();
    api.planTransfer.mockResolvedValue(plan());
    wrap(<Transfer />);
    expect(screen.getByText("E:\\")).toBeInTheDocument();
    expect(screen.getByText(/Filled in from your last transfer/)).toBeInTheDocument();
    expect(await screen.findByText("Already copied and checked")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Resume/ })).toBeEnabled();
    expect(api.planTransfer).toHaveBeenCalledWith(expect.objectContaining({ sources: ["E:\\"], dest: "C:\\Backup", contentsOnly: false }));
  });

  it("shows progress with time left, keeps it in the sidebar, and reports the result", async () => {
    remember();
    api.planTransfer.mockResolvedValue(plan());
    let report!: (r: TransferReport) => void;
    let onProgress!: (p: TransferProgress) => void;
    api.runTransfer.mockImplementation((_o, cb) => {
      onProgress = cb;
      return new Promise<TransferReport>((r) => (report = r));
    });
    const user = userEvent.setup();
    wrap(
      <>
        <Sidebar currentPage="transfer" onSelectPage={() => {}} />
        <Transfer />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: /^Resume/ }));
    act(() =>
      onProgress({
        stage: "copy",
        filesDone: 700,
        filesTotal: 1000,
        bytesDone: 250e9,
        bytesTotal: 500e9,
        failed: 0,
        current: "Photos/IMG_0001.CR3",
        bytesPerSec: 400e6,
        etaSecs: 625,
        elapsedSecs: 100,
      }),
    );
    expect(screen.getByRole("progressbar", { name: "Copy progress" })).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("10 min")).toBeInTheDocument();
    expect(screen.getByText("Photos/IMG_0001.CR3")).toBeInTheDocument();
    expect(screen.getByLabelText("Transfer 50% done")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(api.cancelTransfer).toHaveBeenCalled();

    await act(async () => report(report_with_failure()));
    const result = await screen.findByRole("region", { name: "Finished, with files left over" });
    expect(within(result).getByText(/1 file could not be copied/)).toBeInTheDocument();
    expect(within(result).getByText(/E:\\bad\.bin: Input\/output error/)).toBeInTheDocument();
  });

  it("won't start when the files don't fit", async () => {
    remember();
    api.planTransfer.mockResolvedValue(plan({ enoughSpace: false, available: 100e9, doneFiles: 0, doneBytes: 0 }));
    wrap(<Transfer />);
    expect(await screen.findByText(/Not enough free space/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Start copying/ })).toBeDisabled();
  });

  it("starts from a drive chosen on the Drives page", async () => {
    remember();
    api.planTransfer.mockResolvedValue(plan());
    wrap(<Transfer preset={{ source: "F:\\", nonce: 1 }} />);
    expect(screen.getByText("F:\\")).toBeInTheDocument();
    expect(screen.queryByText("E:\\")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Destination folder")).toHaveValue("");
  });

  it("offers the plugged-in drive (not the system one) and the home folder", async () => {
    api.planTransfer.mockResolvedValue(plan({ doneFiles: 0, doneBytes: 0 }));
    const user = userEvent.setup();
    wrap(<Transfer />);
    const drive = await screen.findByRole("button", { name: /All of WD Blue \(E:\)/ });
    expect(screen.queryByRole("button", { name: /Local Disk/ })).not.toBeInTheDocument();
    await user.click(drive);
    expect(screen.getByText("E:\\")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Added: WD Blue/ })).toBeDisabled();

    // A relative path isn't accepted; the home folder is one click away.
    const destInput = screen.getByLabelText("Destination folder");
    await user.type(destInput, "Backup");
    expect(screen.getByText(/Use a full path, like C:\\Users\\you\\Backup/)).toBeInTheDocument();
    expect(api.planTransfer).not.toHaveBeenCalled();
    await user.clear(destInput);
    await user.click(screen.getByRole("button", { name: /Use my home folder/ }));
    expect(destInput).toHaveValue("C:\\Users\\you");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Start copying/ })).toBeEnabled());
    expect(api.planTransfer).toHaveBeenLastCalledWith(expect.objectContaining({ sources: ["E:\\"], dest: "C:\\Users\\you" }));
  });

  it("asks what to do about same-name files only when there are some", async () => {
    remember();
    api.planTransfer.mockResolvedValue(plan());
    const { unmount } = wrap(<Transfer />);
    await screen.findByText("Already copied and checked");
    expect(screen.queryByText(/If a different file with the same name/)).not.toBeInTheDocument();
    unmount();
    api.planTransfer.mockResolvedValue(plan({ conflictFiles: 2, conflictExamples: ["SSD/a.txt", "SSD/b.txt"] }));
    wrap(<Transfer />);
    expect(await screen.findByText(/If a different file with the same name/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Keep both/ })).toBeInTheDocument();
  });
});

function report_with_failure() {
  return report({ copiedFiles: 599, failed: [["E:\\bad.bin", "Input/output error"]], failedCount: 1 });
}
