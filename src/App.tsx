import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { JobBar } from "./components/JobBar";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { Sidebar } from "./components/Sidebar";
import { Browse } from "./pages/Browse";
import { Compare } from "./pages/Compare";
import { Duplicates } from "./pages/Duplicates";
import { Search } from "./pages/Search";
import { Settings } from "./pages/Settings";
import { Stats } from "./pages/Stats";
import { cancelScan } from "./api";
import { Page, Progress } from "./types";
import { ThemeProvider } from "./context/ThemeContext";

function MainLayout() {
  const [page, setPage] = useState<Page>("browse");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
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
      } else if (e.key === "1") {
        setPage("browse");
      } else if (e.key === "2") {
        setPage("search");
      } else if (e.key === "3") {
        setPage("duplicates");
      } else if (e.key === "4") {
        setPage("compare");
      } else if (e.key === "5") {
        setPage("stats");
      } else if (e.key === "6") {
        setPage("settings");
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [shortcutsOpen]);

  // App-wide error toast: explicit notifications + any unhandled backend error.
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (msg: string) => {
      setToast(msg);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setToast(null), 7000);
    };
    const onNotify = (e: Event) => show((e as CustomEvent<string>).detail);
    const onUnhandled = (e: PromiseRejectionEvent) => {
      const r = e.reason;
      show(r instanceof Error ? r.message : String(r));
    };
    window.addEventListener("arkiv-error", onNotify);
    window.addEventListener("unhandledrejection", onUnhandled);
    return () => {
      window.removeEventListener("arkiv-error", onNotify);
      window.removeEventListener("unhandledrejection", onUnhandled);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // Listen to the Tauri "progress" event emitted by the scanner
  useEffect(() => {
    let unlisten: (() => void) | undefined;

    const setupListener = async () => {
      try {
        if (
          typeof window !== "undefined" &&
          (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
        ) {
          const fn = await listen<Progress>("progress", (event) => {
            const p = event.payload;
            setProgress(p);
            if (p.jobId) setActiveJobId(p.jobId);
            if (p.phase === "completed" || p.phase === "cancelled" || p.phase === "error") {
              setActiveJobId(null);
              // Keep errors visible a little longer so they can be read.
              const delay = p.phase === "error" ? 8000 : 2500;
              setTimeout(
                () => setProgress((cur) => (cur && cur.phase === p.phase && cur.current === p.current ? null : cur)),
                delay
              );
            }
          });
          unlisten = fn;
        }
      } catch (err) {
        console.warn("Tauri event listener registration bypassed in browser mode:", err);
      }
    };

    setupListener();

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleCancelJob = async () => {
    if (activeJobId) {
      await cancelScan(activeJobId);
    }
    setProgress(null);
    setActiveJobId(null);
  };

  const renderPageContent = () => {
    switch (page) {
      case "browse":
        return <Browse />;
      case "search":
        return <Search />;
      case "duplicates":
        return <Duplicates />;
      case "compare":
        return <Compare />;
      case "stats":
        return <Stats />;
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

      {/* Persistent JobBar at bottom: hidden when progress is null */}
      <JobBar progress={progress} onCancel={handleCancelJob} />

      {toast && (
        <div
          role="alert"
          className="fixed bottom-14 right-4 z-[60] max-w-md px-3 py-2 rounded-lg border border-red-800 bg-red-950/95 text-red-100 text-xs shadow-xl flex items-start gap-3"
        >
          <span className="flex-1 break-words">{toast}</span>
          <button type="button" onClick={() => setToast(null)} className="opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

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
      <MainLayout />
    </ThemeProvider>
  );
}

export default App;
