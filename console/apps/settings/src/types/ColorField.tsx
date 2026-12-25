/** A type's colour and how well white and dark labels read on it (WCAG AA), so a poor colour is caught before saving. */
import clsx from "clsx";
import { CircleAlert, CircleCheck } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { inputClass } from "@openkaldera/ui";
import { settingsMessages } from "../messages";
import { AA, labelContrast } from "../shared/contrast";

/** Distinct hues dark enough for white labels (each ≥ 4.5:1). */
export const SUGGESTED = ["#c2255c", "#c2410c", "#2f7d3a", "#1864ab", "#5f3dc4", "#862e9c", "#0b7285", "#495057", "#795548", "#364fc7"];

export function ColorField({ value, onChange, disabled, label, hint }: { value: string; onChange: (v: string) => void; disabled?: boolean; label: string; hint: string }) {
  const t = useT(settingsMessages);
  const c = labelContrast(value);
  const ratio = (r: number) => formatNumber(r, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-2">
      <legend className="mb-1.5 text-xs font-medium text-fg">{label}</legend>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={label}
          value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : "#000000"}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 w-12 shrink-0 cursor-pointer rounded-lg border border-control bg-surface p-0.5"
        />
        <input className={clsx(inputClass, "w-32 font-mono")} aria-label={t("colorHex", { label })} value={value} maxLength={7} onChange={(e) => onChange(e.target.value.trim())} />
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={hint}>
        {SUGGESTED.map((s) => (
          <button
            key={s}
            type="button"
            title={s}
            aria-label={s}
            aria-pressed={s === value.toLowerCase()}
            onClick={() => onChange(s)}
            className={clsx("size-6 rounded-md ring-offset-2 ring-offset-surface", s === value.toLowerCase() && "ring-2 ring-accent")}
            style={{ backgroundColor: s }}
          />
        ))}
      </div>
      <p className="text-xs text-fg-muted">{hint}</p>
      {c && (
        <div aria-live="polite" className={clsx("flex items-start gap-2 rounded-lg px-3 py-2 text-xs", c.ok ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn")}>
          {c.ok ? <CircleCheck aria-hidden className="size-4 shrink-0" /> : <CircleAlert aria-hidden className="size-4 shrink-0" />}
          <div>
            <div className="font-semibold">{c.ok ? t("contrastGood") : t("contrastWeak")}</div>
            <div className="tabular-nums">
              <span className={c.onWhite >= AA ? "font-semibold" : undefined}>{t("contrastOnWhite", { ratio: ratio(c.onWhite) })}</span>
              {" · "}
              <span className={c.onDark >= AA ? "font-semibold" : undefined}>{t("contrastOnDark", { ratio: ratio(c.onDark) })}</span>
            </div>
          </div>
        </div>
      )}
    </fieldset>
  );
}
