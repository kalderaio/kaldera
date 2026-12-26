import { clsx } from "clsx";
import { Trash2 } from "lucide-react";
import { Button, Drawer, Field, Input, SegmentedControl, Select } from "@openkaldera/ui";
import type { SourceTargets } from "../api/data";
import { findSeries, MAX_DAYS, STYLES, TRANSFORMS, type Series, type Spec } from "../model/spec";
import { useCT } from "../text";
import { transformName, type Names } from "./names";

const OWN = "-";

/** How one series is drawn; the board behind it changes at once. */
export function SeriesDrawer({ spec, id, targets, names, onChange, onMove, onRemove, onClose }: { spec: Spec; id: string | null; targets: Map<string, SourceTargets>; names: Names; onChange: (id: string, change: Partial<Series>) => void; onMove: (id: string, lane: string | null) => void; onRemove: (id: string) => void; onClose: () => void }) {
  const t = useCT();
  const s = id ? findSeries(spec, id) : undefined;
  if (!s) return null;
  const list = targets.get(s.source)?.targets ?? [];
  const lane = spec.lanes.find((l) => l.series.includes(s))!;
  const others = lane.series.filter((x) => x !== s);
  return (
    <Drawer
      open
      title={names.name(s)}
      onClose={onClose}
      width="22rem"
      footer={
        <Button variant="danger" size="sm" onClick={() => onRemove(s.id)}>
          <Trash2 aria-hidden className="size-4" />
          {t("removeSeries")}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 p-4">
        {list.length > 1 && (
          <Field label={t("measuredAt")}>
            <Select value={s.target} onChange={(e) => onChange(s.id, { target: e.target.value, slot: Math.max(0, list.findIndex((x) => x.id === e.target.value)) })} options={list.map((x) => ({ value: x.id, label: names.target({ source: s.source, target: x.id }) }))} />
          </Field>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-fg">{t("drawAs")}</span>
          <SegmentedControl label={t("drawAs")} value={s.style} onChange={(style) => onChange(s.id, { style })} options={STYLES.map((v) => ({ value: v, label: t(`style_${v}`) }))} />
        </div>
        <Field label={t("valuesAs")}>
          <Select value={s.transform} onChange={(e) => onChange(s.id, { transform: e.target.value as Series["transform"] })} options={TRANSFORMS.map((v) => ({ value: v, label: transformName(t, v) }))} />
        </Field>
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-fg">{t("color")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((c) => (
              <label key={c} className={clsx("relative size-7 rounded-full border-2 p-0.5 has-focus-visible:outline-2 has-focus-visible:outline-accent", s.color === c ? "border-fg" : "border-transparent hover:border-line")}>
                <input type="radio" name="correlate-color" checked={s.color === c} disabled={others.some((x) => x.color === c)} onChange={() => onChange(s.id, { color: c })} aria-label={t("colorN", { n: c })} className="peer absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed" />
                <span aria-hidden className="block size-full rounded-full peer-disabled:opacity-25" style={{ background: `var(--cor-${c})` }} />
              </label>
            ))}
          </div>
        </fieldset>
        <Field label={t("shift")} hint={t("shiftHint")}>
          <Input type="number" min={-MAX_DAYS} max={MAX_DAYS} step={1} value={s.shift} onChange={(e) => onChange(s.id, { shift: Math.max(-MAX_DAYS, Math.min(MAX_DAYS, Math.round(Number(e.target.value) || 0))) })} className="max-w-28" />
        </Field>
        {spec.lanes.length + others.length > 1 && (
          <Field label={t("lane")}>
            <Select
              value={lane.id}
              onChange={(e) => onMove(s.id, e.target.value === OWN ? null : e.target.value)}
              options={[...spec.lanes.map((l, i) => ({ value: l.id, label: t("laneN", { n: i + 1, names: l.series.map(names.name).join("; ") }) })), ...(others.length ? [{ value: OWN, label: t("ownLane") }] : [])]}
            />
          </Field>
        )}
      </div>
    </Drawer>
  );
}
