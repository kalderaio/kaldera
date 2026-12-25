/** The catalogue's filters: the date range, status, evaluation mode and types (toggled as coloured pills). */
import clsx from "clsx";
import { useT } from "@openkaldera/app-sdk";
import { Checkbox, Select } from "@openkaldera/ui";
import { STATUSES, type EventType } from "../api";
import { pickerMessages } from "../messages";
import { labelColor } from "../shared/labelColor";
import { DateRangePicker } from "../shared/range/DateRangePicker";
import type { DateRange, Preset } from "../shared/range/range";

export function EventsFilters(p: {
  range: DateRange;
  presets: readonly Preset[];
  maxDays: number;
  tz: string;
  onPreset: (id: string) => void;
  onCustom: (from: string, to: string) => void;
  status: string;
  mode: string;
  types: EventType[];
  typeFilter: string[];
  set: (k: string, v: string) => void;
  toggleType: (code: string) => void;
  differs: boolean;
}) {
  const t = useT(pickerMessages);
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <DateRangePicker range={p.range} presets={p.presets} maxDays={p.maxDays} tz={p.tz} onPreset={p.onPreset} onCustom={p.onCustom} />
      <label className="text-sm">
        <span className="type-eyebrow mb-1 block">{t("statusFilter")}</span>
        <Select
          width="auto"
          value={p.status}
          onChange={(e) => p.set("status", e.target.value)}
          options={[{ value: "", label: t("allStatuses") }, ...STATUSES.map((s) => ({ value: s, label: t(`status.${s}` as "status.final") }))]}
        />
      </label>
      <label className="text-sm">
        <span className="type-eyebrow mb-1 block">{t("modeFilter")}</span>
        <Select
          width="auto"
          value={p.mode}
          onChange={(e) => p.set("mode", e.target.value)}
          options={[
            { value: "", label: t("anyMode") },
            { value: "manual", label: t("manual") },
            { value: "automatic", label: t("automatic") },
          ]}
        />
      </label>
      <div className="flex h-9 items-center">
        <Checkbox checked={p.differs} onChange={(v) => p.set("suggestion", v ? "differs" : "")}>{t("suggestionFilter")}</Checkbox>
      </div>
      <fieldset className="min-w-0">
        <legend className="type-eyebrow mb-1">{t("types")}</legend>
        <div className="flex flex-wrap gap-1.5">
          {p.types.filter((x) => x.active).map((x) => {
            const on = p.typeFilter.includes(x.code);
            return (
              <button
                key={x.code}
                type="button"
                aria-pressed={on}
                onClick={() => p.toggleType(x.code)}
                className={clsx("inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold", on ? "border-transparent" : "border-line bg-surface text-fg hover:bg-surface-2")}
                style={on ? { backgroundColor: x.color, color: labelColor(x.color) } : undefined}
              >
                {!on && <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: x.color }} />}
                {x.code}
              </button>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
