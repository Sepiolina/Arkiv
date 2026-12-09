import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DriveWipeWizard, isInside, loadWizardState } from "./DriveWipeWizard";
import { ToastProvider } from "../toast";
import type { DriveInfo } from "../types";

const drive = (mountPath: string) => ({ id: 7, label: "SSD", mountPath, connected: true }) as unknown as DriveInfo;
const wrap = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>);

beforeEach(() => localStorage.clear());

describe("isInside", () => {
  it("compares whole path components, any separator, any case", () => {
    expect(isInside("E:\\Arkiv", "E:\\")).toBe(true);
    expect(isInside("e:/arkiv/data", "E:")).toBe(true);
    expect(isInside("/Volumes/SSD 2/Arkiv", "/Volumes/SSD")).toBe(false);
    expect(isInside("/Volumes/SSD", "/Volumes/SSD/")).toBe(true);
  });
});

describe("Empty and wipe a drive", () => {
  it("starts by moving Arkiv off the drive it runs from", async () => {
    wrap(<DriveWipeWizard drive={drive("/Preview")} onClose={() => {}} />);
    const steps = await screen.findAllByRole("listitem");
    expect(steps).toHaveLength(4);
    expect(await within(steps[0]).findByRole("button", { name: /Copy Arkiv to this computer/ })).toBeInTheDocument();
    expect(steps[0]).toHaveAttribute("aria-current", "step");
  });

  it("walks through the steps and remembers progress", async () => {
    const user = userEvent.setup();
    wrap(<DriveWipeWizard drive={drive("/Volumes/SSD")} onClose={() => {}} />);
    // Arkiv (preview) does not run from this drive: step 2 is next.
    const skip = await screen.findByRole("button", { name: /I don't need the files/ });
    await user.click(skip);
    expect(loadWizardState()).toMatchObject({ driveId: 7, filesTo: "skipped" });

    // Step 3 needs the drive name typed, and the desktop app.
    expect(await screen.findByRole("alert")).toHaveTextContent(/desktop app/);
    const wipe = screen.getByRole("button", { name: /^Wipe SSD$/ });
    await user.type(screen.getByLabelText(/to confirm/), "SSD");
    expect(wipe).toBeDisabled();
  });
});
