import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRightLeft,
  FolderLock,
  FolderTree,
  GitCompare,
  HardDrive,
  History,
  Keyboard,
  Lock,
  Moon,
  PanelLeft,
  Search,
  Settings,
  Shapes,
  Sparkles,
  Sun,
  Tags,
  Usb,
  X,
} from "lucide-react";
import type { Page } from "../types";

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  category: "Navigation" | "Security" | "Actions";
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
}

/**
 * Keyboard-first Command Palette (Ctrl+K / Cmd+K) for instant page navigation
 * and quick security/workspace actions.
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
}) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo<CommandItem[]>(
    () => [
      { id: "go-browse", label: "Library", hint: "Browse cataloged files & folders", category: "Navigation", shortcut: "1", keywords: "files folders home", icon: FolderTree, run: () => onSelectPage("browse") },
      { id: "go-search", label: "Search", hint: "Search files across every drive", category: "Navigation", shortcut: "2", keywords: "find query filter", icon: Search, run: () => onSelectPage("search") },
      { id: "go-tags", label: "Tags", hint: "Browse & organize by tags", category: "Navigation", shortcut: "3", keywords: "labels categories", icon: Tags, run: () => onSelectPage("tags") },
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        (it.hint && it.hint.toLowerCase().includes(q)) ||
        (it.keywords && it.keywords.toLowerCase().includes(q)) ||
        it.category.toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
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
      setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === "Enter" && filtered[activeIdx]) {
      e.preventDefault();
      execute(filtered[activeIdx]);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] p-4 bg-black/60 backdrop-blur-xs"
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
            placeholder="Jump to a page or run an action (e.g. Lock, 2FA, Transfer)…"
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

        <div className="max-h-[55vh] overflow-y-auto p-2 space-y-0.5" role="listbox">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-neutral-500">No matching commands.</div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => execute(item)}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
                    active ? "bg-neutral-800 text-neutral-100" : "text-neutral-300 hover:bg-neutral-800/60"
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? "text-emerald-400" : "text-neutral-400"}`} />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium truncate">{item.label}</div>
                    {item.hint && <div className="text-[11px] text-neutral-500 truncate">{item.hint}</div>}
                  </div>
                  {item.shortcut && (
                    <kbd className="px-1.5 py-0.5 rounded bg-neutral-950 border border-neutral-800 text-[10px] font-mono text-neutral-400 shrink-0">
                      {item.shortcut}
                    </kbd>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-neutral-800 bg-neutral-950/60 flex items-center justify-between text-[10px] text-neutral-500">
          <span>↑↓ to navigate · Enter to run · Esc to close</span>
          <span className="font-mono">Ctrl+K</span>
        </div>
      </div>
    </div>
  );
};
