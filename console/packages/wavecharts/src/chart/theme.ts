/**
 * Chart colours from the console's design tokens, re-read when the theme changes. Charts never hard-code
 * colours, so light and dark themes and future token changes apply without code changes.
 */

export type ChartTheme = {
  font: string;
  mono: string;
  canvas: string;
  surface: string;
  surface2: string;
  line: string;
  fg: string;
  muted: string;
  subtle: string;
  accent: string;
  accentSoft: string;
  bad: string;
  warn: string;
  ok: string;
  teal: string;
  /** Helicorder rows alternate between these, as on a paper drum, so neighbouring rows are told apart. */
  rowColors: [string, string];
  dark: boolean;
};

const FALLBACK: Record<string, string> = {
  "--c-canvas": "#f4f6fb",
  "--c-surface": "#ffffff",
  "--c-surface-2": "#eef1f8",
  "--c-line": "#dfe3ee",
  "--c-fg": "#121735",
  "--c-fg-muted": "#4f5772",
  "--c-fg-subtle": "#8b92a8",
  "--c-accent": "#3b5bdb",
  "--c-accent-soft": "#e7ecfd",
  "--c-bad": "#b3261e",
  "--c-warn": "#8a5300",
  "--c-ok": "#0b7a5c",
  "--c-teal": "#0c8f6a",
};

export function readChartTheme(el: Element = document.documentElement): ChartTheme {
  const cs = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
  const v = (name: string) => cs?.getPropertyValue(name).trim() || FALLBACK[name]!;
  const dark = el.classList.contains("dark");
  const fg = v("--c-fg");
  const accent = v("--c-accent");
  return {
    font: "Inter Variable, Inter, ui-sans-serif, system-ui, sans-serif",
    mono: "JetBrains Mono Variable, JetBrains Mono, ui-monospace, monospace",
    canvas: v("--c-canvas"),
    surface: v("--c-surface"),
    surface2: v("--c-surface-2"),
    line: v("--c-line"),
    fg,
    muted: v("--c-fg-muted"),
    subtle: v("--c-fg-subtle"),
    accent,
    accentSoft: v("--c-accent-soft"),
    bad: v("--c-bad"),
    warn: v("--c-warn"),
    ok: v("--c-ok"),
    teal: v("--c-teal"),
    rowColors: [fg, accent],
    dark,
  };
}

/** Calls back when the console switches theme (the "dark" class on <html>). Returns the unsubscribe function. */
export function onThemeChange(cb: () => void): () => void {
  if (typeof MutationObserver === "undefined") return () => {};
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
  return () => mo.disconnect();
}

/** A colour with alpha, from #rrggbb or #rgb. */
export function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  let h = m[1]!;
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
