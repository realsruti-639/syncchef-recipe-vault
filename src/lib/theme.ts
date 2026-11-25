import { useEffect, useState } from "react";

export type AppTheme = "light" | "dark";

const THEME_STORAGE_KEY = "syncchef_theme_v1";
const THEME_CHANGE_EVENT = "syncchef:theme-updated";

export function readStoredTheme(): AppTheme {
  if (typeof window === "undefined") return "light";
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return raw === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function applyThemeToDom(theme: AppTheme) {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.style.colorScheme = theme;
}

export function writeStoredTheme(theme: AppTheme) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore storage errors
  }
  applyThemeToDom(theme);
  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT));
}

export function useTheme() {
  const [theme, setTheme] = useState<AppTheme>(() => readStoredTheme());

  useEffect(() => {
    const sync = () => {
      const current = readStoredTheme();
      setTheme(current);
      applyThemeToDom(current);
    };
    sync();
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  function toggleTheme() {
    const next: AppTheme = theme === "dark" ? "light" : "dark";
    writeStoredTheme(next);
  }

  return {
    theme,
    isDark: theme === "dark",
    setTheme: writeStoredTheme,
    toggleTheme,
  };
}
