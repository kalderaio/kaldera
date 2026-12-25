/**
 * The level the report proposes: keep the one in force, or choose one of the four. A change is spelled out (raise
 * from III Siaga to IV Awas) with what publishing it will do, since it is the most consequential act in the system.
 */
import clsx from "clsx";
import { ArrowDown, ArrowUp, Equal } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { LEVELS, type Level } from "../../api/schemas";
import { LevelBadge } from "../../levels/LevelBadge";
import { direction, LEVEL_META, onLevel } from "../../levels/levels";
import { assessmentMessages } from "../../messages";

export function LevelPicker({ current, value, onChange, disabled }: { current: Level | null; value: Level | null; onChange: (l: Level | null) => void; disabled: boolean }) {
  const t = useT(assessmentMessages);
  const dir = direction(current, value);
  const name = (l: Level) => `${LEVEL_META[l].numeral} ${LEVEL_META[l].name}`;
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-2">
      <legend className="type-eyebrow mb-1">{t("levelProposed")}</legend>
      <div className="flex items-center gap-2 text-sm text-fg-muted">
        {t("levelInForce")} <LevelBadge level={current} size="sm" />
      </div>
      <div role="radiogroup" aria-label={t("levelProposed")} className="grid grid-cols-5 gap-1.5">
        <button
          type="button"
          role="radio"
          aria-checked={value === null}
          onClick={() => onChange(null)}
          className={clsx("flex h-14 flex-col items-center justify-center rounded-lg border text-xs font-semibold disabled:cursor-not-allowed", value === null ? "border-accent bg-accent-soft text-accent" : "border-line bg-surface text-fg-muted hover:bg-surface-2")}
        >
          <Equal aria-hidden className="size-4" />
          {t("levelKeep")}
        </button>
        {LEVELS.map((l) => {
          const m = LEVEL_META[l];
          const on = value === l;
          return (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={`${name(l)}: ${t(m.gloss)}`}
              onClick={() => onChange(l)}
              className={clsx("flex h-14 flex-col items-center justify-center rounded-lg border-2 text-xs font-bold disabled:cursor-not-allowed", on ? "border-fg shadow-sm" : "border-transparent opacity-70 hover:opacity-100")}
              style={{ backgroundColor: m.color, color: onLevel(l) }}
            >
              <span className="text-base leading-none">{m.numeral}</span>
              <span>{m.name}</span>
            </button>
          );
        })}
      </div>
      {(dir === "raise" || dir === "lower" || dir === "first") && (
        <p role="status" className={clsx("flex items-start gap-2 rounded-lg px-3 py-2 text-sm", dir === "raise" ? "bg-bad-soft text-bad" : dir === "lower" ? "bg-ok-soft text-ok" : "bg-info-soft text-info")}>
          {dir === "lower" ? <ArrowDown aria-hidden className="mt-0.5 size-4 shrink-0" /> : <ArrowUp aria-hidden className="mt-0.5 size-4 shrink-0" />}
          <span>
            {dir === "first" ? t("levelFirst", { to: name(value!) }) : t(dir === "raise" ? "levelRaise" : "levelLower", { from: name(current!), to: name(value!) })} {t("levelChangeNote")}
          </span>
        </p>
      )}
      {dir === "keep" && <p className="text-xs text-fg-muted">{t("levelSame")}</p>}
    </fieldset>
  );
}
