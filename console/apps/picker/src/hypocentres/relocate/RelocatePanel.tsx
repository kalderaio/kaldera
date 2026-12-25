/**
 * Relocation on demand: choose events (a lasso on the map, the range shown or a similarity family), start a
 * double-difference run, follow it, and accept its origins or discard it after looking at what moved.
 */
import clsx from "clsx";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { formatNumber, useT } from "@kalderaio/app-sdk";
import { usePermissions } from "@kalderaio/sdk";
import { Button, Card, CardHeader, Checkbox, ConfirmDialog, ErrorState, Loading, SegmentedControl } from "@kalderaio/ui";
import {
  catalogueResource,
  decideRelocation,
  locationModels,
  MAIN,
  OPEN_STATUSES,
  startRelocation,
  useFamilies,
  useRelocationRun,
  useRelocationRuns,
  type RelocationRun,
  type RunSelection,
  type Volcano,
} from "../../api";
import { pickerMessages } from "../../messages";
import { localTime } from "../../shared/util";
import { eventsInLasso, histogram, shiftsOf, skippedByReason, stats, type Pt, type Shift } from "./selection";

export type SelectMode = "lasso" | "range" | "family";
const MAX_EVENTS = 2000;
const PAIR_KM = [1, 2, 5, 10, 20];

type Props = {
  volcano: Volcano;
  catalogue: string;
  marks: { id: string; x: number; y: number }[];
  start: number;
  end: number;
  tz: string;
  summit: { latitude: number; longitude: number };
  mode: SelectMode;
  setMode: (m: SelectMode) => void;
  polygon: Pt[];
  setPolygon: (p: Pt[]) => void;
  runId: string | null;
  setRunId: (id: string | null) => void;
};

export function RelocatePanel(p: Props) {
  const t = useT(pickerMessages);
  const qc = useQueryClient();
  const perms = usePermissions(catalogueResource(p.catalogue), ["events.relocations.run"]);
  const canRun = perms.can("events.relocations.run");
  const models = locationModels(p.volcano).filter((m) => m.layered);
  const [model, setModel] = useState(models[0]?.name ?? "");
  const [cc, setCc] = useState(true);
  const [pairKm, setPairKm] = useState(5);
  const [family, setFamily] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const families = useFamilies(p.volcano.id, p.start, p.end, p.mode === "family" && p.catalogue === MAIN);
  const runs = useRelocationRuns(p.volcano.id, p.catalogue);

  const fam = (families.data ?? []).find((f) => f.id === family) ?? null;
  const ids =
    p.mode === "lasso" ? eventsInLasso(p.marks, p.polygon) : p.mode === "range" ? [...new Set(p.marks.map((m) => m.id))] : (fam?.members.map((m) => m.id) ?? []);
  const when = (ms: number) => localTime(ms, p.tz).slice(0, 16);
  const selection: RunSelection =
    p.mode === "lasso"
      ? { kind: "lasso", label: t("rlByLasso"), family: "", polygon: p.polygon }
      : p.mode === "range"
        ? { kind: "range", label: `${when(p.start)} – ${when(p.end)}`, family: "", start: new Date(p.start).toISOString(), end: new Date(p.end).toISOString(), polygon: [] }
        : { kind: "family", label: fam?.label || fam?.id || "", family: fam?.id ?? "", polygon: [] };
  const block = !canRun ? (perms.pending ? perms.reason("events.relocations.run") : t("rlDenied")) : !models.length ? t("rlModel") : ids.length < 2 ? t("rlNeedTwo") : ids.length > MAX_EVENTS ? t("rlTooMany", { max: MAX_EVENTS }) : undefined;

  const start = () => {
    setBusy(true);
    setError(null);
    startRelocation({ catalogue: p.catalogue, volcano: p.volcano.id, events: ids, options: { cc, max_pair_km: pairKm, model }, selection })
      .then((run) => {
        void qc.invalidateQueries({ queryKey: ["events", "relocations"] });
        p.setRunId(run.id);
      })
      .catch(setError)
      .finally(() => setBusy(false));
  };

  return (
    <Card className="mb-[var(--d-gap)]">
      <CardHeader title={t("rlTitle")} />
      <div className="grid gap-[var(--d-gap)] px-[min(1rem,var(--d-pad))] pb-[min(1rem,var(--d-pad))] lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="flex flex-col gap-[var(--d-gap-s)] text-sm">
          <SegmentedControl<SelectMode>
            label={t("rlSelect")}
            value={p.mode}
            options={[
              { value: "lasso", label: t("rlByLasso") },
              { value: "range", label: t("rlByRange") },
              ...(p.catalogue === MAIN ? [{ value: "family" as const, label: t("rlByFamily") }] : []),
            ]}
            onChange={p.setMode}
          />
          {p.mode === "lasso" && (
            <div className="flex items-start gap-2 text-xs text-fg-muted">
              <p className="flex-1">{t("rlLassoHint")}</p>
              {p.polygon.length > 0 && (
                <button type="button" className="font-semibold text-accent hover:underline" onClick={() => p.setPolygon([])}>
                  {t("rlLassoClear")}
                </button>
              )}
            </div>
          )}
          {p.mode === "range" && <p className="text-xs text-fg-muted">{t("rlRangeHint", { start: when(p.start), end: when(p.end) })}</p>}
          {p.mode === "family" && (
            <label className="flex flex-col gap-1 text-xs text-fg-muted">
              {t("rlFamily")}
              <select value={family} onChange={(e) => setFamily(e.target.value)} className="h-8 rounded-md border border-line bg-surface px-2 text-sm text-fg">
                <option value="">{(families.data ?? []).length ? "—" : t("rlFamilyNone")}</option>
                {(families.data ?? []).map((f) => (
                  <option key={f.id} value={f.id}>
                    {t("rlFamilyOption", { label: f.label || f.id, count: f.size ?? f.members.length })}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p role="status" className="text-xs font-semibold text-fg">
            {t("rlSelected", { count: ids.length })}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs text-fg-muted">
              {t("rlModel")}
              <select value={model} onChange={(e) => setModel(e.target.value)} className="h-8 rounded-md border border-line bg-surface px-2 text-sm text-fg">
                {models.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-fg-muted">
              {t("rlMaxPair")}
              <select value={pairKm} onChange={(e) => setPairKm(Number(e.target.value))} className="h-8 rounded-md border border-line bg-surface px-2 text-sm tabular-nums text-fg">
                {PAIR_KM.map((k) => (
                  <option key={k} value={k}>
                    {formatNumber(k)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Checkbox checked={cc} onChange={setCc}>
            {t("rlCc")}
          </Checkbox>
          <Button variant="primary" size="sm" onClick={start} loading={busy} disabled={!!block} disabledReason={block}>
            {busy ? t("rlStarting") : t("rlStart")}
          </Button>
          {error ? <ErrorState error={error} /> : null}
        </div>
        <div className="min-w-0">
          {p.runId ? (
            <RunView id={p.runId} canRun={canRun} summit={p.summit} tz={p.tz} back={() => p.setRunId(null)} />
          ) : (
            <RunList runs={runs.data ?? []} pending={runs.isPending} error={runs.error} tz={p.tz} open={p.setRunId} />
          )}
        </div>
      </div>
    </Card>
  );
}

function RunList({ runs, pending, error, tz, open }: { runs: RelocationRun[]; pending: boolean; error: unknown; tz: string; open: (id: string) => void }) {
  const t = useT(pickerMessages);
  if (pending) return <Loading label={t("loading")} />;
  if (error) return <ErrorState error={error} />;
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold text-fg">{t("rlRuns")}</h3>
      {runs.length === 0 ? (
        <p className="text-xs text-fg-muted">{t("rlNoRuns")}</p>
      ) : (
        <ul className="flex max-h-80 flex-col divide-y divide-line overflow-y-auto">
          {runs.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => open(r.id)} className="flex w-full items-center gap-[var(--d-gap-s)] px-1 py-1.5 text-left text-xs hover:bg-surface-2">
                <StatusBadge run={r} />
                <span className="min-w-0 flex-1 truncate text-fg">{t("rlRunBy", { label: r.selection.label || r.selection.kind, count: r.event_count, who: r.created_by })}</span>
                {OPEN_STATUSES.includes(r.status) && <Progress run={r} compact />}
                <span className="shrink-0 tabular-nums text-fg-muted">{localTime(r.created_at, tz).slice(5, 16)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const TONE: Record<RelocationRun["status"], string> = {
  queued: "bg-surface-2 text-fg-muted",
  running: "bg-info-soft text-info",
  done: "bg-accent-soft text-accent",
  failed: "bg-bad-soft text-bad",
  accepted: "bg-ok-soft text-ok",
  discarded: "bg-surface-2 text-fg-muted",
};

function StatusBadge({ run }: { run: RelocationRun }) {
  const t = useT(pickerMessages);
  return <span className={clsx("inline-flex h-5 shrink-0 items-center rounded-full px-2 text-xs font-semibold", TONE[run.status])}>{t("rlStatus", { status: run.status })}</span>;
}

function Progress({ run, compact }: { run: RelocationRun; compact?: boolean }) {
  const t = useT(pickerMessages);
  const frac = run.progress_total > 0 ? run.progress_done / run.progress_total : 0;
  return (
    <span className={clsx("flex items-center gap-2 text-xs text-fg-muted", compact ? "w-40 shrink-0" : "w-full")}>
      <span className="min-w-0 truncate">{t("rlStage", { stage: run.stage || "queued" })}</span>
      <span role="progressbar" aria-label={t("rlStage", { stage: run.stage || "queued" })} aria-valuemin={0} aria-valuemax={run.progress_total || 1} aria-valuenow={run.progress_done} className="h-1.5 min-w-12 flex-1 overflow-hidden rounded-full bg-surface-2">
        <span className="block h-full rounded-full bg-info" style={{ width: `${Math.round(frac * 100)}%` }} />
      </span>
      {!compact && run.progress_total > 0 && <span className="shrink-0 tabular-nums">{t("rlProgress", { done: formatNumber(run.progress_done), total: formatNumber(run.progress_total) })}</span>}
    </span>
  );
}

function RunView({ id, canRun, summit, tz, back }: { id: string; canRun: boolean; summit: { latitude: number; longitude: number }; tz: string; back: () => void }) {
  const t = useT(pickerMessages);
  const qc = useQueryClient();
  const q = useRelocationRun(id);
  const [confirm, setConfirm] = useState<"accept" | "discard" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (q.isPending) return <Loading label={t("loading")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const run = q.data;
  const shifts = shiftsOf(run.results, summit);
  const relocated = run.results.filter((r) => r.origin);
  const skipped = skippedByReason([...run.results, ...(run.accepted?.skipped ?? []).map((s) => ({ skipped: s.reason }))]);
  const decide = (action: "accept" | "discard") => {
    setBusy(true);
    setError(null);
    decideRelocation(run.id, action)
      .then((r) => {
        qc.setQueryData(["events", "relocation", run.id], r);
        void qc.invalidateQueries({ queryKey: ["events"] });
        setConfirm(null);
      })
      .catch(setError)
      .finally(() => setBusy(false));
  };
  const km = (v: number | null, d = 2) => (v === null ? "—" : formatNumber(v, { maximumFractionDigits: d, minimumFractionDigits: d }));
  const STATS: { label: string; v: { median: number | null; max: number | null }; d: number }[] = [
    { label: t("rlShiftKm"), v: stats(shifts.map((s) => s.horizontalKm)), d: 2 },
    { label: t("axisDepth"), v: stats(shifts.map((s) => Math.abs(s.depthKm))), d: 2 },
    { label: t("rlRmsP"), v: stats(relocated.map((r) => r.rms_p_s)), d: 3 },
    { label: t("rlRmsS"), v: stats(relocated.map((r) => r.rms_s_s)), d: 3 },
  ];

  return (
    <div className="flex flex-col gap-[var(--d-gap-s)] text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={back} className="text-xs font-semibold text-accent hover:underline">
          ← {t("rlBack")}
        </button>
        <StatusBadge run={run} />
        <span className="min-w-0 flex-1 truncate text-xs text-fg-muted">
          {t("rlRunBy", { label: run.selection.label || run.selection.kind, count: run.event_count, who: run.created_by })} · {localTime(run.created_at, tz).slice(0, 16)} · {run.options.model} · {run.options.cc ? t("rlCc") : "—"}
        </span>
        {run.status === "done" && canRun && (
          <>
            <Button size="sm" variant="primary" onClick={() => setConfirm("accept")}>
              {t("rlAccept")}
            </Button>
            <Button size="sm" onClick={() => setConfirm("discard")}>
              {t("rlDiscard")}
            </Button>
          </>
        )}
        {OPEN_STATUSES.includes(run.status) && canRun && (
          <Button size="sm" onClick={() => setConfirm("discard")}>
            {t("rlDiscard")}
          </Button>
        )}
      </div>
      {OPEN_STATUSES.includes(run.status) && <Progress run={run} />}
      {run.status === "failed" && <p className="rounded-lg bg-bad-soft px-[min(0.75rem,var(--d-pad))] py-2 text-xs text-bad">{t("rlFailed", { error: run.error })}</p>}
      {run.summary && (
        <p className="text-xs text-fg-muted">
          <span className="font-semibold text-fg">{t("rlSummary", { relocated: formatNumber(run.summary.relocated), events: formatNumber(run.summary.events), pairs: formatNumber(run.summary.pairs), clusters: formatNumber(run.summary.clusters) })}</span>
          {" · "}
          {t("rlDiffTimes", { catalogue: formatNumber(run.summary.catalogue_dt), cc: formatNumber(run.summary.cc_dt) })}
          {run.accepted && ` · ${t("rlAccepted", { written: run.accepted.written })}`}
        </p>
      )}
      {shifts.length > 0 && (
        <div className="grid gap-[var(--d-gap-s)] md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <BeforeAfter shifts={shifts} label={t("rlBeforeAfter")} km={t("lcKm")} />
          <div className="flex min-w-0 flex-col gap-[var(--d-gap-s)]">
            <ShiftHistogram shifts={shifts} label={t("rlShifts")} axis={t("rlShiftKm")} count={t("rlEvents")} />
            <table className="w-full text-xs tabular-nums">
              <caption className="sr-only">{t("rlSummary", { relocated: relocated.length, events: run.event_count, pairs: run.summary?.pairs ?? 0, clusters: run.summary?.clusters ?? 0 })}</caption>
              <thead>
                <tr className="text-fg-muted">
                  <th scope="col" className="text-left font-normal" />
                  <th scope="col" className="text-right font-normal">{t("rlMedian")}</th>
                  <th scope="col" className="text-right font-normal">{t("rlMax")}</th>
                </tr>
              </thead>
              <tbody>
                {STATS.map((s) => (
                  <tr key={s.label}>
                    <th scope="row" className="py-px text-left font-normal text-fg-muted">{s.label}</th>
                    <td className="py-px text-right text-fg">{km(s.v.median, s.d)}</td>
                    <td className="py-px text-right text-fg">{km(s.v.max, s.d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {skipped.length > 0 && (
        <p className="text-xs text-fg-muted">
          {t("rlSkipped", { count: skipped.reduce((a, [, n]) => a + n, 0) })}: {skipped.map(([reason, n]) => `${t("rlSkipReason", { reason })} ${formatNumber(n)}`).join(" · ")}
        </p>
      )}
      <ConfirmDialog
        open={confirm !== null}
        title={confirm === "accept" ? t("rlAccept") : t("rlDiscard")}
        description={confirm === "accept" ? t("rlConfirmAccept", { count: relocated.length }) : t("rlConfirmDiscard")}
        confirmLabel={confirm === "accept" ? t("rlAccept") : t("rlDiscard")}
        tone={confirm === "accept" ? "primary" : "destructive"}
        busy={busy}
        error={error}
        onConfirm={() => confirm && decide(confirm)}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

/** Each relocated event before (hollow) and after (filled), joined, in km from the summit. */
function BeforeAfter({ shifts, label, km }: { shifts: Shift[]; label: string; km: string }) {
  const S = 260;
  const P = 14;
  const xs = shifts.flatMap((s) => [s.before[0], s.after[0]]);
  const ys = shifts.flatMap((s) => [s.before[1], s.after[1]]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const half = Math.max(0.25, (Math.max(...xs) - Math.min(...xs)) / 2, (Math.max(...ys) - Math.min(...ys)) / 2) * 1.1;
  const sx = (x: number) => S / 2 + ((x - cx) / half) * (S / 2 - P);
  const sy = (y: number) => S / 2 - ((y - cy) / half) * (S / 2 - P);
  const bar = half > 5 ? 2 : half > 2 ? 1 : half > 0.5 ? 0.5 : 0.1;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${S} ${S}`} className="block w-full max-w-[420px] rounded-md bg-surface-2">
      {shifts.map((s) => (
        <g key={s.id}>
          <line x1={sx(s.before[0])} y1={sy(s.before[1])} x2={sx(s.after[0])} y2={sy(s.after[1])} stroke="var(--c-fg-subtle)" strokeWidth={0.8} />
          <circle cx={sx(s.before[0])} cy={sy(s.before[1])} r={2.5} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1} />
          <circle cx={sx(s.after[0])} cy={sy(s.after[1])} r={2.5} fill="var(--c-accent)">
            <title>{s.id}</title>
          </circle>
        </g>
      ))}
      <line x1={P} x2={P + (bar / half) * (S / 2 - P)} y1={S - 6} y2={S - 6} stroke="var(--c-fg-muted)" strokeWidth={1.5} />
      <text x={P + (bar / half) * (S / 2 - P) + 4} y={S - 3} className="fill-fg-muted text-xs">{`${formatNumber(bar)} ${km}`}</text>
    </svg>
  );
}

function ShiftHistogram({ shifts, label, axis, count }: { shifts: Shift[]; label: string; axis: string; count: string }) {
  const BINS = 12;
  const W = 280;
  const H = 110;
  const B = 22;
  const L = 26;
  const { width, counts } = histogram(shifts.map((s) => s.horizontalKm), BINS);
  const top = Math.max(1, ...counts);
  const bw = (W - L - 4) / BINS;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="block w-full">
      {counts.map((c, i) => (
        <rect key={i} x={L + i * bw + 1} width={bw - 2} y={H - B - (c / top) * (H - B - 8)} height={(c / top) * (H - B - 8)} fill="var(--c-accent)" rx={1}>
          <title>{`${formatNumber(i * width, { maximumFractionDigits: 2 })}–${formatNumber((i + 1) * width, { maximumFractionDigits: 2 })}: ${c}`}</title>
        </rect>
      ))}
      <line x1={L} x2={W - 4} y1={H - B} y2={H - B} stroke="var(--c-line)" />
      {[0, BINS / 2, BINS].map((i) => (
        <text key={i} x={L + i * bw} y={H - B + 13} textAnchor="middle" className="fill-fg-muted text-xs tabular-nums">
          {formatNumber(i * width, { maximumFractionDigits: 2 })}
        </text>
      ))}
      <text x={W - 4} y={H - 1} textAnchor="end" className="fill-fg-muted text-xs">{axis}</text>
      <text x={2} y={12} className="fill-fg-muted text-xs">{count}</text>
      <text x={L - 4} y={14} textAnchor="end" className="fill-fg-muted text-xs tabular-nums">{top}</text>
    </svg>
  );
}
