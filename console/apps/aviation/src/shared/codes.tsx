/** The aviation colour code and the public alert level, drawn the same way everywhere in the app. */
import { clsx } from "clsx";
import { contrastRatio } from "@openkaldera/ui";
import type { CodeOrNil } from "../model/vona";
import type { PublicLevel } from "../api/platform";
import { useAT } from "../text";

export const CODE_COLOR: Record<CodeOrNil, string> = {
  green: "#2f9e44",
  yellow: "#f2c200",
  orange: "#f76707",
  red: "#e03131",
  unassigned: "#868e96",
  nil: "#868e96",
};

export const LEVEL_COLOR: Record<PublicLevel, string> = { normal: "#2f9e44", waspada: "#f2c200", siaga: "#f76707", awas: "#e03131" };
const LEVEL_RANK: Record<PublicLevel, number> = { normal: 1, waspada: 2, siaga: 3, awas: 4 };

export const onColor = (c: string) => (contrastRatio("#0b0d11", c) > contrastRatio("#ffffff", c) ? "#0b0d11" : "#ffffff");

export function useCodeName() {
  const t = useAT();
  return (c: CodeOrNil) => t(`code_${c}`);
}

export function CodeChip({ code, size = "sm", className }: { code: CodeOrNil; size?: "sm" | "md"; className?: string }) {
  const name = useCodeName();
  const bg = CODE_COLOR[code];
  return (
    <span
      className={clsx("inline-flex items-center justify-center rounded-md font-semibold uppercase tracking-wide", size === "sm" ? "px-2 py-0.5 text-xs" : "px-3 py-1 text-sm", className)}
      style={{ background: bg, color: onColor(bg) }}
    >
      {name(code)}
    </span>
  );
}

/** The big block on the overview: the code word on its colour. */
export function CodeBlock({ code, caption }: { code: CodeOrNil; caption: string }) {
  const name = useCodeName();
  const bg = CODE_COLOR[code];
  return (
    <div className="flex min-h-24 min-w-0 flex-col justify-between rounded-lg px-4 py-3" style={{ background: bg, color: onColor(bg) }}>
      <span className="text-xs font-semibold uppercase tracking-wider opacity-90">{caption}</span>
      <span className="text-3xl font-bold uppercase leading-tight tracking-wide">{name(code)}</span>
    </div>
  );
}

export function LevelBlock({ level, caption, empty }: { level: PublicLevel | null; caption: string; empty: string }) {
  const t = useAT();
  if (!level)
    return (
      <div className="flex min-h-24 min-w-0 flex-col justify-between rounded-lg border border-dashed border-line px-4 py-3">
        <span className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{caption}</span>
        <span className="text-sm text-fg-muted">{empty}</span>
      </div>
    );
  const bg = LEVEL_COLOR[level];
  return (
    <div className="flex min-h-24 min-w-0 flex-col justify-between rounded-lg border-2 px-4 py-3" style={{ borderColor: bg }}>
      <span className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{caption}</span>
      <span className="flex items-center gap-2">
        <span aria-hidden className="inline-flex size-7 items-center justify-center rounded-full text-xs font-bold" style={{ background: bg, color: onColor(bg) }}>
          {["I", "II", "III", "IV"][LEVEL_RANK[level] - 1]}
        </span>
        <span className="text-xl font-semibold text-fg">{t(`level_${level}`)}</span>
      </span>
    </div>
  );
}
