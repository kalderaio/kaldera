/** A volcano alert level as a coloured block: the numeral, the official name, and the English gloss. */
import clsx from "clsx";
import { useT } from "@openkaldera/app-sdk";
import type { Level } from "../api/schemas";
import { assessmentMessages } from "../messages";
import { LEVEL_META, onLevel } from "./levels";

export function LevelBadge({ level, size = "md" }: { level: Level | null; size?: "sm" | "md" | "lg" }) {
  const t = useT(assessmentMessages);
  if (!level) {
    return (
      <span className={clsx("inline-flex items-center rounded-lg border border-dashed border-line font-semibold text-fg-muted", size === "lg" ? "h-20 px-5 text-lg" : size === "md" ? "h-8 px-3 text-sm" : "h-6 px-2 text-xs")}>
        {t("levelNone")}
      </span>
    );
  }
  const m = LEVEL_META[level];
  const fg = onLevel(level);
  if (size === "lg") {
    return (
      <span className="inline-flex items-center gap-4 rounded-xl px-5 py-3" style={{ backgroundColor: m.color, color: fg }}>
        <span className="text-5xl font-black leading-none tabular-nums">{m.numeral}</span>
        <span className="flex flex-col">
          <span className="text-2xl font-bold leading-tight">{m.name}</span>
          <span className="text-sm font-medium opacity-90">{t(m.gloss)}</span>
        </span>
      </span>
    );
  }
  return (
    <span
      className={clsx("inline-flex items-center gap-1.5 rounded-full font-bold", size === "md" ? "h-7 px-3 text-sm" : "h-5 px-2 text-xs")}
      style={{ backgroundColor: m.color, color: fg }}
      title={`${t("levelWord")} ${m.numeral} (${m.name}): ${t(m.gloss)}`}
    >
      <span className="tabular-nums">{m.numeral}</span>
      <span>{m.name}</span>
    </span>
  );
}
