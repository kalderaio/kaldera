/**
 * The four volcano alert levels: I Normal, II Waspada, III Siaga, IV Awas. The Indonesian names are the
 * official terms and are shown in both languages; the English gloss follows them. Colours follow the public
 * convention (green, yellow, orange, red); the label colour is chosen for contrast on each.
 */
import { contrastRatio } from "@kalderaio/ui";
import type { Level } from "../api/schemas";

export type LevelMeta = { level: Level; rank: 1 | 2 | 3 | 4; numeral: string; name: string; gloss: "glossNormal" | "glossWaspada" | "glossSiaga" | "glossAwas"; color: string; soft: string };

export const LEVEL_META: Record<Level, LevelMeta> = {
  normal: { level: "normal", rank: 1, numeral: "I", name: "Normal", gloss: "glossNormal", color: "#2f9e44", soft: "rgb(47 158 68 / 0.14)" },
  waspada: { level: "waspada", rank: 2, numeral: "II", name: "Waspada", gloss: "glossWaspada", color: "#f2c200", soft: "rgb(242 194 0 / 0.18)" },
  siaga: { level: "siaga", rank: 3, numeral: "III", name: "Siaga", gloss: "glossSiaga", color: "#f76707", soft: "rgb(247 103 7 / 0.16)" },
  awas: { level: "awas", rank: 4, numeral: "IV", name: "Awas", gloss: "glossAwas", color: "#e03131", soft: "rgb(224 49 49 / 0.16)" },
};

const DARK = "#0b0d11";
const LIGHT = "#ffffff";

/** The label colour that reads on a level's colour. */
export function onLevel(level: Level): string {
  const c = LEVEL_META[level].color;
  return contrastRatio(DARK, c) > contrastRatio(LIGHT, c) ? DARK : LIGHT;
}

/** How a proposed level relates to the one in force: raise, lower, keep, or the first one. */
export function direction(current: Level | null, proposed: Level | null): "raise" | "lower" | "keep" | "first" | "none" {
  if (!proposed) return "none";
  if (!current) return "first";
  const d = LEVEL_META[proposed].rank - LEVEL_META[current].rank;
  return d > 0 ? "raise" : d < 0 ? "lower" : "keep";
}
