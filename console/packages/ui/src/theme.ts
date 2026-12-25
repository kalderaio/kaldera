import { useCallback, useEffect, useState } from "react";

export type Theme = "system" | "light" | "dark";
const THEME_KEY = "kal.theme";

/** The theme this browser's user chose, or null when they never chose one. */
export function storedTheme(): Theme | null {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" || t === "system" ? t : null;
  } catch {
    return null;
  }
}

function prefersDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(theme: Theme): void {
  const dark = theme === "dark" || (theme === "system" && prefersDark());
  document.documentElement.classList.toggle("dark", dark);
}

/**
 * The colour theme, stored per browser once the user chooses one; until then `fallback` (the platform's default).
 * "system" follows the operating system and updates live.
 */
export function useTheme(fallback: Theme = "system"): [Theme, (t: Theme) => void] {
  const [chosen, setChosen] = useState<Theme | null>(storedTheme);
  const theme = chosen ?? fallback;
  const setTheme = useCallback((t: Theme) => {
    setChosen(t);
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {
      // Storage can be unavailable. The theme still applies for this page load.
    }
  }, []);
  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);
  return [theme, setTheme];
}
