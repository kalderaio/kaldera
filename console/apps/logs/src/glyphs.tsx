import { clsx } from "clsx";
import type { LogLevel } from "@openkaldera/sdk";
import { OTHER } from "./model";

export const LEVEL_COLOR: Record<LogLevel, string> = {
  error: "var(--c-bad)",
  warn: "var(--c-warn)",
  info: "var(--c-accent)",
  debug: "var(--c-fg-subtle, var(--c-fg-muted))",
  unknown: "var(--c-control)",
};

const SERVICE_COLORS = ["var(--c-accent)", "var(--c-teal)", "var(--c-info)", "var(--c-brand)", "var(--c-accent-strong)", "var(--c-fg-muted)"];
const OTHER_COLOR = "var(--c-control)";

type Shape = "square" | "circle" | "triangle" | "diamond" | "down" | "cross" | "ring" | "dashed" | "bar";
const LEVEL_SHAPE: Record<LogLevel, Shape> = { error: "cross", warn: "triangle", info: "square", debug: "ring", unknown: "dashed" };
const SERVICE_SHAPES: Shape[] = ["square", "circle", "triangle", "diamond", "down", "ring"];

export function seriesColor(by: "level" | "service", key: string, index: number): string {
  if (by === "level") return LEVEL_COLOR[key as LogLevel] ?? LEVEL_COLOR.unknown;
  return key === OTHER ? OTHER_COLOR : SERVICE_COLORS[index % SERVICE_COLORS.length]!;
}

function shapeOf(by: "level" | "service", key: string, index: number): Shape {
  if (by === "level") return LEVEL_SHAPE[key as LogLevel] ?? "dashed";
  return key === OTHER ? "bar" : SERVICE_SHAPES[index % SERVICE_SHAPES.length]!;
}

/** A different shape per series, so the legend and the badges never rely on colour alone. */
export function SeriesGlyph({ by, k, index = 0, size = 12, className }: { by: "level" | "service"; k: string; index?: number; size?: number; className?: string }) {
  const c = seriesColor(by, k, index);
  const shape = shapeOf(by, k, index);
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 12 12" className={clsx("shrink-0", className)}>
      {shape === "square" && <rect x="1.5" y="1.5" width="9" height="9" rx="1.5" fill={c} />}
      {shape === "circle" && <circle cx="6" cy="6" r="4.5" fill={c} />}
      {shape === "triangle" && <path d="M6 1.2 L11 10.5 L1 10.5 Z" fill={c} />}
      {shape === "down" && <path d="M1 1.5 L11 1.5 L6 10.8 Z" fill={c} />}
      {shape === "diamond" && <path d="M6 0.8 L11.2 6 L6 11.2 L0.8 6 Z" fill={c} />}
      {shape === "cross" && <path d="M2 2 L10 10 M10 2 L2 10" stroke={c} strokeWidth="2.5" strokeLinecap="round" />}
      {shape === "ring" && <circle cx="6" cy="6" r="4" fill="none" stroke={c} strokeWidth="2" />}
      {shape === "dashed" && <rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" stroke="var(--c-fg-subtle, var(--c-fg-muted))" strokeWidth="1.2" strokeDasharray="2 1.5" />}
      {shape === "bar" && <rect x="1" y="4.5" width="10" height="3" rx="1" fill={c} />}
    </svg>
  );
}

const BADGE: Record<LogLevel, string> = {
  error: "bg-bad-soft text-bad",
  warn: "bg-warn-soft text-warn",
  info: "bg-accent-soft text-accent",
  debug: "text-fg-muted",
  unknown: "text-fg-muted",
};

export function LevelBadge({ level, label }: { level: LogLevel; label: string }) {
  return (
    <span className={clsx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium", BADGE[level])}>
      <SeriesGlyph by="level" k={level} size={10} />
      {label}
    </span>
  );
}
