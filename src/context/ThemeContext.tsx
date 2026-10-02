import React, { createContext, useContext, useEffect, useState } from "react";
import { getConfig, setConfig } from "../api";

export type Theme = "dark" | "light";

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
  const [theme, setThemeState] = useState<Theme>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("arkiv_theme");
      if (saved === "light" || saved === "dark") return saved;
    }
    return "dark";
  });

  // Apply theme to document element
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", theme);
    if (theme === "light") {
      root.classList.add("light");
      root.classList.remove("dark");
    } else {
      root.classList.add("dark");
      root.classList.remove("light");
    }
    localStorage.setItem("arkiv_theme", theme);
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
    setThemeState(newTheme);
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
