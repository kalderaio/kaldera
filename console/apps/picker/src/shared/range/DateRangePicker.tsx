/** The date range control: presets and a custom span of whole days, checked against the page's maximum. */
import { useRef, useState } from "react";
import clsx from "clsx";
import { CalendarRange, Check, ChevronDown } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Button, inputClass } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { pickerMessages } from "../../messages";
import { Popover } from "../Popover";
import { checkCustom, spanDays, zonedDate, type DateRange, type Preset } from "./range";

export function DateRangePicker({
  range,
  presets,
  maxDays,
  tz,
  onPreset,
  onCustom,
  bare,
}: {
  range: DateRange;
  presets: readonly Preset[];
  maxDays: number;
  tz: string;
  onPreset: (id: string) => void;
  onCustom: (from: string, to: string) => void;
  /** No caption above the button, for a page's bar; the button still names itself. */
  bare?: boolean;
}) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const today = zonedDate(Date.now(), tz);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const problem = checkCustom(from, to, maxDays, tz);
  const label = rangeLabel(range, locale, (k, v) => t(k as "rangeLast", v as { label: string }));

  const show = () => {
    // Start the custom fields from the range shown, so adjusting it is a small change.
    setFrom(range.kind === "custom" ? range.from : zonedDate(range.start, tz));
    setTo(range.kind === "custom" ? range.to : zonedDate(range.end - 1, tz));
    setOpen(true);
  };

  return (
    <div className="relative">
      {!bare && <span className="type-eyebrow mb-1 block">{t("range")}</span>}
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("rangeButton", { label })}
        onClick={() => (open ? setOpen(false) : show())}
        className={clsx(inputClass.replace("w-full", "w-auto"), "inline-flex items-center gap-2")}
      >
        <CalendarRange aria-hidden className="size-4 text-fg-muted" />
        <span className="whitespace-nowrap">{label}</span>
        <ChevronDown aria-hidden className="size-4 text-fg-muted" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} label={t("range")} className="w-[34rem] max-w-[calc(100vw-2rem)]">
        <div className="grid sm:grid-cols-[11rem_1fr]">
          <div role="radiogroup" aria-label={t("range")} className="border-line p-1.5 max-sm:border-b sm:border-e">
            {presets.map((p) => {
              const on = range.kind === "preset" && range.preset.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  {...(on ? { "data-autofocus": true } : {})}
                  onClick={() => {
                    onPreset(p.id);
                    setOpen(false);
                  }}
                  className={clsx("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-surface-2", on ? "font-semibold text-fg" : "text-fg")}
                >
                  <Check aria-hidden className={clsx("size-4 shrink-0 text-accent", !on && "invisible")} />
                  {t("rangeLast", { label: t(p.label as "range7d") })}
                </button>
              );
            })}
          </div>
          <form
            className="flex flex-col gap-3 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (problem) return;
              onCustom(from, to);
              setOpen(false);
            }}
          >
            <p className="text-sm font-semibold text-fg">{t("rangeCustom")}</p>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-sm">
                <span className="mb-1 block text-xs text-fg-muted">{t("rangeFrom")}</span>
                <input type="date" className={inputClass} value={from} max={today} onChange={(e) => setFrom(e.target.value)} required />
              </label>
              <label className="text-sm">
                <span className="mb-1 block text-xs text-fg-muted">{t("rangeTo")}</span>
                <input type="date" className={inputClass} value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} required />
              </label>
            </div>
            <p className="text-xs text-fg-muted">{t("rangeMaxNote", { zone: zoneLabel(tz), days: maxDays })}</p>
            <p role="status" className={clsx("min-h-4 text-xs", problem ? "text-bad" : "text-fg-muted")}>
              {problem === "invalid"
                ? t("rangeInvalid")
                : problem === "order"
                  ? t("rangeOrder")
                  : problem === "future"
                    ? t("rangeFuture")
                    : problem === "tooLong"
                      ? t("rangeTooLong", { days: spanDays(from, to), max: maxDays })
                      : t("rangeDays", { count: spanDays(from, to) })}
            </p>
            <div>
              <Button type="submit" variant="primary" size="sm" disabled={!!problem}>
                {t("rangeApply")}
              </Button>
            </div>
          </form>
        </div>
      </Popover>
    </div>
  );
}

/** "Last 7 days", or the custom dates ("1 Nov – 28 Nov 2026") in the locale. */
export function rangeLabel(r: DateRange, locale: string, t: (k: string, v: Record<string, string>) => string): string {
  if (r.kind === "preset") return t("rangeLast", { label: t(r.preset.label, {}) });
  const fmt = (date: string, year: boolean) =>
    new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }).format(Date.parse(`${date}T00:00:00Z`));
  return r.from === r.to ? fmt(r.from, true) : `${fmt(r.from, r.from.slice(0, 4) !== r.to.slice(0, 4))} – ${fmt(r.to, true)}`;
}
