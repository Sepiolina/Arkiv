import React, { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { getConfig, setConfig } from "../api";
import { canAnimate } from "../platform";

export type Theme = "dark" | "light";

const savedTheme = (): Theme => {
  try {
    if (localStorage.getItem("arkiv_theme") === "light") return "light";
  } catch {
    /* no storage */
  }
  return "dark";
};

/** Put the colors on the page. Also called before the first draw, so the window never starts in the wrong ones. */
export const applyTheme = (theme: Theme = savedTheme()) => {
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.classList.toggle("light", theme === "light");
  root.classList.toggle("dark", theme === "dark");
};

let changes = 0;
/**
 * Change all colors in one step. Left alone, every button and border would fade
 * at its own speed. Where the viewer can, the old picture fades into the new one.
 */
const switchColors = (run: () => void) => {
  const root = document.documentElement;
  const mine = ++changes;
  root.classList.add("no-transitions");
  const done = () => {
    if (mine === changes) root.classList.remove("no-transitions");
  };
  if (canAnimate() && typeof document.startViewTransition === "function") {
    const t = document.startViewTransition(run);
    t.ready.catch(() => {}); // skipped, e.g. switched again right away
    t.finished.then(done, done);
    return;
  }
  run();
  setTimeout(done, 60);
};

interface ThemeContextValue {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: "dark",
  setTheme: () => {},
  toggleTheme: () => {},
});

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<Theme>(savedTheme);

  // Apply theme to document element
  useLayoutEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem("arkiv_theme", theme);
    } catch {
      /* no storage */
    }
  }, [theme]);

  // Sync with initial config from backend/localStorage on mount
  useEffect(() => {
    getConfig()
      .then((cfg) => {
        if (cfg && (cfg.theme === "light" || cfg.theme === "dark")) {
          setThemeState(cfg.theme as Theme);
        }
      })
      .catch(() => {});
  }, []);

  const setTheme = (newTheme: Theme) => {
    switchColors(() => flushSync(() => setThemeState(newTheme)));
    getConfig()
      .then((cfg) => {
        setConfig({ ...cfg, theme: newTheme }).catch(() => {});
      })
      .catch(() => {
        setConfig({
          portable: false,
          dataDir: "data",
          autoScanOnMount: false,
          theme: newTheme,
        }).catch(() => {});
      });
  };

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
  };

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => useContext(ThemeContext);
