import React, { useEffect, useMemo, useRef, useState } from "react";
import { Overlay } from "./Overlay";
import {
  ArrowRightLeft,
  FolderLock,
  FolderTree,
  Gamepad2,
  Images,
  GitCompare,
  HardDrive,
  History,
  Keyboard,
  Lock,
  Moon,
  PanelLeft,
  Play,
  Search,
  Settings,
  Shapes,
  Sparkles,
  Sun,
  Tags,
  Usb,
  X,
} from "lucide-react";
import { errorMessage, openFile, playGame, quickFind } from "../api";
import { matchesQuery, parseQuery, rankMatch } from "../find";
import { getKindIcon } from "../format";
import { keepGames, loadGames, useGames } from "../gamesStore";
import { useToast } from "../toast";
import type { Page, QuickFind } from "../types";
import { FileThumb } from "./FileThumb";
import { GamePictureBox } from "./GamePictureBox";
import { Marked } from "./Marked";

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  category: "Navigation" | "Security" | "Actions" | "Games" | "Folders" | "Files";
  /** Instead of the icon. */
  picture?: React.ReactNode;
  /** Mark what was typed in the label. */
  marked?: boolean;
  shortcut?: string;
  keywords?: string;
  icon: React.ComponentType<{ className?: string }>;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  theme: "dark" | "light";
  onClose: () => void;
  onSelectPage: (page: Page) => void;
  onLockAll: () => void;
  onToggleTheme: () => void;
  onToggleSidebar: () => void;
  onOpenShortcuts: () => void;
  onPrepareUnplug: () => void;
  onOpenFolder?: (volumeId: number, path: string) => void;
  /** Show everything found on the Search page. */
  onSearch?: (text: string) => void;
}

const NOTHING: QuickFind = { files: [], folders: [], total: 0, close: false };
const HEADINGS: Partial<Record<CommandItem["category"], string>> = { Games: "Play", Folders: "Folders", Files: "Files" };

/**
 * Ctrl+K / Cmd+K: type a few letters to start a game, open a file or folder, go
 * to a page or run an action.
 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  theme,
  onClose,
  onSelectPage,
  onLockAll,
  onToggleTheme,
  onToggleSidebar,
  onOpenShortcuts,
  onPrepareUnplug,
  onOpenFolder,
  onSearch,
}) => {
  const toast = useToast();
  const games = useGames();
  const [found, setFound] = useState<QuickFind & { text: string }>({ ...NOTHING, text: "" });
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo<CommandItem[]>(
    () => [
      { id: "go-browse", label: "Library", hint: "Browse cataloged files & folders", category: "Navigation", shortcut: "1", keywords: "files folders home", icon: FolderTree, run: () => onSelectPage("browse") },
      { id: "go-search", label: "Search", hint: "Search files across every drive", category: "Navigation", shortcut: "2", keywords: "find query filter", icon: Search, run: () => onSelectPage("search") },
      { id: "go-tags", label: "Tags", hint: "Browse & organize by tags", category: "Navigation", shortcut: "3", keywords: "labels categories", icon: Tags, run: () => onSelectPage("tags") },
      { id: "go-gallery", label: "Gallery", hint: "Your photos, GIFs and videos", category: "Navigation", shortcut: "v", keywords: "photos pictures images videos gif slideshow album", icon: Images, run: () => onSelectPage("gallery") },
      { id: "go-games", label: "Games", hint: "Start your games and programs", category: "Navigation", shortcut: "g", keywords: "play launcher programs apps exe", icon: Gamepad2, run: () => onSelectPage("games") },
      { id: "go-organize", label: "Organize a drive", hint: "Sort a drive into folders in 3 steps", category: "Navigation", shortcut: "o", keywords: "tidy sort folders", icon: Shapes, run: () => onSelectPage("organize") },
      { id: "go-cleanup", label: "Clean up", hint: "Duplicates, largest files, safe delete", category: "Navigation", shortcut: "4", keywords: "duplicates stats shred", icon: Sparkles, run: () => onSelectPage("cleanup") },
      { id: "go-compare", label: "Compare folders", hint: "Side-by-side directory diff", category: "Navigation", shortcut: "5", keywords: "diff sync", icon: GitCompare, run: () => onSelectPage("compare") },
      { id: "go-drives", label: "Drives", hint: "Connected drives, catalog roots, wipe", category: "Navigation", shortcut: "6", keywords: "volumes usb disk", icon: HardDrive, run: () => onSelectPage("drives") },
      { id: "go-transfer", label: "Transfer", hint: "Resumable verified copy between drives", category: "Navigation", shortcut: "7", keywords: "copy backup", icon: ArrowRightLeft, run: () => onSelectPage("transfer") },
      { id: "go-vault", label: "Secure folders & 2FA Codes", hint: "Encrypted vaults and offline TOTP authenticator", category: "Security", shortcut: "8", keywords: "vault totp 2fa otp authenticator encrypt", icon: FolderLock, run: () => onSelectPage("vault") },
      { id: "go-history", label: "History", hint: "Review and undo past file batches", category: "Navigation", shortcut: "9", keywords: "undo log", icon: History, run: () => onSelectPage("history") },
      { id: "go-settings", label: "Settings & Catalog Security", hint: "Encryption, offline TOTP 2FA, auto-lock, storage", category: "Security", shortcut: "0", keywords: "totp 2fa passphrase encryption preferences", icon: Settings, run: () => onSelectPage("settings") },
      { id: "act-lock", label: "Lock everything now", hint: "Lock encrypted catalog and all secure folders", category: "Security", shortcut: "Ctrl+Shift+L", keywords: "security panic lock totp vault", icon: Lock, run: onLockAll },
      { id: "act-unplug", label: "Prepare to unplug drive", hint: "Flush catalog, lock vaults, safe eject", category: "Security", keywords: "usb eject close", icon: Usb, run: onPrepareUnplug },
      { id: "act-theme", label: `Switch to ${theme === "dark" ? "light" : "dark"} theme`, category: "Actions", shortcut: "t", keywords: "color dark light mode", icon: theme === "dark" ? Sun : Moon, run: onToggleTheme },
      { id: "act-sidebar", label: "Toggle sidebar", category: "Actions", shortcut: "[", keywords: "collapse expand nav", icon: PanelLeft, run: onToggleSidebar },
      { id: "act-shortcuts", label: "Keyboard shortcuts", category: "Actions", shortcut: "?", keywords: "hotkeys help", icon: Keyboard, run: onOpenShortcuts },
    ],
    [onSelectPage, onLockAll, onToggleTheme, onToggleSidebar, onOpenShortcuts, onPrepareUnplug, theme],
  );

  const typed = query.trim();

  useEffect(() => {
    if (open) void loadGames().catch(() => {});
  }, [open]);

  // Files and folders, a moment after typing stops.
  useEffect(() => {
    if (!open || typed.length < 2) return setFound({ ...NOTHING, text: "" });
    let on = true;
    const timer = setTimeout(() => {
      quickFind(typed)
        .then((r) => on && setFound({ ...r, text: typed }))
        .catch(() => {});
    }, 130);
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [open, typed]);

  const filtered = useMemo(() => {
    const q = typed.toLowerCase();
    if (!q) return items;
    const words = parseQuery(typed);
    const toPlay: CommandItem[] = (games ?? [])
      .filter((g) => matchesQuery(words, g.name, g.name))
      .sort((a, b) => rankMatch(words, a.name) - rankMatch(words, b.name) || (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0))
      .slice(0, 4)
      .map((g) => ({
        id: `game-${g.id}`,
        label: g.name,
        hint: g.state === "ready" ? undefined : g.state === "away" ? "Its drive isn't plugged in" : "Not found where it was",
        category: "Games",
        marked: true,
        icon: Play,
        picture: <GamePictureBox game={g} small className="w-7 h-7 rounded-md shrink-0" />,
        run: () =>
          void playGame(g.id)
            .then((now) => {
              keepGames([now]);
              toast.info(`Starting ${g.name}…`);
            })
            .catch((e) => toast.error(errorMessage(e))),
      }));
    const commands = items.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        (it.hint && it.hint.toLowerCase().includes(q)) ||
        (it.keywords && it.keywords.toLowerCase().includes(q)) ||
        it.category.toLowerCase().includes(q),
    );
    // While the next answer is on its way, keep what still fits.
    const current = found.text === typed;
    const folders: CommandItem[] = found.folders
      .filter((f) => onOpenFolder && (current || matchesQuery(words, f.name, f.name)))
      .map((f) => ({
        id: `folder-${f.volumeId}-${f.path}`,
        label: f.name,
        hint: f.path,
        category: "Folders",
        marked: true,
        icon: FolderTree,
        run: () => onOpenFolder?.(f.volumeId, f.path),
      }));
    const files: CommandItem[] = found.files
      .filter((f) => current || matchesQuery(words, f.name, f.relPath))
      .map((f) => ({
        id: `file-${f.id}`,
        label: f.name,
        hint: f.offline ? `${f.parentPath || "/"} · drive not plugged in` : f.parentPath || "/",
        category: "Files",
        marked: true,
        icon: getKindIcon(f.kind),
        picture: <FileThumb file={f} className="w-7 h-7 rounded-md" />,
        run: () => void openFile(f.id),
      }));
    const all: CommandItem[] =
      onSearch && files.length
        ? [
            {
              id: "see-all",
              label: found.close ? "See all close matches" : `See all ${found.total.toLocaleString()} on the Search page`,
              category: "Files",
              icon: Search,
              run: () => onSearch(typed),
            },
          ]
        : [];
    return [...toPlay, ...commands, ...folders, ...files, ...all];
  }, [items, typed, games, found, onOpenFolder, onSearch, toast]);

  // Keep the chosen line in sight.
  const listRef = useRef<HTMLDivElement>(null);
  const mouseAt = useRef<string | null>(null);
  const byKey = useRef(false);
  useEffect(() => {
    if (!byKey.current) return;
    byKey.current = false;
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [activeIdx]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      mouseAt.current = null;
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const execute = (item: CommandItem) => {
    onClose();
    item.run();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      byKey.current = true;
      setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      byKey.current = true;
      setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === "Enter" && filtered[activeIdx]) {
      e.preventDefault();
      execute(filtered[activeIdx]);
    }
  };

  return (
    <Overlay
      aria-label="Command palette"
      align="top"
      onMouseDown={onClose}
    >
      <div
        className="w-full max-w-lg bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-neutral-800">
          <Search className="w-4 h-4 text-emerald-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a file, folder, game or page…"
            aria-label="Command search"
            className="flex-1 bg-transparent text-sm text-neutral-100 placeholder-neutral-500 outline-none"
          />
          <button
            type="button"
            aria-label="Close command palette"
            onClick={onClose}
            className="p-1 rounded text-neutral-500 hover:text-neutral-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={listRef} className="max-h-[55vh] overflow-y-auto p-2 space-y-0.5" role="listbox">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-neutral-500">{typed.length >= 2 && found.text !== typed ? "Looking…" : "Nothing found."}</div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIdx;
              const heading = item.category !== filtered[idx - 1]?.category && HEADINGS[item.category];
              return (
                <React.Fragment key={item.id}>
                {heading && (
                  <div aria-hidden="true" className="px-3 pt-2 pb-1 text-[11px] font-semibold text-neutral-500">
                    {heading}
                    {item.category === "Files" && found.close && " that come close"}
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseMove={(e) => {
                    // Only a mouse that really moves chooses; not a line that
                    // appears under one lying still.
                    const at = `${e.clientX},${e.clientY}`;
                    if (mouseAt.current !== null && mouseAt.current !== at) setActiveIdx(idx);
                    mouseAt.current = at;
                  }}
                  onClick={() => execute(item)}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
                    active ? "bg-neutral-800 text-neutral-100" : "text-neutral-300 hover:bg-neutral-800/60"
                  }`}
                >
                  <span className="w-7 shrink-0 flex justify-center">
                    {item.picture ?? <Icon className={`w-4 h-4 ${active ? "text-emerald-400" : "text-neutral-400"}`} />}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium truncate">{item.marked && !(item.category === "Files" && found.close) ? <Marked text={item.label} query={typed} /> : item.label}</div>
                    {item.hint && <div className="text-[12px] text-neutral-500 truncate">{item.hint}</div>}
                  </div>
                  {item.shortcut && (
                    <kbd className="px-1.5 py-0.5 rounded bg-neutral-950 border border-neutral-800 text-[11px] font-mono text-neutral-400 shrink-0">
                      {item.shortcut}
                    </kbd>
                  )}
                </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-neutral-800 bg-neutral-950/60 flex items-center justify-between text-[11px] text-neutral-500">
          <span>↑↓ to navigate · Enter to open · Esc to close</span>
          <span className="tabular-nums ">Ctrl+K</span>
        </div>
      </div>
    </Overlay>
  );
};
