import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "../toast";
import { resetTransferStore } from "../transferStore";
import type { DriveInfo, TransferPlan, TransferReport } from "../types";

const api = vi.hoisted(() => ({
  arkivLocation: vi.fn(),
  wipeCheck: vi.fn(),
  pickFolder: vi.fn(),
  planTransfer: vi.fn(),
  runTransfer: vi.fn(),
}));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), ...api }));

import { DriveWipeWizard, loadWizardState } from "./DriveWipeWizard";

const drive = { id: 7, label: "SSD", mountPath: "E:\\", connected: true } as unknown as DriveInfo;
const plan = (p: Partial<TransferPlan> = {}): TransferPlan => ({
  files: 1000,
  bytes: 5e9,
  newFiles: 1000,
  newBytes: 5e9,
  doneFiles: 0,
  doneBytes: 0,
  checkFiles: 0,
  checkBytes: 0,
  conflictFiles: 0,
  conflictBytes: 0,
  conflictExamples: [],
  unreadable: [],
  needed: 5e9,
  available: 9e11,
  enoughSpace: true,
  targets: ["C:\\Users\\you\\SSD files"],
  ...p,
});
const report = (r: Partial<TransferReport> = {}): TransferReport => ({
  dest: "C:\\Users\\you\\SSD files",
  copiedFiles: 1000,
  copiedBytes: 5e9,
  alreadyFiles: 0,
  alreadyBytes: 0,
  skipped: [],
  skippedCount: 0,
  keptBoth: 0,
  failed: [],
  failedCount: 0,
  cancelled: false,
  seconds: 20,
  ...r,
});

beforeEach(() => {
  localStorage.clear();
  resetTransferStore();
  Object.values(api).forEach((f) => f.mockReset());
  api.arkivLocation.mockResolvedValue({ home: "C:\\Arkiv", program: "C:\\Arkiv\\arkiv.exe", dataDir: "C:\\Arkiv\\data", portable: true, bytes: 1, isCopy: true });
  api.wipeCheck.mockResolvedValue(null);
  api.pickFolder.mockResolvedValue("C:\\Users\\you");
});

const wrap = () => render(<ToastProvider><DriveWipeWizard drive={drive} onClose={() => {}} /></ToastProvider>);

describe("Wipe guide, step 2: copying the drive's files", () => {
  it("copies with Transfer and moves on when every file is checked", async () => {
    api.planTransfer.mockResolvedValue(plan());
    api.runTransfer.mockResolvedValue(report());
    const user = userEvent.setup();
    wrap();
    await user.click(await screen.findByRole("button", { name: /Choose where to put them/ }));
    expect(api.planTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ sources: ["E:\\"], dest: "C:\\Users\\you\\SSD files", contentsOnly: true, onConflict: "keepBoth" }),
    );
    await user.click(await screen.findByRole("button", { name: /Copy 1,000 files/ }));
    expect(await screen.findByText(/1,000 files copied and verified to C:\\Users\\you\\SSD files/)).toBeInTheDocument();
    expect(loadWizardState()).toMatchObject({ filesTo: "C:\\Users\\you\\SSD files", filesCopied: 1000, filesFailed: 0 });
  });

  it("lets you retry, or leave behind, files that won't copy", async () => {
    api.planTransfer
      .mockResolvedValueOnce(plan())
      .mockResolvedValue(plan({ doneFiles: 998, doneBytes: 4.9e9, newFiles: 2, newBytes: 1e8 }));
    api.runTransfer.mockResolvedValue(report({ copiedFiles: 998, failed: [["E:\\bad.bin", "Input/output error"]], failedCount: 2 }));
    const user = userEvent.setup();
    wrap();
    await user.click(await screen.findByRole("button", { name: /Choose where to put them/ }));
    await user.click(await screen.findByRole("button", { name: /Copy 1,000 files/ }));
    expect(await screen.findByText(/2 files couldn't be copied/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Continue copying/ })).toBeInTheDocument();
    expect(loadWizardState()?.filesTo).toBeUndefined();

    await user.click(screen.getByRole("button", { name: /Continue without them/ }));
    expect(loadWizardState()).toMatchObject({ filesCopied: 998, filesFailed: 0, filesLeftBehind: 2 });
    expect(screen.getByText(/2 left behind on purpose/)).toBeInTheDocument();
  });
});
