import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getConfig } from "../api";
import { ThemeProvider } from "../context/ThemeContext";
import { ToastProvider } from "../toast";
import { Settings } from "./Settings";

const open = () =>
  render(
    <ThemeProvider>
      <ToastProvider>
        <Settings />
      </ToastProvider>
    </ThemeProvider>,
  );

describe("Settings", () => {
  it("has a few plain tabs, walks them with the arrow keys, and remembers the last one", async () => {
    const user = userEvent.setup();
    const { unmount } = open();
    const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(tabs).toEqual(["General", "Storage & USB", "Scanning", "Security", "Archives"]);
    expect(screen.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");

    screen.getByRole("tab", { name: "General" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: /Storage/ })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("heading", { name: "Where Arkiv keeps its data" })).toBeInTheDocument();
    unmount();
    open();
    expect(screen.getByRole("tab", { name: /Storage/ })).toHaveAttribute("aria-selected", "true");
  });

  it("says plainly whether a switch is on or off, and saves it", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("tab", { name: /Storage/ }));
    const portable = await screen.findByRole("switch", { name: "Portable mode" });
    expect(portable).toHaveAttribute("aria-checked", "false");
    expect(portable).toHaveTextContent("Off");
    await user.click(portable);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Portable mode" })).toHaveTextContent("On"));
    expect((await getConfig()).portable).toBe(true);
    expect(screen.getByRole("button", { name: "Prepare to unplug" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Storage/ })).toHaveTextContent("Portable");
  });

  it("adds and removes folders to leave out, and offers the usual ones", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("tab", { name: "Scanning" }));
    await user.type(await screen.findByRole("textbox", { name: /leave out/ }), "Old backups");
    await user.click(screen.getByRole("button", { name: "Add" }));
    const list = await screen.findByRole("list", { name: "Also left out" });
    await waitFor(() => expect(within(list).getByText("Old backups")).toBeInTheDocument());
    expect((await getConfig()).customExemptPaths).toContain("Old backups");

    await user.click(screen.getByRole("button", { name: "Temp" }));
    await waitFor(() => expect(within(list).getByText("Temp")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Temp" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Stop leaving out Old backups" }));
    await waitFor(() => expect(within(list).queryByText("Old backups")).toBeNull());
    expect((await getConfig()).customExemptPaths).not.toContain("Old backups");
  });

  it("switches the theme from General", async () => {
    const user = userEvent.setup();
    open();
    const light = screen.getByRole("button", { name: "Light" });
    const dark = screen.getByRole("button", { name: "Dark" });
    const before = dark.getAttribute("aria-pressed") === "true" ? "dark" : "light";
    await user.click(before === "dark" ? light : dark);
    expect((before === "dark" ? light : dark)).toHaveAttribute("aria-pressed", "true");
  });

  it("only lets an archive be made with files and a place to save it", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("tab", { name: "Archives" }));
    const make = screen.getByRole("button", { name: "Make archive" });
    expect(make).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "Archive file to make" }), "backup");
    expect(make).toBeDisabled();
    await user.type(document.getElementById("archive-password")!, "secret");
    expect(screen.getByRole("button", { name: "Make encrypted archive" })).toBeDisabled();
    expect(screen.getByText("No files chosen yet")).toBeInTheDocument();
  });
});
