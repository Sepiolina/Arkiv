import React, { useEffect, useState } from "react";
import {
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  Command,
  FolderLock,
  FolderOpen,
  FolderTree,
  Gamepad2,
  GitCompare,
  HardDrive,
  History,
  Images,
  Keyboard,
  Laptop,
  Lock,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings as SettingsIcon,
  Shapes,
  Sparkles,
  Sun,
  Tags,
  Usb,
} from "lucide-react";
import { Page, StorageInfo } from "../types";
import { useTheme } from "../context/ThemeContext";
import { getCatalogStatus, getStorageInfo, isTauri, lockAllSecurity, openAppDirectory, prepareUnplug } from "../api";
import { useTransfer } from "../transferStore";
import { useTidy } from "../tidyStore";
import { version } from "../../package.json";

interface SidebarProps {
  currentPage: Page;
  onSelectPage: (page: Page) => void;
  onOpenShortcuts?: () => void;
  onOpenCommandPalette?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
}

interface NavItem {
  id: Page;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  shortcut: string;
}

/** Navigation grouped by what you are doing. */
export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Files",
    items: [
      { id: "browse", label: "Library", icon: FolderTree, shortcut: "1" },
      { id: "search", label: "Search", icon: Search, shortcut: "2" },
      { id: "tags", label: "Tags", icon: Tags, shortcut: "3" },
      { id: "gallery", label: "Gallery", icon: Images, shortcut: "v" },
    ],
  },
  {
    label: "Play",
    items: [{ id: "games", label: "Games", icon: Gamepad2, shortcut: "g" }],
  },
  {
    label: "Tidy up",
    items: [
      { id: "organize", label: "Organize", icon: Shapes, shortcut: "o" },
      { id: "cleanup", label: "Clean up", icon: Sparkles, shortcut: "4" },
      { id: "compare", label: "Compare", icon: GitCompare, shortcut: "5" },
    ],
  },
  {
    label: "Manage",
    items: [
      { id: "drives", label: "Drives", icon: HardDrive, shortcut: "6" },
      { id: "transfer", label: "Transfer", icon: ArrowRightLeft, shortcut: "7" },
      { id: "vault", label: "Secure folders", icon: FolderLock, shortcut: "8" },
      { id: "history", label: "History", icon: History, shortcut: "9" },
    ],
  },
];

const SETTINGS_ITEM: NavItem = { id: "settings", label: "Settings", icon: SettingsIcon, shortcut: "0" };

export const Sidebar: React.FC<SidebarProps> = ({
  currentPage,
  onSelectPage,
  onOpenShortcuts,
  onOpenCommandPalette,
  isCollapsed: controlledCollapsed,
  onToggleCollapse: controlledToggle,
}) => {
  const { theme, toggleTheme } = useTheme();
  const transfer = useTransfer();
  const tp = transfer.running?.progress;
  const transferPct = transfer.running ? (tp && tp.bytesTotal ? Math.floor((tp.bytesDone / tp.bytesTotal) * 100) : 0) : null;
  const tidy = useTidy();
  const tdp = tidy.running?.progress;
  const tidyPct = tidy.running ? (tdp && tdp.total ? Math.floor((tdp.done / tdp.total) * 100) : 0) : null;
  /** Pages with a job running, and how far along it is. */
  const busy: Partial<Record<Page, number | null>> = { transfer: transferPct, organize: tidyPct };

  // Internal collapse state persisted to localStorage if not strictly controlled
  const [internalCollapsed, setInternalCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("arkiv_sidebar_collapsed") === "true";
    } catch {
      return false;
    }
  });

  const isCollapsed = controlledCollapsed !== undefined ? controlledCollapsed : internalCollapsed;

  // Where the catalog lives: on this computer, or portable (next to the app,
  // e.g. on a USB stick or external SSD).
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [catalogEncrypted, setCatalogEncrypted] = useState(false);
  useEffect(() => {
    getStorageInfo()
      .then(setStorage)
      .catch(() => setStorage(null));
    getCatalogStatus()
      .then((s) => setCatalogEncrypted(!!s.encrypted && !s.browserPreview))
      .catch(() => setCatalogEncrypted(false));
  }, []);
  const portable = !!storage?.isPortable;

  const handleToggle = () => {
    if (controlledToggle) {
      controlledToggle();
    } else {
      setInternalCollapsed((prev) => {
        const next = !prev;
        try {
          localStorage.setItem("arkiv_sidebar_collapsed", String(next));
        } catch {}
        return next;
      });
    }
  };

  // Words fade and get cut off by the moving edge; icons stay where they are.
  const label = `whitespace-nowrap transition-opacity duration-150 ${isCollapsed ? "opacity-0" : ""}`;

  return (
    <aside
      id="sidebar-container"
      className={`${
        isCollapsed ? "w-16" : "w-60"
      } bg-neutral-900 border-r border-neutral-800 flex flex-col justify-between shrink-0 select-none text-neutral-300 overflow-hidden transition-[width] duration-200 relative group`}
    >
      <div className="flex-1 min-h-0 flex flex-col">
        {/* Header / Collapse Button (brand lives in the top TitleBar) */}
        <div className="relative h-11 shrink-0 border-b border-neutral-800/80">
          <span
            aria-hidden={isCollapsed || undefined}
            className={`absolute left-4 top-1/2 -translate-y-1/2 text-[11px] font-semibold uppercase tracking-widest text-neutral-500 ${label}`}
          >
            Navigation
          </span>
          {/* Sits at the edge and rides along with it. */}
          <button
            type="button"
            id={isCollapsed ? "sidebar-expand-btn" : "sidebar-collapse-btn"}
            onClick={handleToggle}
            title={isCollapsed ? "Expand sidebar ([)" : "Collapse sidebar ([)"}
            aria-expanded={!isCollapsed}
            className="absolute right-[15px] top-1/2 -translate-y-1/2 w-8 h-8 rounded-md flex items-center justify-center text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            {isCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        </div>

        {/* Navigation, grouped by task. Scrolls when the window is short. */}
        <nav className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-2 space-y-3 [@media(max-height:560px)]:space-y-0.5" aria-label="Main">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="space-y-0.5">
              {/* Same height open or closed, so nothing below moves. */}
              <div className="relative px-3 pb-0.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
                <span className={label}>{group.label}</span>
                <span
                  aria-hidden="true"
                  className={`absolute left-3 w-6 top-1/2 border-t border-neutral-800 transition-opacity duration-200 ${isCollapsed ? "" : "opacity-0"}`}
                />
              </div>
              {group.items.map(renderItem)}
            </div>
          ))}
          <div className="pt-1 border-t border-neutral-800/80">{renderItem(SETTINGS_ITEM)}</div>
        </nav>
      </div>
      {renderFooter()}
    </aside>
  );

  function renderItem(item: NavItem) {
            const Icon = item.icon;
            const isActive = currentPage === item.id;
            return (
              <button
                key={item.id}
                id={`nav-item-${item.id}`}
                onClick={() => onSelectPage(item.id)}
                aria-current={isActive ? "page" : undefined}
                title={isCollapsed ? `${item.label} (${item.shortcut})` : undefined}
                className={`relative w-full flex items-center gap-3 pl-[15px] pr-3 py-2 [@media(max-height:560px)]:py-[5px] text-left overflow-hidden rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  isActive
                    ? "bg-emerald-950/50 text-neutral-100 shadow-xs border border-emerald-800/60"
                    : "hover:bg-neutral-800/60 text-neutral-400 hover:text-neutral-200 border border-transparent"
                }`}
              >
                {!isCollapsed && isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-4 rounded-full bg-emerald-400"
                  />
                )}
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? "text-emerald-400" : "text-neutral-400"
                  }`}
                />
                <span className={`flex-1 ${label}`}>{item.label}</span>
                {busy[item.id] != null ? (
                  <span className={`tabular-nums text-[11px] text-emerald-400 ${label}`} aria-label={`${item.label} ${busy[item.id]}% done`}>
                    {busy[item.id]}%
                  </span>
                ) : (
                  <kbd className={`px-1 py-px rounded bg-neutral-950/60 border border-neutral-800/90 text-[11px] text-neutral-500 font-mono leading-none ${label}`}>
                    {item.shortcut}
                  </kbd>
                )}
              </button>
            );
  }

  function renderFooter() {
    const statusText = portable ? "Portable" : "On this computer";
    const statusTitle = portable
      ? `Arkiv and its catalog run from ${storage?.homeDir || "this drive"}. Everything is saved as you go; use “Unplug” before removing the drive.`
      : "Your catalog is stored on this computer and works offline. Everything is saved as you go.";
    const StatusIcon = portable ? Usb : Laptop;
    return (
      <div className="shrink-0 p-2.5 [@media(max-height:560px)]:p-1 border-t border-neutral-800 text-[12px] text-neutral-400">
        {!isCollapsed ? (
          <div className="foot-in w-[219px] [@media(max-height:560px)]:w-[230px] flex flex-col gap-2 rounded-lg bg-neutral-950/60 border border-neutral-800/80 p-2">
            <div className="flex items-center justify-between gap-2" title={statusTitle}>
              <span className="flex items-center gap-1.5 min-w-0 text-[12px] text-neutral-300">
                <StatusIcon className={`w-3.5 h-3.5 shrink-0 ${portable ? "text-emerald-400" : "text-neutral-500"}`} />
                <span className="truncate">
                  {statusText}
                  {portable && storage?.homeDir && (
                    <span className="text-neutral-500"> · {shortPath(storage.homeDir)}</span>
                  )}
                </span>
              </span>
              {portable && (
                <button
                  type="button"
                  id="sidebar-unplug"
                  onClick={() => void prepareUnplug()}
                  title="Save and close the catalog so this drive can be removed"
                  className="shrink-0 px-2 py-0.5 rounded border border-neutral-700 text-[11px] text-neutral-300 hover:text-neutral-100 hover:border-emerald-600 transition-colors cursor-pointer"
                >
                  Unplug
                </button>
              )}
            </div>
            {/* Short window: room for the pages first. All of these are elsewhere too, except the lock. */}
            <div className={`flex items-center justify-between ${catalogEncrypted ? "" : "[@media(max-height:560px)]:hidden"}`}>
              <div className="flex items-center gap-1">
                {onOpenCommandPalette && (
                  <button
                    type="button"
                    onClick={onOpenCommandPalette}
                    id="sidebar-command-palette-button"
                    title="Find anything (Ctrl+K)"
                    className="p-1 rounded hover:bg-neutral-800 text-neutral-400 hover:text-emerald-400 transition-colors cursor-pointer"
                  >
                    <Command className="w-3.5 h-3.5" />
                  </button>
                )}
                {catalogEncrypted && (
                  <button
                    type="button"
                    onClick={() => void lockAllSecurity()}
                    id="sidebar-quick-lock-button"
                    title="Lock catalog & secure folders (Ctrl+Shift+L)"
                    className="p-1 rounded hover:bg-neutral-800 text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5" />
                  </button>
                )}
                {isTauri() && (
                  <button
                    type="button"
                    onClick={() => openAppDirectory().catch(() => {})}
                    id="sidebar-open-app-dir-button"
                    title="Open Arkiv's folder"
                    className="p-1 rounded hover:bg-neutral-800 text-neutral-400 hover:text-emerald-400 transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                  </button>
                )}
                {onOpenShortcuts && (
                  <button
                    type="button"
                    onClick={onOpenShortcuts}
                    id="sidebar-shortcuts-button"
                    title="Keyboard shortcuts (?)"
                    className="p-1 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-200 transition-colors cursor-pointer"
                  >
                    <Keyboard className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleTheme}
                  id="sidebar-theme-toggle"
                  title={`Switch to ${theme === "dark" ? "light" : "dark"} colors (t)`}
                  className="p-1 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-200 transition-colors cursor-pointer"
                >
                  {theme === "dark" ? (
                    <Sun className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <Moon className="w-3.5 h-3.5 text-emerald-500" />
                  )}
                </button>
              </div>
              <span className="tabular-nums text-[11px] text-neutral-500">v{version}</span>
            </div>
          </div>
        ) : (
          <div className="foot-in flex flex-col items-center gap-2 [@media(max-height:560px)]:gap-0 [@media(max-height:560px)]:[&>:not(#sidebar-unplug-collapsed)]:hidden">
            <span title={`${statusText}. ${statusTitle}`}>
              <StatusIcon className={`w-3.5 h-3.5 ${portable ? "text-emerald-400" : "text-neutral-500"}`} />
            </span>
            {portable && (
              <button
                type="button"
                id="sidebar-unplug-collapsed"
                onClick={() => void prepareUnplug()}
                title="Unplug: save and close the catalog so this drive can be removed"
                className="p-1.5 rounded hover:bg-neutral-800 text-neutral-400 hover:text-emerald-400"
              >
                <Usb className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              id="sidebar-theme-toggle-collapsed"
              title={`Switch to ${theme === "dark" ? "light" : "dark"} colors (t)`}
              className="p-1.5 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-200 transition-colors cursor-pointer"
            >
              {theme === "dark" ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-emerald-500" />
              )}
            </button>
            {onOpenShortcuts && (
              <button
                type="button"
                onClick={onOpenShortcuts}
                id="sidebar-shortcuts-button-collapsed"
                title="Keyboard shortcuts (?)"
                className="p-1.5 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-200 transition-colors cursor-pointer"
              >
                <Keyboard className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
};

/** Last two parts of a path ("E:\Tools\Arkiv" -> "Tools/Arkiv"). */
const shortPath = (p: string) => {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length <= 2 ? p : `…/${parts.slice(-2).join("/")}`;
};
