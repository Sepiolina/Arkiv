import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../api", () => ({
  unlockCatalog: vi.fn(),
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

import { unlockCatalog } from "../api";
import { LockScreen } from "./LockScreen";

const unlock = vi.mocked(unlockCatalog);

describe("LockScreen", () => {
  beforeEach(() => {
    unlock.mockReset(); // braces: a returned function would be run as a teardown hook
  });

  it("cannot be submitted empty", () => {
    render(<LockScreen onUnlocked={() => {}} />);
    expect(screen.getByRole("button", { name: "Unlock" })).toBeDisabled();
  });

  it("unlocks with the typed passphrase and clears it", async () => {
    unlock.mockResolvedValue(undefined);
    const onUnlocked = vi.fn();
    render(<LockScreen path="/data/arkiv_catalog.db" onUnlocked={onUnlocked} />);
    const input = screen.getByLabelText("Passphrase");
    await userEvent.type(input, "open sesame 1{Enter}");
    await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1));
    expect(unlock).toHaveBeenCalledWith("open sesame 1");
    expect(input).toHaveValue("");
    expect(screen.getByText("/data/arkiv_catalog.db")).toBeInTheDocument();
  });

  it("shows the error for a wrong passphrase, stays locked and empties the field", async () => {
    unlock.mockRejectedValue(new Error("Incorrect passphrase"));
    const onUnlocked = vi.fn();
    render(<LockScreen onUnlocked={onUnlocked} />);
    const input = screen.getByLabelText("Passphrase");
    await userEvent.type(input, "wrong-wrong{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect passphrase");
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
  });

  it("can reveal the passphrase while typing", async () => {
    render(<LockScreen onUnlocked={() => {}} />);
    const input = screen.getByLabelText("Passphrase");
    expect(input).toHaveAttribute("type", "password");
    await userEvent.click(screen.getByRole("button", { name: "Show passphrase" }));
    expect(input).toHaveAttribute("type", "text");
  });

  it("requires and forwards the 6-digit TOTP code when 2FA is active", async () => {
    unlock.mockResolvedValue(undefined);
    const onUnlocked = vi.fn();
    render(<LockScreen totpRequired onUnlocked={onUnlocked} />);
    await userEvent.type(screen.getByLabelText("Passphrase"), "open sesame 1");
    expect(screen.getByRole("button", { name: "Unlock" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Authenticator code"), "123456{Enter}");
    await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1));
    expect(unlock).toHaveBeenCalledWith("open sesame 1", "123456");
  });
});
