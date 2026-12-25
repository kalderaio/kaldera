import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { formatDateTime, useCancelNoiseBackfill, useNoiseBackfills, useNoiseOverview, usePlatformPermissions, useStartNoiseBackfill, type NoiseBackfill as Job } from "@openkaldera/sdk";
import { Badge, Button, Container, Field, IconButton, Input, Table, Td, Th, type Tone } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import { shortSid } from "./rules";

export type Band = { name: string; min_period_s: number; max_period_s: number };

// QC's period grid (eighth octaves from 2^-7.5 s to 256 s) and its band limit.
export const PERIOD_MIN = 2 ** (-60 / 8);
export const PERIOD_MAX = 256;
export const MAX_BANDS = 12;

const BAND_TONES = ["var(--c-info)", "var(--c-teal)", "var(--c-accent)", "var(--c-warn)", "var(--c-ok)", "var(--c-bad)"];

/** The fields of a band list QC would refuse. */
export function bandProblems(bands: Band[] | undefined): string[] {
  if (!bands) return [];
  const out: string[] = [];
  if (bands.length > MAX_BANDS) out.push("noise.bands");
  const seen = new Set<string>();
  bands.forEach((b, i) => {
    const name = b.name.trim();
    if (!name || seen.has(name)) out.push(`noise.bands[${i}].name`);
    seen.add(name);
    if (!(b.min_period_s > 0 && b.max_period_s > b.min_period_s && b.min_period_s >= PERIOD_MIN - 1e-9 && b.max_period_s <= PERIOD_MAX)) out.push(`noise.bands[${i}].period`);
  });
  return out;
}

const x = (p: number) => (Math.log10(Math.min(PERIOD_MAX, Math.max(PERIOD_MIN, p))) - Math.log10(PERIOD_MIN)) / (Math.log10(PERIOD_MAX) - Math.log10(PERIOD_MIN));
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
const fmt = (v: number) => String(Number(v.toPrecision(3)));

/** The bands as spans on the period axis, over Peterson's noise models when QC serves them. */
function BandChart({ bands }: { bands: Band[] }) {
  const t = useT(streamHealthMessages);
  const grid = useNoiseOverview(1);
  const g = grid.data;
  const line = (ys: (number | null)[]) => {
    if (!g) return "";
    const span = g.db_max - g.db_min;
    return ys
      .map((y, i) => (y === null ? null : `${(x(g.periods[i]) * 1000).toFixed(1)},${(((g.db_max - y) / span) * 100).toFixed(2)}`))
      .filter(Boolean)
      .map((p, i) => `${i ? "L" : "M"}${p}`)
      .join(" ");
  };
  const ticks = [0.01, 0.1, 1, 10, 100];
  return (
    <div role="img" aria-label={t("qcBandsAria", { list: bands.map((b) => `${b.name} ${fmt(b.min_period_s)}–${fmt(b.max_period_s)} s`).join(", ") })} className="pb-5">
      <div className="relative h-28 overflow-hidden rounded bg-surface-2">
        {bands.map((b, i) =>
          b.max_period_s > b.min_period_s ? (
            <div
              key={i}
              className="absolute inset-y-0 border-x"
              style={{
                left: pct(x(b.min_period_s)),
                width: `calc(${pct(x(b.max_period_s))} - ${pct(x(b.min_period_s))})`,
                background: `color-mix(in srgb, ${BAND_TONES[i % BAND_TONES.length]} 22%, transparent)`,
                borderColor: BAND_TONES[i % BAND_TONES.length],
              }}
            >
              <span className="absolute top-1 left-1 max-w-full truncate text-xs font-medium text-fg">{b.name}</span>
            </div>
          ) : null,
        )}
        {g && (
          <svg aria-hidden viewBox="0 0 1000 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
            <path d={line(g.nhnm)} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            <path d={line(g.nlnm)} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {g && (
          <span className="absolute right-1 bottom-1 text-xs text-fg-muted">
            {t("qcBandsModels")}
          </span>
        )}
      </div>
      <div className="relative">
        {ticks.map((v) => (
          <span key={v} className="absolute top-0.5 -translate-x-1/2 text-xs whitespace-nowrap text-fg-muted tabular-nums" style={{ left: pct(x(v)) }}>
            {fmt(v)} s
          </span>
        ))}
      </div>
    </div>
  );
}

/** The reported bands: drawn on the period axis, edited as a list. Without a list of its own the document takes QC's defaults. */
export function BandEditor({ bands, effective, onChange, disabled }: { bands: Band[] | undefined; effective: Band[]; onChange: (b: Band[] | undefined) => void; disabled: boolean }) {
  const t = useT(streamHealthMessages);
  const shown = bands ?? effective;
  const bad = new Set(bandProblems(bands));
  const edit = (i: number, patch: Partial<Band>) => onChange(shown.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const num = (s: string) => (s === "" ? Number.NaN : Number(s));
  return (
    <div className="flex flex-col gap-3">
      <BandChart bands={shown} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-fg-muted">
          {bands ? t("qcBandsRange", { min: fmt(PERIOD_MIN), max: PERIOD_MAX, n: MAX_BANDS }) : t("qcBandsDefault")}
        </span>
        <div className="flex gap-2">
          {bands && (
            <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(undefined)}>
              {t("qcBandsUseDefaults")}
            </Button>
          )}
          <Button
            size="sm"
            disabled={disabled || shown.length >= MAX_BANDS}
            onClick={() => onChange([...shown, { name: `band-${shown.length + 1}`, min_period_s: 1, max_period_s: 2 }])}
          >
            <Plus aria-hidden className="size-4" />
            {t("qcBandAdd")}
          </Button>
        </div>
      </div>
      <ul className="grid gap-2 @3xl:grid-cols-2">
        {shown.map((b, i) => {
          const hz = b.min_period_s > 0 && b.max_period_s > 0 ? t("qcBandHz", { lo: fmt(1 / b.max_period_s), hi: fmt(1 / b.min_period_s) }) : undefined;
          return (
            <li key={i} className="grid grid-cols-[0.5rem_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2">
              <span aria-hidden className="mt-[2.125rem] size-2 rounded-full" style={{ background: BAND_TONES[i % BAND_TONES.length] }} />
              <Field label={t("qcBandName")} error={bad.has(`noise.bands[${i}].name`) ? t("qcBandNameInvalid") : null}>
                <Input value={b.name} disabled={disabled} invalid={bad.has(`noise.bands[${i}].name`)} onChange={(e) => edit(i, { name: e.target.value })} />
              </Field>
              <Field label={t("qcBandMin")} hint={hz}>
                <Input type="number" step="any" inputMode="decimal" value={Number.isNaN(b.min_period_s) ? "" : b.min_period_s} disabled={disabled} invalid={bad.has(`noise.bands[${i}].period`)} onChange={(e) => edit(i, { min_period_s: num(e.target.value) })} />
              </Field>
              <Field label={t("qcBandMax")} error={bad.has(`noise.bands[${i}].period`) ? t("qcBandPeriodInvalid") : null}>
                <Input type="number" step="any" inputMode="decimal" value={Number.isNaN(b.max_period_s) ? "" : b.max_period_s} disabled={disabled} invalid={bad.has(`noise.bands[${i}].period`)} onChange={(e) => edit(i, { max_period_s: num(e.target.value) })} />
              </Field>
              <IconButton
                label={t("qcBandRemove", { name: b.name || String(i + 1) })}
                icon={Trash2}
                variant="ghost"
                disabled={disabled || shown.length <= 1}
                className="mt-[1.375rem]"
                onClick={() => onChange(shown.filter((_, j) => j !== i))}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const BACKFILL = "qc.noise.backfill";

const STATE_TONE: Record<string, Tone> = { queued: "info", running: "info", done: "ok", cancelled: "neutral", failed: "bad" };

function progress(j: Job): number {
  if (j.state === "done") return 1;
  if (!j.channels) return 0;
  let within = 0;
  if (j.cursor_at) {
    const span = Date.parse(j.to) - Date.parse(j.from);
    within = span > 0 ? Math.min(1, Math.max(0, (Date.parse(j.cursor_at) - Date.parse(j.from)) / span)) : 0;
  }
  return Math.min(1, (j.channels_done + within) / j.channels);
}

function JobProgress({ job }: { job: Job }) {
  const t = useT(streamHealthMessages);
  const p = progress(job);
  const active = job.state === "queued" || job.state === "running";
  const at = job.cursor_at ? (Date.parse(job.cursor_at) - Date.parse(job.from)) / Math.max(1, Date.parse(job.to) - Date.parse(job.from)) : 0;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={STATE_TONE[job.state] ?? "neutral"}>{t(`qcBackfillState_${job.state}` as "qcBackfillState_done")}</Badge>
        <span className="text-fg-muted tabular-nums">{t("qcBackfillProgress", { done: job.channels_done, total: job.channels, segments: job.segments })}</span>
      </div>
      <div role="img" aria-label={t("qcBackfillAria", { pct: Math.round(p * 100) })} className="flex flex-col gap-1">
        <div className="h-3 overflow-hidden rounded-sm bg-surface-2">
          <div className="h-3 rounded-sm" style={{ width: pct(p), background: job.state === "failed" ? "var(--c-bad)" : "var(--c-info)" }} />
        </div>
        {active && job.cursor && (
          <div className="relative h-2 rounded-sm bg-surface-2">
            <div className="absolute inset-y-0 left-0 rounded-sm" style={{ width: pct(Math.min(1, Math.max(0, at))), background: "color-mix(in srgb, var(--c-info) 50%, transparent)" }} />
          </div>
        )}
        <div className="flex justify-between text-xs text-fg-muted tabular-nums">
          <span>{formatDateTime(job.from)}</span>
          <span>{formatDateTime(job.to)}</span>
        </div>
      </div>
      {active && job.cursor && job.cursor_at && <span className="text-xs text-fg-muted">{t("qcBackfillCursor", { sid: shortSid(job.cursor), at: formatDateTime(job.cursor_at) })}</span>}
      <span className="text-xs text-fg-muted">{t("qcBackfillBy", { who: job.requested_by.replace(/^user:/, ""), when: formatDateTime(job.requested_at) })}</span>
      {job.error && <span className="text-xs text-bad">{t("qcBackfillError", { error: job.error })}</span>}
    </div>
  );
}

/** Starts and follows the noise PSD archive backfill for the last days. */
export function NoiseBackfill() {
  const t = useT(streamHealthMessages);
  const notify = useNotify();
  const q = useNoiseBackfills();
  const start = useStartNoiseBackfill();
  const cancel = useCancelNoiseBackfill();
  const perms = usePlatformPermissions([BACKFILL]);
  const [days, setDays] = useState<number | undefined>(7);
  const data = q.data;
  const jobs = data?.jobs ?? [];
  const current = jobs[0];
  const active = jobs.find((j) => j.state === "queued" || j.state === "running");
  const max = data?.max_days ?? 30;
  const okDays = days !== undefined && Number.isInteger(days) && days >= 1 && days <= max;
  const reason = !perms.can(BACKFILL) ? perms.reason(BACKFILL) : data && !data.enabled ? t("qcBackfillDisabled") : active ? t("qcBackfillBusy") : !okDays ? t("qcBackfillDaysHint", { max }) : undefined;
  const onStart = () =>
    days !== undefined &&
    start.mutate(days, {
      onSuccess: (j) => notify({ type: "success", header: t("qcBackfillStarted", { days: j.days }) }),
      onError: (e) => notify({ type: "error", header: t("qcBackfillStartFailed"), content: e.message }),
    });
  const onCancel = (id: number) =>
    cancel.mutate(id, {
      onSuccess: () => notify({ type: "success", header: t("qcBackfillCancelled") }),
      onError: (e) => notify({ type: "error", header: t("qcBackfillCancelFailed"), content: e.message }),
    });
  return (
    <Container
      title={t("qcBackfillTitle")}
      description={t("qcBackfillHint")}
      actions={
        active && (
          <Button size="sm" variant="danger" loading={cancel.isPending} disabled={!perms.can(BACKFILL)} disabledReason={perms.reason(BACKFILL)} onClick={() => onCancel(active.id)}>
            {t("qcBackfillCancel")}
          </Button>
        )
      }
    >
      <div className="@container">
        <div className="grid items-start gap-4 @3xl:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] @3xl:gap-8">
          <div className="flex items-end gap-3">
            <Field label={t("qcBackfillDays")} hint={t("qcBackfillDaysHint", { max })}>
              <Input type="number" step="1" min={1} max={max} inputMode="numeric" value={days ?? ""} onChange={(e) => setDays(e.target.value === "" ? undefined : Number(e.target.value))} />
            </Field>
            <Button variant="primary" className="mb-6" loading={start.isPending} disabled={!!reason} disabledReason={reason} onClick={onStart}>
              {t("qcBackfillStart")}
            </Button>
          </div>
          <div className="min-w-0">
            {q.isError ? (
              <span className="text-sm text-fg-muted">{t("qcBackfillUnavailable")}</span>
            ) : data && !data.enabled ? (
              <span className="text-sm text-fg-muted">{t("qcBackfillDisabled")}</span>
            ) : current ? (
              <JobProgress job={current} />
            ) : (
              <span className="text-sm text-fg-muted">{t("qcBackfillNone")}</span>
            )}
          </div>
        </div>
        {jobs.length > 1 && (
          <div className="mt-4">
            <Table label={t("qcBackfillRecent")}>
              <thead>
                <tr>
                  <Th>{t("qcBackfillColWhen")}</Th>
                  <Th align="right">{t("qcBackfillDays")}</Th>
                  <Th>{t("qcBackfillColState")}</Th>
                  <Th align="right">{t("qcBackfillColSegments")}</Th>
                  <Th>{t("qcBackfillColBy")}</Th>
                </tr>
              </thead>
              <tbody>
                {jobs.slice(1).map((j) => (
                  <tr key={j.id}>
                    <Td>{formatDateTime(j.requested_at)}</Td>
                    <Td align="right">{j.days}</Td>
                    <Td>
                      <Badge tone={STATE_TONE[j.state] ?? "neutral"}>{t(`qcBackfillState_${j.state}` as "qcBackfillState_done")}</Badge>
                    </Td>
                    <Td align="right">{j.segments}</Td>
                    <Td truncate>{j.requested_by.replace(/^user:/, "")}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </div>
    </Container>
  );
}
