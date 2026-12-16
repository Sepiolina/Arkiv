import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CommandPalette } from "./CommandPalette";

describe("CommandPalette", () => {
  it("filters commands and executes the chosen action with keyboard or click", async () => {
    const onClose = vi.fn();
    const onSelectPage = vi.fn();
    const onLockAll = vi.fn();

    render(
      <CommandPalette
        open
        theme="dark"
        onClose={onClose}
        onSelectPage={onSelectPage}
        onLockAll={onLockAll}
        onToggleTheme={vi.fn()}
        onToggleSidebar={vi.fn()}
        onOpenShortcuts={vi.fn()}
        onPrepareUnplug={vi.fn()}
      />,
    );

    const search = screen.getByLabelText("Command search");
    await userEvent.type(search, "lock everything{Enter}");
    expect(onLockAll).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("finds 2FA / TOTP commands by keyword", async () => {
    const onSelectPage = vi.fn();
    render(
      <CommandPalette
        open
        theme="dark"
        onClose={vi.fn()}
        onSelectPage={onSelectPage}
        onLockAll={vi.fn()}
        onToggleTheme={vi.fn()}
        onToggleSidebar={vi.fn()}
        onOpenShortcuts={vi.fn()}
        onPrepareUnplug={vi.fn()}
      />,
    );

    await userEvent.type(screen.getByLabelText("Command search"), "totp");
    await userEvent.click(screen.getByRole("option", { name: /Secure folders & 2FA Codes/ }));
    expect(onSelectPage).toHaveBeenCalledWith("vault");
  });
});
