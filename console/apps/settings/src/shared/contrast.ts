/**
 * Whether a type colour carries a label: types render as coloured pills and boxes with white text (light theme)
 * or near-black text (the helicorder in the dark theme), so both are checked against WCAG AA for small bold text.
 */
import { contrastRatio } from "@openkaldera/ui";

export const LABEL_DARK = "#0b0d11";
export const LABEL_LIGHT = "#ffffff";
/** WCAG AA for normal-size text; type labels are small. */
export const AA = 4.5;

export type LabelContrast = { onWhite: number; onDark: number; best: "light" | "dark"; ok: boolean };

export function labelContrast(color: string): LabelContrast | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return null;
  const onWhite = contrastRatio(LABEL_LIGHT, color);
  const onDark = contrastRatio(LABEL_DARK, color);
  return { onWhite, onDark, best: onWhite >= onDark ? "light" : "dark", ok: Math.max(onWhite, onDark) >= AA };
}

/** The label colour that reads best on a type colour. */
export function labelColor(color: string): string {
  return labelContrast(color)?.best === "dark" ? LABEL_DARK : LABEL_LIGHT;
}
