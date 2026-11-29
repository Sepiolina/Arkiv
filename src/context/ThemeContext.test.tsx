import { describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ThemeProvider, useTheme } from "./ThemeContext";

const Probe = () => {
  const { theme, toggleTheme } = useTheme();
  return (
    <button onClick={toggleTheme} data-testid="t">
      {theme}
    </button>
  );
};

describe("ThemeProvider", () => {
  it("defaults to dark and syncs the document element", async () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(screen.getByTestId("t")).toHaveTextContent("dark");
    expect(document.documentElement).toHaveClass("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("restores a saved theme and persists toggles", async () => {
    localStorage.setItem("arkiv_theme", "light");
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    // Let the initial backend/config sync finish before interacting.
    await act(async () => {});
    expect(screen.getByTestId("t")).toHaveTextContent("light");
    expect(document.documentElement).toHaveClass("light");

    await act(async () => {
      screen.getByTestId("t").click();
    });
    expect(screen.getByTestId("t")).toHaveTextContent("dark");
    expect(localStorage.getItem("arkiv_theme")).toBe("dark");
    expect(document.documentElement).not.toHaveClass("light");
  });
});
