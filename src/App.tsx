import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { HealthBanner } from "./components/HealthBanner";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { KeepAlive } from "./components/KeepAlive";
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
import { forgetGames } from "./gamesStore";
import { lazyWithRetry } from "./lazyWithRetry";
import { Page } from "./types";
import { ThemeProvider, useTheme } from "./context/ThemeContext";
import { QuickLook } from "./components/QuickLook";
import { ToastProvider, useToast } from "./toast";

// Code-split heavy secondary pages to reduce initial bundle parse time on cold start.

const CleanUp = lazyWithRetry(() => import("./pages/CleanUp"), (m) => m.CleanUp);
const Compare = lazyWithRetry(() => import("./pages/Compare"), (m) => m.Compare);
const Settings = lazyWithRetry(() => import("./pages/Settings"), (m) => m.Settings);
const Vault = lazyWithRetry(() => import("./pages/Vault"), (m) => m.Vault);
const Transfer = lazyWithRetry(() => import("./pages/Transfer"), (m) => m.Transfer);
const Organize = lazyWithRetry(() => import("./pages/Organize"), (m) => m.Organize);
const Games = lazyWithRetry(() => import("./pages/Games"), (m) => m.Games);
const Gallery = lazyWithRetry(() => import("./pages/Gallery"), (m) => m.Gallery);
const History = lazyWithRetry(() => import("./pages/History"), (m) => m.History);

/** These start fresh each time: Settings re-reads everything, and nothing decrypted stays around. */
const NOT_KEPT: ReadonlySet<Page> = new Set<Page>(["vault", "settings"]);

/** Number keys follow the sidebar order ("v", "g" and "o" were added later). */
export const PAGE_KEYS: Record<string, Page> = {
  "1": "browse",
  "2": "search",
  "3": "tags",
  v: "gallery",
  g: "games",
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
  // Pages stay open once visited, so going back is instant and nothing is lost.
  const [opened, setOpened] = useState<readonly Page[]>(["browse"]);
  if (!opened.includes(page)) setOpened([...opened, page]);
  const { theme, toggleTheme } = useTheme();
  const toast = useToast();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Cross-page navigation: Browse → Tags (with tags preselected) and Tags → Browse (a folder).
  const [tagsInitial, setTagsInitial] = useState<{ ids: number[]; nonce: number } | null>(null);
  const [browseJump, setBrowseJump] = useState<{ volumeId: number; path: string; nonce: number } | null>(null);
  const [searchPreset, setSearchPreset] = useState<{ text: string; nonce: number } | null>(null);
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
      for (const p of [CleanUp, Compare, Settings, Vault, Transfer, Organize, History, Games, Gallery]) void p.preload().catch(() => {});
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
      // While a dialog is open, only its own keys count.
      const dialogOpen = !paletteOpen && !shortcutsOpen && !!document.querySelector('[aria-modal="true"]');

      // Command Palette (Ctrl+K / Cmd+K) works even when an input is focused.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!dialogOpen) setPaletteOpen((prev) => !prev);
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

      if (isInput || paletteOpen || dialogOpen) return;

      if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      } else if (shortcutsOpen) {
        return;
      } else if (e.key === "[" || (e.ctrlKey && e.key.toLowerCase() === "b")) {
        e.preventDefault();
        toggleSidebarCollapse();
      } else if (e.key === "t" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        toggleTheme();
      } else if (e.key === "/") {
        // Focus the current page's filter box, if it has one.
        const box = Array.from(document.querySelectorAll<HTMLInputElement>("[data-page-filter]")).find(
          (el) => !el.closest("[data-page-hidden]"),
        );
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

  // Made once, so switching pages doesn't redraw the ones in the background.
  const openFolder = useCallback((volumeId: number, path: string) => {
    setBrowseJump({ volumeId, path, nonce: Date.now() });
    setPage("browse");
  }, []);
  const showTags = useCallback((ids: number[]) => {
    setTagsInitial({ ids, nonce: Date.now() });
    setPage("tags");
  }, []);
  const copyFrom = useCallback((source: string) => {
    setTransferPreset({ source, nonce: Date.now() });
    setPage("transfer");
  }, []);
  const searchFor = useCallback((text: string) => {
    setSearchPreset({ text, nonce: Date.now() });
    setPage("search");
  }, []);
  // The list of games goes when the app's screens go.
  useEffect(() => forgetGames, []);
  const goDrives = useCallback(() => setPage("drives"), []);
  const pages: Record<Page, React.ReactNode> = {
    browse: useMemo(() => <Browse jumpTo={browseJump} onShowTagsEverywhere={showTags} />, [browseJump, showTags]),
    tags: useMemo(
      () => <Tags initialTagIds={tagsInitial?.ids} initialNonce={tagsInitial?.nonce} onOpenFolder={openFolder} />,
      [tagsInitial, openFolder],
    ),
    search: useMemo(() => <Search preset={searchPreset} onOpenFolder={openFolder} />, [searchPreset, openFolder]),
    gallery: useMemo(() => <Gallery />, []),
    games: useMemo(() => <Games />, []),
    organize: useMemo(() => <Organize onGoDrives={goDrives} />, [goDrives]),
    cleanup: useMemo(() => <CleanUp />, []),
    compare: useMemo(() => <Compare />, []),
    drives: useMemo(() => <Drives onOpen={openFolder} onTransfer={copyFrom} />, [openFolder, copyFrom]),
    transfer: useMemo(() => <Transfer preset={transferPreset} onWipeDrive={goDrives} />, [transferPreset, goDrives]),
    vault: useMemo(() => <Vault />, []),
    history: useMemo(() => <History />, []),
    settings: useMemo(() => <Settings />, []),
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 w-full overflow-hidden bg-neutral-950 text-neutral-100 font-sans">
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
          <div className="relative flex-1 min-h-0 min-w-0">
            {opened
              .filter((p) => p === page || !NOT_KEPT.has(p))
              .map((p) => (
                <KeepAlive key={p} active={p === page}>
                  <ErrorBoundary label={PAGE_LABELS[p]} resetKey={p === page}>
                    <Suspense fallback={<PageSkeleton />}>{pages[p]}</Suspense>
                  </ErrorBoundary>
                </KeepAlive>
              ))}
          </div>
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
        onOpenFolder={openFolder}
        onSearch={searchFor}
      />

      {/* Global Keyboard Shortcuts Modal */}
      <ShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <QuickLook />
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
      className={`flex flex-col h-screen w-screen overflow-hidden bg-neutral-950 text-neutral-100 font-sans ${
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
