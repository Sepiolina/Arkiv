import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "../context/ThemeContext";
import { TitleBar } from "./TitleBar";

const wrap = (ui: React.ReactNode) => render(<ThemeProvider>{ui}</ThemeProvider>);

describe("TitleBar", () => {
  it("renders brand, active page label, and triggers command palette and theme toggle", async () => {
    const user = userEvent.setup();
    const onOpenPalette = vi.fn();

    wrap(<TitleBar pageLabel="Clean up" onOpenCommandPalette={onOpenPalette} />);

    expect(screen.getByText("Arkiv")).toBeInTheDocument();
    expect(screen.getByText("Clean up")).toBeInTheDocument();

    // Browser preview hides native window controls by default.
    expect(screen.queryByRole("group", { name: "Window controls" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Find files, games, pages/i }));
    expect(onOpenPalette).toHaveBeenCalledTimes(1);

    const themeBtn = screen.getByRole("button", { name: /Switch to (light|dark) mode/i });
    const initialLabel = themeBtn.getAttribute("aria-label");
    await user.click(themeBtn);
    expect(themeBtn.getAttribute("aria-label")).not.toBe(initialLabel);
  });

  it("renders and wires Minimize, Maximize, and Close controls when enabled", async () => {
    const user = userEvent.setup();
    const onMinimize = vi.fn();
    const onToggleMaximize = vi.fn();
    const onClose = vi.fn();

    wrap(
      <TitleBar
        showWindowControls
        onMinimize={onMinimize}
        onToggleMaximize={onToggleMaximize}
        onClose={onClose}
      />
    );

    await user.click(screen.getByRole("button", { name: "Minimize window" }));
    await user.click(screen.getByRole("button", { name: "Maximize window" }));
    await user.click(screen.getByRole("button", { name: "Close window" }));

    expect(onMinimize).toHaveBeenCalledTimes(1);
    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
