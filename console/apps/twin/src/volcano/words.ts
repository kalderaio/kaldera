import type { TT } from "../shared/condition";
import type { PartStatus } from "./api";

export const SERIES_COLORS = ["var(--c-accent)", "var(--c-teal)", "#d97706", "#a855f7", "#db2777", "#64748b"];

/** Activity levels from the lowest: the events service's vocabulary. */
export const LEVELS = ["normal", "waspada", "siaga", "awas"] as const;
export const LEVEL_COLOR: Record<string, string> = { normal: "var(--c-ok)", waspada: "#eab308", siaga: "#f97316", awas: "var(--c-bad)" };

const LEVEL_KEY = { normal: "vLevelNormal", waspada: "vLevelWaspada", siaga: "vLevelSiaga", awas: "vLevelAwas" } as const;
export const levelText = (t: TT, level: string) => (level in LEVEL_KEY ? t(LEVEL_KEY[level as keyof typeof LEVEL_KEY]) : level);

const PART_KEY = { ok: "vPartOk", forbidden: "vPartForbidden", unavailable: "vPartUnavailable", not_configured: "vPartNotConfigured", later: "vPartLater" } as const;
export const partText = (t: TT, s: PartStatus) => t(PART_KEY[s]);
