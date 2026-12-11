import React, { useEffect, useState } from "react";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { Sidebar } from "./components/Sidebar";
import { Browse } from "./pages/Browse";
import { CleanUp } from "./pages/CleanUp";
import { Compare } from "./pages/Compare";
import { Drives } from "./pages/Drives";
import { History } from "./pages/History";
import { Vault, VaultAutoLock } from "./pages/Vault";
import { Search } from "./pages/Search";
import { Settings } from "./pages/Settings";
import { Tags } from "./pages/Tags";
import { Transfer } from "./pages/Transfer";
import { Organize } from "./pages/Organize";
import { LiveJobBar } from "./components/LiveJobBar";
import { CatalogGate } from "./components/CatalogGate";
import { Page } from "./types";
import { ThemeProvider, useTheme } from "./context/ThemeContext";
import { ToastProvider } from "./toast";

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

function MainLayout() {
  const [page, setPage] = useState<Page>("browse");
  const { toggleTheme } = useTheme();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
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

  const toggleSidebarCollapse = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("arkiv_sidebar_collapsed", String(next));
      } catch {}
      return next;
    });
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isInput =
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT" ||
          (activeEl as HTMLElement).isContentEditable);

      if (e.key === "Escape") {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
        }
        return;
      }

      if (isInput) return;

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
  }, [shortcutsOpen, toggleTheme]);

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
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-neutral-950 text-neutral-100 font-sans transition-colors duration-150">
      {/* Main split: Sidebar + current page */}
      <div className="flex-1 flex overflow-hidden">
        <Sidebar
          currentPage={page}
          onSelectPage={setPage}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          isCollapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapse}
        />
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-neutral-950">
          {renderPageContent()}
        </main>
      </div>

      <VaultAutoLock />

      {/* Persistent JobBar at bottom: hidden when progress is null */}
      <LiveJobBar />

      {/* Global Keyboard Shortcuts Modal */}
      <ShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <CatalogGate>
          <MainLayout />
        </CatalogGate>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
