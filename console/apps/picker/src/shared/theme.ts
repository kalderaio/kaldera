/** Design-token colours for SVG charts that need them as values (series colours), read at render. */
export function readChartThemeColors(): { accent: string; warn: string; fg: string } {
  const cs = typeof getComputedStyle === "function" ? getComputedStyle(document.documentElement) : null;
  const v = (name: string, fallback: string) => cs?.getPropertyValue(name).trim() || fallback;
  return { accent: v("--c-accent", "#3b5bdb"), warn: v("--c-warn", "#8a5300"), fg: v("--c-fg", "#121735") };
}
