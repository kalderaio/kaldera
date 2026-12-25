/**
 * Series colours for compared spectra: a fixed categorical order (checked for colour-vision deficiency in both
 * themes), slot 0 for the current window and slots 1–4 for pinned ones. Noise is neutral and dashed.
 */
import { useEffect, useState } from "react";
import { onThemeChange } from "../chart/theme";

const LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac"];
const DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b"];

export const MAX_PINS = LIGHT.length - 1;

export function seriesColor(slot: number, dark: boolean): string {
  const p = dark ? DARK : LIGHT;
  return p[Math.max(0, Math.min(p.length - 1, slot))]!;
}

export function useDarkTheme(): boolean {
  const read = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const [dark, setDark] = useState(read);
  useEffect(() => onThemeChange(() => setDark(read())), []);
  return dark;
}
