import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Vault, kindOfName, passwordBits, strengthLabel } from "./Vault";
import { ThemeProvider } from "../context/ThemeContext";
import { ToastProvider } from "../toast";
import { lockAllVaults } from "../api";

const wrap = (ui: React.ReactNode) =>
  render(
    <ThemeProvider>
      <ToastProvider>{ui}</ToastProvider>
    </ThemeProvider>,
  );

describe("password strength", () => {
  it("rewards length and variety, punishes repeats", () => {
    expect(strengthLabel(passwordBits("password")).label).toBe("Weak");
    expect(strengthLabel(passwordBits("aaaaaaaaaaaaaaaaaaaa")).label).toBe("Weak");
    expect(strengthLabel(passwordBits("plank orbit maple sunny drift")).label).toBe("Excellent");
    expect(passwordBits("")).toBe(0);
  });
  it("maps extensions to kinds", () => {
    expect(kindOfName("IMG_1.JPG")).toBe("image");
    expect(kindOfName("taxes.pdf")).toBe("pdf");
    expect(kindOfName("README")).toBe("other");
  });
});

describe("Secure folders page (browser preview)", () => {
  it("creates, fills, locks and unlocks a secure folder", async () => {
    const user = userEvent.setup();
    wrap(<Vault />);
    await user.click(await screen.findByRole("button", { name: /Create a secure folder/ }));
    const dialog = screen.getByRole("dialog", { name: "New secure folder" });
    const create = within(dialog).getByRole("button", { name: /Create secure folder/ });
    expect(create).toBeDisabled();

    await user.type(within(dialog).getByLabelText("Password"), "plank orbit maple");
    await user.type(within(dialog).getByLabelText("Repeat password"), "plank orbit maple");
    await user.click(within(dialog).getByLabelText(/Maximum: AES-256/));
    expect(create).toBeDisabled(); // still needs the "no reset" acknowledgement
    await user.click(within(dialog).getByRole("checkbox", { name: /cannot be recovered/ }));
    await user.click(create);

    expect(await screen.findByText("This secure folder is empty")).toBeInTheDocument();
    expect(screen.getByText(/AES-256-GCM \+ XChaCha20-Poly1305 cascade/)).toBeInTheDocument();

    const input = screen.getByTestId("vault-file-input") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] } });
    expect(await screen.findByRole("button", { name: /notes\.txt/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Lock$/ }));
    expect(await screen.findByText(/“Private” is locked/)).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: /Unlock/ })[0]);
    const unlock = screen.getByRole("dialog", { name: /Unlock/ });
    await user.type(within(unlock).getByLabelText("Password"), "wrong password");
    await user.click(within(unlock).getByRole("button", { name: /^Unlock$/ }));
    expect(await within(unlock).findByRole("alert")).toHaveTextContent("Wrong password");
    await user.type(within(unlock).getByLabelText("Password"), "plank orbit maple");
    await user.click(within(unlock).getByRole("button", { name: /^Unlock$/ }));
    expect(await screen.findByRole("button", { name: /notes\.txt/ })).toBeInTheDocument();

    // Built-in offline TOTP Authenticator tab inside the unlocked vault.
    await user.click(screen.getByRole("tab", { name: /2FA Codes/ }));
    await user.click(await screen.findByRole("button", { name: /Add 2FA account/ }));
    fireEvent.change(screen.getByLabelText(/otpauth:\/\/totp/), {
      target: { value: "otpauth://totp/GitHub:alice@example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub" },
    });
    await user.click(screen.getByRole("button", { name: "Save encrypted" }));
    expect(await screen.findByText("GitHub")).toBeInTheDocument();
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();

    // Locking everything (auto-lock, unplug) brings back the locked view.
    await lockAllVaults();
    window.dispatchEvent(new Event("arkiv-vaults-locked"));
    await waitFor(() => expect(screen.getByText(/“Private” is locked/)).toBeInTheDocument());
  });
});
