import React, { useState } from "react";
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderOpen,
  FolderTree,
  GitCompare,
  HardDrive,
  Keyboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings as SettingsIcon,
  Sun,
  Tags,
} from "lucide-react";
import { Page } from "../types";
import { useTheme } from "../context/ThemeContext";
import { openAppDirectory } from "../api";

interface SidebarProps {
  currentPage: Page;
  onSelectPage: (page: Page) => void;
  onOpenShortcuts?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
}

interface NavItem {
  id: Page;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  shortcut: string;
}

const NAV_ITEMS: NavItem[] = [
  { id: "browse", label: "Browse", icon: FolderTree, shortcut: "1" },
  { id: "tags", label: "Tags", icon: Tags, shortcut: "2" },
  { id: "search", label: "Search", icon: Search, shortcut: "3" },
  { id: "duplicates", label: "Duplicates", icon: Copy, shortcut: "4" },
  { id: "compare", label: "Compare", icon: GitCompare, shortcut: "5" },
  { id: "stats", label: "Stats", icon: BarChart3, shortcut: "6" },
  { id: "settings", label: "Settings", icon: SettingsIcon, shortcut: "7" },
];

export const Sidebar: React.FC<SidebarProps> = ({
  currentPage,
  onSelectPage,
  onOpenShortcuts,
  isCollapsed: controlledCollapsed,
  onToggleCollapse: controlledToggle,
}) => {
  const { theme, toggleTheme } = useTheme();

  // Internal collapse state persisted to localStorage if not strictly controlled
  const [internalCollapsed, setInternalCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("arkiv_sidebar_collapsed") === "true";
    } catch {
      return false;
    }
  });

  const isCollapsed = controlledCollapsed !== undefined ? controlledCollapsed : internalCollapsed;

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

  return (
    <aside
      id="sidebar-container"
      className={`${
        isCollapsed ? "w-16" : "w-60"
      } bg-neutral-900 border-r border-neutral-800 flex flex-col justify-between shrink-0 select-none text-neutral-300 transition-all duration-200 ease-in-out relative group`}
    >
      <div>
        {/* Header / Logo / Collapse Button */}
        <div className="h-14 px-3 flex items-center justify-between border-b border-neutral-800">
          {!isCollapsed ? (
            <>
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded bg-neutral-800 border border-neutral-700 flex items-center justify-center text-emerald-400 shrink-0">
                  <HardDrive className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold tracking-wider text-neutral-100 uppercase truncate">
                    Arkiv
                  </div>
                  <div className="text-[10px] text-neutral-400 font-mono tracking-tight truncate">
                    Portable Catalog
                  </div>
                </div>
              </div>
              <button
                type="button"
                id="sidebar-collapse-btn"
                onClick={handleToggle}
                title="Collapse sidebar ([)"
                className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer shrink-0 ml-1"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </>
          ) : (
            <div className="w-full flex items-center justify-center">
              <button
                type="button"
                id="sidebar-expand-btn"
                onClick={handleToggle}
                title="Expand sidebar ([)"
                className="w-9 h-9 rounded-md bg-neutral-800/80 hover:bg-neutral-800 border border-neutral-700 hover:border-neutral-600 flex items-center justify-center text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer"
              >
                <HardDrive className="w-4 h-4 group-hover:hidden" />
                <PanelLeftOpen className="w-4 h-4 hidden group-hover:inline-block text-neutral-300" />
              </button>
            </div>
          )}
        </div>

        {/* Navigation Items */}
        <nav className="p-2 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = currentPage === item.id;
            return (
              <button
                key={item.id}
                id={`nav-item-${item.id}`}
                onClick={() => onSelectPage(item.id)}
                title={isCollapsed ? `${item.label} (${item.shortcut})` : undefined}
                className={`w-full flex items-center rounded-md text-xs font-medium transition-colors ${
                  isCollapsed ? "justify-center p-2.5" : "gap-3 px-3 py-2 text-left"
                } ${
                  isActive
                    ? "bg-neutral-800 text-neutral-100 shadow-sm border border-neutral-700/60"
                    : "hover:bg-neutral-800/60 text-neutral-400 hover:text-neutral-200"
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? "text-emerald-400" : "text-neutral-400"
                  }`}
                />
                {!isCollapsed && (
                  <span className="truncate flex-1">{item.label}</span>
                )}
                {!isCollapsed && (
                  <span className="text-[10px] text-neutral-400 font-mono opacity-60">
                    {item.shortcut}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Footer / Controls */}
      <div className="p-2.5 border-t border-neutral-800 text-[11px] text-neutral-400">
        {!isCollapsed ? (
          <div className="flex items-center justify-between">
            <span
              className="flex items-center gap-1.5 text-[10px]"
              title="Your catalog is stored on this computer and works without an internet connection. Every change is saved as you make it."
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
              Saved locally
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => openAppDirectory().catch(() => {})}
                id="sidebar-open-app-dir-button"
                title="Open Application Directory in File Manager"
                className="p-1 rounded hover:bg-neutral-800 text-neutral-400 hover:text-emerald-400 transition-colors cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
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
                title={`Switch to ${theme === "dark" ? "Light" : "Dark"} mode (t)`}
                className="p-1 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-200 transition-colors cursor-pointer"
              >
                {theme === "dark" ? (
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <Moon className="w-3.5 h-3.5 text-emerald-500" />
                )}
              </button>
              <span className="font-mono text-[10px] text-neutral-400 ml-1">v0.2.0</span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => openAppDirectory().catch(() => {})}
              id="sidebar-open-app-dir-button-collapsed"
              title="Open Application Directory in File Manager"
              className="p-1.5 rounded hover:bg-neutral-800 text-neutral-400 hover:text-emerald-400 transition-colors cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              id="sidebar-theme-toggle-collapsed"
              title={`Switch to ${theme === "dark" ? "Light" : "Dark"} mode (t)`}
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
            <span
              title="Offline Catalog DB Active"
              className="w-2 h-2 rounded-full bg-emerald-500 inline-block my-0.5"
            />
          </div>
        )}
      </div>
    </aside>
  );
};
