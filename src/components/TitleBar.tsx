import React, { useCallback, useEffect, useState } from "react";
import { Copy, HardDrive, Minus, Moon, Search, Square, Sun, X } from "lucide-react";
import { isTauri } from "../api";
import { useTheme } from "../context/ThemeContext";

interface TitleBarProps {
  pageLabel?: string | null;
  onOpenCommandPalette?: (() => void) | null;
  onMaximizedChange?: (maximized: boolean) => void;
  showWindowControls?: boolean;
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  onClose?: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  pageLabel,
  onOpenCommandPalette,
  onMaximizedChange,
  showWindowControls,
  onMinimize,
  onToggleMaximize,
  onClose,
}) => {
  const { theme, toggleTheme } = useTheme();
  const inTauri = isTauri();
  const controlsVisible = showWindowControls ?? inTauri;
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!inTauri) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    const syncMaximized = async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        const max = await win.isMaximized();
        if (active) {
          setIsMaximized(max);
          onMaximizedChange?.(max);
        }
        unlisten = await win.onResized(async () => {
          try {
            const next = await win.isMaximized();
            if (active) {
              setIsMaximized(next);
              onMaximizedChange?.(next);
            }
          } catch {
            /* ignore transient window resize errors */
          }
        });
      } catch {
        /* ignore outside native window context */
      }
    };

    void syncMaximized();
    return () => {
      active = false;
      unlisten?.();
    };
  }, [inTauri, onMaximizedChange]);

  const handleMinimize = useCallback(() => {
    if (onMinimize) {
      onMinimize();
      return;
    }
    if (!inTauri) return;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow().minimize()
    );
  }, [onMinimize, inTauri]);

  const handleToggleMaximize = useCallback(() => {
    if (onToggleMaximize) {
      onToggleMaximize();
      return;
    }
    if (!inTauri) return;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      await win.toggleMaximize();
      const next = await win.isMaximized();
      setIsMaximized(next);
      onMaximizedChange?.(next);
    });
  }, [onToggleMaximize, inTauri, onMaximizedChange]);

  const handleClose = useCallback(() => {
    if (onClose) {
      onClose();
      return;
    }
    if (!inTauri) return;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow().close()
    );
  }, [onClose, inTauri]);

  const stopDrag = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  return (
    <header
      id="app-titlebar"
      data-tauri-drag-region
      // In the app, the drag region itself maximizes on double-click. Doing it here too would undo that at once.
      onDoubleClick={!inTauri && onToggleMaximize ? handleToggleMaximize : undefined}
      className="h-9 shrink-0 select-none flex items-center justify-between gap-2 bg-neutral-900 border-b border-neutral-800/90 text-neutral-300 z-40"
    >
      {/* Left: Brand & current page */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 pl-3 min-w-0 shrink-0 sm:w-52"
      >
        <div
          data-tauri-drag-region
          className="w-5 h-5 rounded-md bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0"
        >
          <HardDrive className="w-3 h-3 pointer-events-none" />
        </div>
        <span
          data-tauri-drag-region
          className="text-xs font-semibold tracking-wide text-neutral-100"
        >
          Arkiv
        </span>
        {pageLabel && (
          <>
            <span data-tauri-drag-region className="text-neutral-600 text-[12px]" aria-hidden="true">
              /
            </span>
            <span
              data-tauri-drag-region
              className="text-[12px] font-medium text-neutral-400 truncate max-w-[160px]"
            >
              {pageLabel}
            </span>
          </>
        )}
      </div>

      {/* Center: Command palette trigger pill */}
      <div
        data-tauri-drag-region
        className="flex-1 flex items-center justify-center min-w-0 px-2"
      >
        {onOpenCommandPalette && (
          <button
            type="button"
            id="titlebar-command-trigger"
            onMouseDown={stopDrag}
            onClick={onOpenCommandPalette}
            title="Open command palette (Ctrl+K)"
            className="hidden sm:flex items-center gap-2 h-6 px-3 w-full max-w-xs rounded-md bg-neutral-950/70 hover:bg-neutral-800/80 border border-neutral-800 hover:border-neutral-700 text-[12px] text-neutral-400 hover:text-neutral-200 transition-colors cursor-pointer"
          >
            <Search className="w-3 h-3 shrink-0 text-neutral-500" />
            <span className="truncate flex-1 text-left">Jump to page or action…</span>
            <kbd className="px-1.5 py-px rounded bg-neutral-900 border border-neutral-700/80 text-[11px] font-mono text-neutral-500 shrink-0">
              Ctrl K
            </kbd>
          </button>
        )}
      </div>

      {/* Right: Theme toggle & window controls */}
      <div className="flex items-center h-full shrink-0">
        <button
          type="button"
          id="titlebar-theme-toggle"
          onMouseDown={stopDrag}
          onClick={toggleTheme}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          title={`Switch to ${theme === "dark" ? "light" : "dark"} colors (t)`}
          className="h-full w-9 flex items-center justify-center text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/70 transition-colors cursor-pointer"
        >
          {theme === "dark" ? (
            <Sun className="w-3.5 h-3.5 text-amber-400" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-emerald-500" />
          )}
        </button>

        {controlsVisible && (
          <div className="flex items-center h-full" role="group" aria-label="Window controls">
            <button
              type="button"
              id="titlebar-minimize"
              onMouseDown={stopDrag}
              onClick={handleMinimize}
              aria-label="Minimize window"
              title="Minimize"
              className="h-full w-11 flex items-center justify-center text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/80 transition-colors cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              id="titlebar-maximize"
              onMouseDown={stopDrag}
              onClick={handleToggleMaximize}
              aria-label={isMaximized ? "Restore window" : "Maximize window"}
              title={isMaximized ? "Restore" : "Maximize"}
              className="h-full w-11 flex items-center justify-center text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/80 transition-colors cursor-pointer"
            >
              {isMaximized ? (
                <Copy className="w-3 h-3 scale-x-[-1]" />
              ) : (
                <Square className="w-3 h-3" />
              )}
            </button>
            <button
              type="button"
              id="titlebar-close"
              onMouseDown={stopDrag}
              onClick={handleClose}
              aria-label="Close window"
              title="Close"
              className="h-full w-11 flex items-center justify-center text-neutral-400 hover:bg-red-600 hover:text-white transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
