import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { HealthBanner } from "./components/HealthBanner";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { NAV_GROUPS, Sidebar } from "./components/Sidebar";
import { PageSkeleton } from "./components/Skeleton";
import { StatusBar } from "./components/StatusBar";
import { TitleBar } from "./components/TitleBar";
import { useNarrowWindow } from "./platform";
import { Browse } from "./pages/Browse";
import { Drives } from "./pages/Drives";
import { Search } from "./pages/Search";
import { Tags } from "./pages/Tags";
import { VaultAutoLock } from "./vaultAutoLock";
import { CatalogGate } from "./components/CatalogGate";
import { isTauri, lockAllSecurity, prepareUnplug } from "./api";
import { lazyWithRetry } from "./lazyWithRetry";
import { Page } from "./types";
import { ThemeProvider, useTheme } from "./context/ThemeContext";
import { ToastProvider, useToast } from "./toast";

// Code-split heavy secondary pages to reduce initial bundle parse time on cold start.
const loadCleanUp = () => import("./pages/CleanUp");
const loadCompare = () => import("./pages/Compare");
const loadSettings = () => import("./pages/Settings");
const loadVault = () => import("./pages/Vault");
const loadTransfer = () => import("./pages/Transfer");
const loadOrganize = () => import("./pages/Organize");
const loadHistory = () => import("./pages/History");

const CleanUp = lazyWithRetry(() => loadCleanUp().then((m) => ({ default: m.CleanUp })));
const Compare = lazyWithRetry(() => loadCompare().then((m) => ({ default: m.Compare })));
const Settings = lazyWithRetry(() => loadSettings().then((m) => ({ default: m.Settings })));
const Vault = lazyWithRetry(() => loadVault().then((m) => ({ default: m.Vault })));
const Transfer = lazyWithRetry(() => loadTransfer().then((m) => ({ default: m.Transfer })));
const Organize = lazyWithRetry(() => loadOrganize().then((m) => ({ default: m.Organize })));
const History = lazyWithRetry(() => loadHistory().then((m) => ({ default: m.History })));

/** Number keys follow the sidebar order ("o" for Organize, added later). */
export const PAGE_KEYS: Record<string, Page> = {
  "1": "browse",
  "2": "search",
  "3": "tags",
  o: "organize",
  "4": "cleanup",
  "5": "compare",
  "6": "drives",
  "7": "transfer",
  "8": "vault",
  "9": "history",
  "0": "settings",
};

interface TitleBarSlot {
  pageLabel: string | null;
  onOpenCommandPalette: (() => void) | null;
}

const PAGE_LABELS: Record<Page, string> = (() => {
  const map: Record<string, string> = { settings: "Settings" };
  for (const g of NAV_GROUPS) {
    for (const item of g.items) map[item.id] = item.label;
  }
  return map as Record<Page, string>;
})();

function MainLayout({
  onTitleBarChange,
}: {
  onTitleBarChange: (slot: TitleBarSlot) => void;
}) {
  const [page, setPage] = useState<Page>("browse");
  const { theme, toggleTheme } = useTheme();
  const toast = useToast();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Cross-page navigation: Browse → Tags (with tags preselected) and Tags → Browse (a folder).
  const [tagsInitial, setTagsInitial] = useState<number[] | undefined>(undefined);
  const [browseJump, setBrowseJump] = useState<{ volumeId: number; path: string; nonce: number } | null>(null);
  const [transferPreset, setTransferPreset] = useState<{ source: string; nonce: number } | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("arkiv_sidebar_collapsed") === "true";
    } catch {
      return false;
    }
  });

  // Small or zoomed-in screens: icons only, so the page keeps its room.
  const narrow = useNarrowWindow();
  const [openWhileNarrow, setOpenWhileNarrow] = useState(false);

  const toggleSidebarCollapse = useCallback(() => {
    if (narrow) {
      // Just for now: the usual choice stays as it is for bigger windows.
      setOpenWhileNarrow((open) => !open);
      return;
    }
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("arkiv_sidebar_collapsed", String(next));
      } catch {}
      return next;
    });
  }, [narrow]);

  const openPalette = useCallback(() => setPaletteOpen(true), []);

  // Prefetch lazily-loaded page chunks while idle after mount.
  useEffect(() => {
    const prefetch = () => {
      void loadCleanUp().catch(() => {});
      void loadCompare().catch(() => {});
      void loadSettings().catch(() => {});
      void loadVault().catch(() => {});
      void loadTransfer().catch(() => {});
      void loadOrganize().catch(() => {});
      void loadHistory().catch(() => {});
    };
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(prefetch);
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(prefetch, 1500);
    return () => clearTimeout(timer);
  }, []);

  // Publish active page label and command palette trigger to the outer TitleBar.
  useEffect(() => {
    onTitleBarChange({
      pageLabel: PAGE_LABELS[page] ?? null,
      onOpenCommandPalette: openPalette,
    });
  }, [page, openPalette, onTitleBarChange]);

  useEffect(() => {
    return () => {
      onTitleBarChange({ pageLabel: null, onOpenCommandPalette: null });
    };
  }, [onTitleBarChange]);

  const handleLockAll = useCallback(async () => {
    const res = await lockAllSecurity();
    if (!res.catalogLocked) {
      toast.success("Locked all secure folders.");
    }
  }, [toast]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Command Palette (Ctrl+K / Cmd+K) works even when an input is focused.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }

      // Quick-Lock everything (Ctrl+Shift+L / Cmd+Shift+L) works anywhere.
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        void handleLockAll();
        return;
      }

      const activeEl = document.activeElement;
      const isInput =
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT" ||
          (activeEl as HTMLElement).isContentEditable);

      if (e.key === "Escape") {
        if (paletteOpen) {
          setPaletteOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
        }
        return;
      }

      if (isInput || paletteOpen) return;

      if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      } else if (e.key === "[" || (e.ctrlKey && e.key.toLowerCase() === "b")) {
        e.preventDefault();
        toggleSidebarCollapse();
      } else if (e.key === "t" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        toggleTheme();
      } else if (e.key === "/") {
        // Focus the current page's filter box, if it has one.
        const box = document.querySelector<HTMLInputElement>("[data-page-filter]");
        if (box) {
          e.preventDefault();
          box.focus();
          box.select();
        }
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && PAGE_KEYS[e.key]) {
        setPage(PAGE_KEYS[e.key]);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [shortcutsOpen, paletteOpen, toggleTheme, toggleSidebarCollapse, handleLockAll]);

  const renderPageContent = () => {
    switch (page) {
      case "browse":
        return (
          <Browse
            jumpTo={browseJump}
            onShowTagsEverywhere={(ids) => {
              setTagsInitial(ids);
              setPage("tags");
            }}
          />
        );
      case "tags":
        return (
          <Tags
            initialTagIds={tagsInitial}
            onOpenFolder={(volumeId, path) => {
              setBrowseJump({ volumeId, path, nonce: Date.now() });
              setPage("browse");
            }}
          />
        );
      case "search":
        return <Search />;
      case "organize":
        return <Organize onGoDrives={() => setPage("drives")} />;
      case "cleanup":
        return <CleanUp />;
      case "compare":
        return <Compare />;
      case "drives":
        return (
          <Drives
            onOpen={(volumeId, path) => {
              setBrowseJump({ volumeId, path, nonce: Date.now() });
              setPage("browse");
            }}
            onTransfer={(source) => {
              setTransferPreset({ source, nonce: Date.now() });
              setPage("transfer");
            }}
          />
        );
      case "transfer":
        return <Transfer preset={transferPreset} onWipeDrive={() => setPage("drives")} />;
      case "vault":
        return <Vault />;
      case "history":
        return <History />;
      case "settings":
        return <Settings />;
      default:
        return null;
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 w-full overflow-hidden bg-neutral-950 text-neutral-100 font-sans transition-colors duration-150">
      {/* Main split: Sidebar + current page */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Sidebar
          currentPage={page}
          onSelectPage={setPage}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenCommandPalette={() => setPaletteOpen(true)}
          isCollapsed={narrow ? !openWhileNarrow : sidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapse}
        />
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-neutral-950">
          <HealthBanner onOpenSettings={() => setPage("settings")} />
          <ErrorBoundary key={page} label={PAGE_LABELS[page]}>
            <Suspense fallback={<PageSkeleton />}>
              <div key={page} className="page-enter flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden">
                {renderPageContent()}
              </div>
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      <VaultAutoLock />

      {/* Persistent StatusBar at bottom: health, active jobs, messages */}
      <StatusBar onSelectPage={setPage} />

      {/* Command Palette (Ctrl+K) */}
      <CommandPalette
        open={paletteOpen}
        theme={theme}
        onClose={() => setPaletteOpen(false)}
        onSelectPage={setPage}
        onLockAll={() => void handleLockAll()}
        onToggleTheme={toggleTheme}
        onToggleSidebar={toggleSidebarCollapse}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onPrepareUnplug={() => void prepareUnplug()}
      />

      {/* Global Keyboard Shortcuts Modal */}
      <ShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />
    </div>
  );
}

function AppShell() {
  const [slot, setSlot] = useState<TitleBarSlot>({
    pageLabel: null,
    onOpenCommandPalette: null,
  });
  const [isMaximized, setIsMaximized] = useState(false);
  const inTauri = useMemo(() => isTauri(), []);

  return (
    <div
      className={`flex flex-col h-screen w-screen overflow-hidden bg-neutral-950 text-neutral-100 font-sans transition-colors duration-150 ${
        inTauri && !isMaximized ? "border border-neutral-800/90" : ""
      }`}
    >
      <TitleBar
        pageLabel={slot.pageLabel}
        onOpenCommandPalette={slot.onOpenCommandPalette}
        onMaximizedChange={setIsMaximized}
      />
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <CatalogGate>
          <MainLayout onTitleBarChange={setSlot} />
        </CatalogGate>
      </div>
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AppShell />
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
