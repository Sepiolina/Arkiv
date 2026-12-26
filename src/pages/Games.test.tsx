import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { saveStoredFiles } from "../api";
import * as api from "../api";
import { CommandPalette } from "../components/CommandPalette";
import { ContextMenu } from "../components/ContextMenu";
import { forgetGames } from "../gamesStore";
import { ToastProvider } from "../toast";
import type { FileRow, Game } from "../types";
import { Games } from "./Games";

const game = (id: number, name: string, more: Partial<Game> = {}): Game => ({
  id,
  name,
  path: `D:\\Games\\${name}\\play.exe`,
  args: "",
  favorite: false,
  added: 1,
  lastPlayed: null,
  timesPlayed: 0,
  state: "ready",
  drive: null,
  ...more,
});
const exe = (id: number, parentPath: string, name: string): FileRow => ({
  id,
  volumeId: 1,
  relPath: `${parentPath}/${name}`,
  parentPath,
  name,
  ext: "exe",
  size: 1000,
  mtimeNs: 0,
  kind: "other",
  hasThumb: false,
  missing: false,
  offline: false,
});
const store = (...games: Game[]) => localStorage.setItem("arkiv_games", JSON.stringify(games));
const stored = (): Game[] => JSON.parse(localStorage.getItem("arkiv_games") || "[]");
const wrap = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>);
const cards = () => screen.getAllByRole("listitem").map((c) => within(c).getAllByRole("button")[0].getAttribute("aria-label"));

beforeEach(() => forgetGames());
afterEach(() => {
  act(() => forgetGames());
  vi.restoreAllMocks();
});

describe("Games page", () => {
  it("shows favorites and what was played last first, and starts a game with one click", async () => {
    store(game(1, "Zelda"), game(2, "Celeste"), game(3, "Portal", { lastPlayed: 5 }), game(4, "Tetris", { favorite: true }));
    const user = userEvent.setup();
    wrap(<Games />);
    await screen.findByRole("button", { name: "Play Zelda" });
    expect(cards()).toEqual(["Play Tetris", "Play Portal", "Play Celeste", "Play Zelda"]);

    const play = vi.spyOn(api, "playGame");
    await user.dblClick(screen.getByRole("button", { name: "Play Zelda" }));
    await waitFor(() => expect(stored().find((g) => g.id === 1)!.timesPlayed).toBe(1));
    expect(play.mock.calls.length).toBeLessThanOrEqual(1);
    expect(screen.getByText("Starting…")).toBeInTheDocument();
    // Nothing jumps away under the pointer.
    expect(cards()[3]).toBe("Play Zelda");
  });

  it("finds a game by a few letters and starts it with Enter", async () => {
    store(game(1, "Zelda"), game(2, "Hollow Knight"));
    const user = userEvent.setup();
    wrap(<Games />);
    await user.type(await screen.findByLabelText("Find a game"), "kni{Enter}");
    expect(cards()).toEqual(["Play Hollow Knight"]);
    await waitFor(() => expect(stored()[1].timesPlayed).toBe(1));
  });

  it("puts found games on the list", async () => {
    saveStoredFiles([exe(1, "Games/Hollow Knight", "hollow_knight.exe"), exe(2, "Games/Portal", "portal.exe"), exe(3, "Tools", "paint.exe")]);
    const user = userEvent.setup();
    wrap(<Games />);
    await user.click(await screen.findByRole("button", { name: "Find my games" }));
    const dialog = await screen.findByRole("dialog", { name: "Find games" });
    await user.click(await within(dialog).findByLabelText(/Portal/));
    // Ordinary programs are there, but not chosen.
    await user.click(within(dialog).getByRole("button", { name: /Other programs \(1\)/ }));
    expect(within(dialog).getByLabelText(/Paint/)).not.toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Add 1 game" }));
    expect(await screen.findByRole("button", { name: "Play Hollow Knight" })).toBeInTheDocument();
    expect(stored().map((g) => g.name)).toEqual(["Hollow Knight"]);
  });

  it("renames, and takes a game off the list only after asking", async () => {
    store(game(1, "Zelda"));
    const user = userEvent.setup();
    wrap(<Games />);
    await user.click(await screen.findByRole("button", { name: "Change Zelda" }));
    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Zelda II{Enter}");
    await user.click(await screen.findByRole("button", { name: "Change Zelda II" }));
    await user.click(screen.getByRole("button", { name: "Take off the list" }));
    expect(stored()).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Take off" }));
    expect(await screen.findByText("Your games in one place")).toBeInTheDocument();
    expect(stored()).toHaveLength(0);
  });

  it("says what to do when a game can't be reached", async () => {
    store(game(1, "Zelda", { state: "away", drive: "My stick" }), game(2, "Portal", { state: "missing" }));
    const user = userEvent.setup();
    wrap(<Games />);
    expect(await screen.findByText("Plug in My stick")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Portal: Where is it now/ }));
    expect(screen.getByRole("button", { name: "Show where it is" })).toBeInTheDocument();
    expect(stored()[1].timesPlayed).toBe(0);
  });
});

describe("games elsewhere", () => {
  it("a program in the Library can be put on the list from its menu", async () => {
    const user = userEvent.setup();
    const none = () => {};
    const menu = (name: string) => (
      <ContextMenu open position={{ x: 0, y: 0 }} onClose={none} targetFile={exe(1, "Games/Portal", name)} selectedCount={1}
        onViewDetails={none} onRename={none} onMove={none} onDelete={none} onTag={none} />
    );
    const { unmount } = wrap(menu("portal.exe"));
    await user.click(screen.getByRole("menuitem", { name: "Add to Games" }));
    await waitFor(() => expect(stored().map((g) => g.name)).toEqual(["Portal"]));
    unmount();
    wrap(menu("notes.txt"));
    expect(screen.queryByRole("menuitem", { name: "Add to Games" })).toBeNull();
  });

  it("Ctrl+K starts games and finds files and folders", async () => {
    store(game(1, "Hollow Knight"));
    saveStoredFiles([exe(7, "Photos/Hollow Hill", "hollow tree.jpg")]);
    const user = userEvent.setup();
    const onOpenFolder = vi.fn();
    const onSearch = vi.fn();
    const none = () => {};
    wrap(
      <CommandPalette open theme="dark" onClose={none} onSelectPage={none} onLockAll={none} onToggleTheme={none} onToggleSidebar={none}
        onOpenShortcuts={none} onPrepareUnplug={none} onOpenFolder={onOpenFolder} onSearch={onSearch} />,
    );
    const box = screen.getByLabelText("Command search");
    await user.type(box, "hollow");
    expect(await screen.findByRole("option", { name: /hollow tree\.jpg/ })).toBeInTheDocument();
    // The game comes first, so Enter starts it.
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("Hollow Knight");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(stored()[0].timesPlayed).toBe(1));
    await user.click(screen.getByRole("option", { name: /Hollow Hill Photos/ }));
    expect(onOpenFolder).toHaveBeenCalledWith(1, "Photos/Hollow Hill");
    await user.click(screen.getByRole("option", { name: /See all 1/ }));
    expect(onSearch).toHaveBeenCalledWith("hollow");
  });
});
