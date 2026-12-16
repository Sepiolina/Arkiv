import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CatalogStatus } from "../types";

vi.mock("../api", () => ({
  getCatalogStatus: vi.fn(),
  setCatalogPassphrase: vi.fn(),
  lockCatalog: vi.fn(),
  beginCatalogTotp: vi.fn(),
  enableCatalogTotp: vi.fn(),
  disableCatalogTotp: vi.fn(),
  regenerateCatalogRecoveryCodes: vi.fn(),
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

import { getCatalogStatus, lockCatalog, setCatalogPassphrase } from "../api";
import { CatalogSecurityPanel } from "./CatalogSecurityPanel";

const status = (over: Partial<CatalogStatus> = {}): CatalogStatus => ({
  path: "/p/arkiv_catalog.db",
  exists: true,
  encrypted: false,
  locked: false,
  plaintextLeftovers: [],
  error: null,
  ...over,
});

const getStatus = vi.mocked(getCatalogStatus);
const setPass = vi.mocked(setCatalogPassphrase);

describe("CatalogSecurityPanel", () => {
  beforeEach(() => {
    getStatus.mockReset();
    setPass.mockReset();
    vi.mocked(lockCatalog).mockReset();
  });

  it("explains that the browser preview has nothing to encrypt", async () => {
    getStatus.mockResolvedValue(status({ browserPreview: true }));
    render(<CatalogSecurityPanel />);
    expect(await screen.findByText(/available in the desktop app/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Enable encryption" })).toBeNull();
  });

  it("enabling needs a long-enough, matching passphrase and an acknowledgement", async () => {
    getStatus.mockResolvedValue(status());
    setPass.mockResolvedValue(undefined);
    render(<CatalogSecurityPanel />);
    await userEvent.click(await screen.findByRole("button", { name: "Enable encryption" }));

    const submit = screen.getByRole("button", { name: "Encrypt catalog" });
    expect(submit).toBeDisabled();

    await userEvent.type(screen.getByLabelText("New passphrase"), "short");
    await userEvent.type(screen.getByLabelText("Repeat new passphrase"), "short");
    await userEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByText(/at least 8 characters/, { selector: "p" })).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await userEvent.clear(screen.getByLabelText("New passphrase"));
    await userEvent.type(screen.getByLabelText("New passphrase"), "long-enough-1");
    expect(screen.getByText("The passphrases do not match.")).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await userEvent.clear(screen.getByLabelText("Repeat new passphrase"));
    await userEvent.type(screen.getByLabelText("Repeat new passphrase"), "long-enough-1");
    expect(submit).toBeEnabled();

    getStatus.mockResolvedValue(status({ encrypted: true }));
    await userEvent.click(submit);
    await waitFor(() => expect(setPass).toHaveBeenCalledWith(null, "long-enough-1"));
    expect(await screen.findByRole("status")).toHaveTextContent("Encryption is on");
    expect(screen.getByRole("button", { name: "Lock now" })).toBeInTheDocument();
  });

  it("will not enable without acknowledging that a lost passphrase is unrecoverable", async () => {
    getStatus.mockResolvedValue(status());
    render(<CatalogSecurityPanel />);
    await userEvent.click(await screen.findByRole("button", { name: "Enable encryption" }));
    await userEvent.type(screen.getByLabelText("New passphrase"), "long-enough-1");
    await userEvent.type(screen.getByLabelText("Repeat new passphrase"), "long-enough-1");
    expect(screen.getByRole("button", { name: "Encrypt catalog" })).toBeDisabled();
  });

  it("changing the passphrase sends the current and the new one", async () => {
    getStatus.mockResolvedValue(status({ encrypted: true }));
    setPass.mockResolvedValue(undefined);
    render(<CatalogSecurityPanel />);
    await userEvent.click(await screen.findByRole("button", { name: /Change passphrase/ }));
    await userEvent.type(screen.getByLabelText("Current passphrase"), "old-passphrase");
    await userEvent.type(screen.getByLabelText("New passphrase"), "brand-new-pass");
    await userEvent.type(screen.getByLabelText("Repeat new passphrase"), "brand-new-pass");
    await userEvent.click(screen.getByRole("button", { name: "Change passphrase" }));
    await waitFor(() => expect(setPass).toHaveBeenCalledWith("old-passphrase", "brand-new-pass"));
  });

  it("removing encryption needs the current passphrase and sends no new one", async () => {
    getStatus.mockResolvedValue(status({ encrypted: true }));
    setPass.mockResolvedValue(undefined);
    render(<CatalogSecurityPanel />);
    await userEvent.click(await screen.findByRole("button", { name: "Remove encryption" }));
    const submit = screen.getByRole("button", { name: "Remove encryption" });
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Current passphrase"), "old-passphrase");
    await userEvent.click(submit);
    await waitFor(() => expect(setPass).toHaveBeenCalledWith("old-passphrase", null));
  });

  it("shows a backend error (wrong passphrase) instead of pretending it worked", async () => {
    getStatus.mockResolvedValue(status({ encrypted: true }));
    setPass.mockRejectedValue(new Error("Incorrect passphrase"));
    render(<CatalogSecurityPanel />);
    await userEvent.click(await screen.findByRole("button", { name: "Remove encryption" }));
    await userEvent.type(screen.getByLabelText("Current passphrase"), "guess-guess");
    await userEvent.click(screen.getByRole("button", { name: "Remove encryption" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Incorrect passphrase");
  });

  it("mentions plaintext leftovers that encryption will delete", async () => {
    getStatus.mockResolvedValue(status({ plaintextLeftovers: ["/p/arkiv_store.migrated.json"] }));
    render(<CatalogSecurityPanel />);
    await userEvent.click(await screen.findByRole("button", { name: "Enable encryption" }));
    expect(screen.getByText(/1 unencrypted older catalog file will be securely deleted/)).toBeInTheDocument();
  });

  it("Lock now locks the catalog", async () => {
    getStatus.mockResolvedValue(status({ encrypted: true }));
    vi.mocked(lockCatalog).mockResolvedValue(undefined);
    render(<CatalogSecurityPanel />);
    await userEvent.click(await screen.findByRole("button", { name: "Lock now" }));
    await waitFor(() => expect(lockCatalog).toHaveBeenCalled());
  });

  it("shows offline 2FA controls and auto-lock preferences when encrypted", async () => {
    getStatus.mockResolvedValue(status({ encrypted: true, totpEnabled: true, recoveryCodesRemaining: 6 }));
    render(<CatalogSecurityPanel />);
    expect(await screen.findByText(/Active · 6 recovery codes left/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disable 2FA" })).toBeInTheDocument();
    expect(screen.getByLabelText("Catalog auto-lock timeout")).toBeInTheDocument();
  });
});
