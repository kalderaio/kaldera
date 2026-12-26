import { displayZone, zoneName } from "@openkaldera/app-sdk";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useRecordVolcano } from "@openkaldera/registry";
import { fetchSeries, toColumns } from "@openkaldera/sdk";
import { Badge, Button, Checkbox, ConfirmDialog, ErrorState, Loading, Select } from "@openkaldera/ui";
import { useRetractRun, useRun, useTemplates, useTrace } from "../api/client";
import { retractionOf, type Detection, type RunDetail, type Template } from "../api/schemas";
import { num, Panel, RETRACT, short, SimPage, useSimPermissions, useST, useVolcano, when } from "../shared/frame";
import { envelopePath, TimePanels, type Lane } from "../visual/TimePanels";

const OUTCOME_COLOR: Record<Detection["outcome"], string> = {
  created: "var(--c-ok)",
  merged: "var(--c-accent)",
  matched: "var(--c-info)",
  recorded: "var(--c-fg-muted)",
  failed: "var(--c-bad)",
  retracted: "var(--c-warn)",
};
const OUTCOME_TONE = { created: "ok", merged: "info", matched: "info", recorded: "neutral", failed: "bad", retracted: "warn" } as const;

export function RunPage() {
  const t = useST();
  const { id = "" } = useParams();
  const run = useRun(id);
  const { volcano } = useVolcano();
  useRecordVolcano(run.data?.volcano);
  const tpls = useTemplates(volcano?.id ?? null);
  const r = run.data;
  const body = (() => {
    if (run.error) return <ErrorState error={run.error} onRetry={() => void run.refetch()} />;
    if (!r || !tpls.data) return <Loading label={t("loading")} />;
    return <RunBody r={r} templates={tpls.data} />;
  })();
  return (
    <SimPage title={r ? (r.mode === "continuous" ? t("continuousRun") : t("runTitle", { start: short(r.start), end: short(r.end) })) : t("runTitleShort")} description={t("runDescription")}>
      <p className="-mt-2 mb-[var(--d-gap-s)] text-sm">
        <Link to={`/similarity/matching?volcano=${encodeURIComponent(volcano?.id ?? "")}`} className="text-link hover:underline">
          {t("backToMatching")}
        </Link>
      </p>
      {body}
    </SimPage>
  );
}

function RunBody({ r, templates }: { r: RunDetail; templates: Template[] }) {
  const t = useST();
  const [tplId, setTpl] = useState(r.templates[0] ?? "");
  const tpl = templates.find((x) => x.id === tplId) ?? null;
  const full = { start: r.start, end: r.cursor ?? r.end };
  const [view, setView] = useState(full);
  const dets = r.detections.filter((d) => d.template === tplId);
  const stats = r.stats as Record<string, number | undefined>;
  const facts: [string, string][] = [
    [t("factStatus"), t(`status_${r.status}`)],
    [t("factScanned"), t("hoursValue", { h: num((stats.seconds_scanned ?? 0) / 3600, 1) })],
    [t("factFound"), String(r.detections.length)],
    [t("factElapsed"), stats.elapsed_s !== undefined ? `${num(stats.elapsed_s, 1)} s` : "—"],
    [t("factPosted"), r.post ? t("postedCounts", { c: stats.created ?? 0, m: stats.merged ?? 0, a: stats.matched ?? 0 }) : t("notPosted")],
    [t("factBy"), r.created_by],
  ];
  const rt = retractionOf(r);
  if (rt) {
    facts.push([
      t("factRetraction"),
      rt.status === "running"
        ? t("retractionRunning", { done: rt.removed + rt.gone + rt.reviewed + rt.failed, n: rt.candidates - rt.shared })
        : t("retractionDone", { removed: rt.removed, kept: rt.reviewed + rt.shared, failed: rt.failed, by: rt.by }),
    ]);
  }
  return (
    <div className="flex flex-col gap-[var(--d-gap)]">
      <dl className="grid grid-cols-2 gap-x-[var(--d-gap-l)] gap-y-2 rounded-xl border border-line bg-surface p-[min(0.75rem,var(--d-pad))] shadow-card sm:grid-cols-3 xl:grid-cols-6">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-fg-muted">{k}</dt>
            <dd className="truncate text-sm text-fg">{v}</dd>
          </div>
        ))}
        {r.error && <div className="col-span-full text-sm text-bad">{r.error}</div>}
      </dl>
      <Panel
        id="sm-trace"
        title={t("traceTitle")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {r.templates.length > 1 && (
              <Select aria-label={t("template")} width="auto" value={tplId} onChange={(e) => setTpl(e.target.value)} options={r.templates.map((i) => ({ value: i, label: templates.find((x) => x.id === i)?.label ?? i }))} />
            )}
            {(view.start !== full.start || view.end !== full.end) && (
              <Button size="sm" onClick={() => setView(full)}>
                {t("wholeRun")}
              </Button>
            )}
          </div>
        }
      >
        <Trace run={r} tpl={tpl} view={view} dets={dets} />
      </Panel>
      <Panel id="sm-detections" title={t("detectionsTitle", { n: dets.length })} actions={<RetractButton r={r} />}>
        <DetectionTable dets={dets} onFocus={(d) => setView(around(d.time, tpl?.duration_s ?? 10))} />
      </Panel>
    </div>
  );
}

/** A reviewer removes the run's posted events that are still the service's own, optionally only the weak ones. */
function RetractButton({ r }: { r: RunDetail }) {
  const t = useST();
  const perms = useSimPermissions();
  const retract = useRetractRun();
  const [open, setOpen] = useState(false);
  const [onlyWeak, setOnlyWeak] = useState(false);
  const posted = r.detections.filter((d) => d.outcome === "created" && d.event_id);
  const ccs = posted.map((d) => d.cc);
  const lo = ccs.length ? Math.min(...ccs) : 0;
  const hi = ccs.length ? Math.max(...ccs) : 1;
  const [cut, setCut] = useState(() => Math.round(((lo + hi) / 2) * 100) / 100);
  if (r.mode !== "batch" || !r.post) return null;
  const can = perms.can(RETRACT);
  const finished = r.status !== "queued" && r.status !== "running";
  const busy = retractionOf(r)?.status === "running";
  const chosen = onlyWeak ? posted.filter((d) => d.cc < cut) : posted;
  const reason = !can ? perms.reason(RETRACT) : !finished ? t("retractFinishFirst") : busy ? t("retractBusy") : posted.length === 0 ? t("retractNothing") : undefined;
  return (
    <>
      <Button size="sm" variant="danger" disabled={!!reason} disabledReason={reason} onClick={() => setOpen(true)}>
        {t("retractButton", { n: posted.length })}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("retractTitle")}
        description={t("retractBody")}
        confirmLabel={t("retractConfirm", { n: chosen.length })}
        confirmDisabledReason={chosen.length === 0 ? t("retractNothing") : undefined}
        busy={retract.isPending}
        error={retract.error}
        onConfirm={() => retract.mutate({ id: r.id, below_cc: onlyWeak ? cut : undefined }, { onSuccess: () => setOpen(false) })}
        onCancel={() => setOpen(false)}
      >
        <div className="flex flex-col gap-2">
          <CcStrip dets={posted} cut={onlyWeak ? cut : null} />
          <Checkbox checked={onlyWeak} onChange={setOnlyWeak}>
            {t("retractOnlyWeak")}
          </Checkbox>
          {onlyWeak && (
            <label className="flex items-center gap-2 text-sm">
              <span className="shrink-0">{t("retractBelow", { cc: num(cut, 2) })}</span>
              <input type="range" className="min-w-0 flex-1 accent-accent" min={0} max={1} step={0.01} value={cut} onChange={(e) => setCut(Number(e.target.value))} aria-label={t("retractCutAria")} />
            </label>
          )}
          <p className="text-xs text-fg-muted">{t("retractRules")}</p>
        </div>
      </ConfirmDialog>
    </>
  );
}

/** Each posted detection by its CC on a 0–1 line; those to be removed in the warning colour. */
function CcStrip({ dets, cut }: { dets: Detection[]; cut: number | null }) {
  const t = useST();
  const W = 320;
  const H = 40;
  const x = (v: number) => 6 + Math.max(0, Math.min(1, v)) * (W - 12);
  const n = cut === null ? dets.length : dets.filter((d) => d.cc < cut).length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t("retractStripAria", { n, total: dets.length })}>
      <line x1={x(0)} x2={x(1)} y1={22} y2={22} stroke="var(--c-line)" />
      {[0, 0.25, 0.5, 0.75, 1].map((v) => (
        <text key={v} x={x(v)} y={38} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">
          {v}
        </text>
      ))}
      {dets.map((d, i) => (
        <circle key={d.id} cx={x(d.cc)} cy={14 + (i % 3) * 4} r={2.5} fill={cut === null || d.cc < cut ? "var(--c-warn)" : "var(--c-fg-muted)"} fillOpacity={0.8} />
      ))}
      {cut !== null && <line x1={x(cut)} x2={x(cut)} y1={6} y2={26} stroke="var(--c-bad)" strokeDasharray="3 2" />}
    </svg>
  );
}

function around(iso: string, dur: number) {
  const t = Date.parse(iso);
  const half = Math.max(60, dur * 6) * 1000;
  return { start: new Date(t - half).toISOString(), end: new Date(t + half).toISOString() };
}

function Trace({ run, tpl, view, dets }: { run: RunDetail; tpl: Template | null; view: { start: string; end: string }; dets: Detection[] }) {
  const t = useST();
  const trace = useTrace(run.id, tpl?.id ?? null, view.start, view.end, 900);
  const sid = tpl?.channels[0]?.sid ?? null;
  const wave = useQuery({
    queryKey: ["fdsnws", "series", sid, view.start, view.end],
    queryFn: ({ signal }) => fetchSeries({ sid: sid!, start: view.start, end: view.end, maxPoints: 900 }, signal).then((s) => (s ? toColumns(s) : null)),
    enabled: !!sid,
    staleTime: 300_000,
  });
  if (!tpl) return <p className="text-sm text-fg-muted">{t("templateGone")}</p>;
  if (trace.error) return <ErrorState error={trace.error} onRetry={() => void trace.refetch()} />;
  const t0 = Date.parse(view.start) / 1000;
  const t1 = Date.parse(view.end) / 1000;
  const inView = dets.filter((d) => {
    const s = Date.parse(d.time) / 1000;
    return s >= t0 && s <= t1;
  });
  const lanes: Lane[] = [];
  const c = wave.data;
  if (c && c.t.length) {
    let peak = 0;
    for (let i = 0; i < c.t.length; i++) peak = Math.max(peak, Math.abs(c.min[i]!), Math.abs(c.max[i]!));
    lanes.push({
      id: "wave",
      label: tpl.channels[0]!.station,
      height: 110,
      aria: t("waveLaneAria", { station: tpl.channels[0]!.station, n: inView.length }),
      draw: (x, _w, h) => <path d={envelopePath(c.t, c.min, c.max, x, (v) => h / 2 - (v / (peak || 1)) * (h / 2 - 3))} fill="var(--c-fg)" fillOpacity={0.55} stroke="var(--c-fg)" strokeWidth={0.5} />,
    });
  }
  const tr = trace.data;
  if (tr && tr.t.length) {
    const ts = tr.t.map((s) => Date.parse(s) / 1000);
    lanes.push({
      id: "cc",
      label: t("ccLane"),
      height: 90,
      aria: t("ccLaneAria", { thr: num(tr.threshold.find((v) => v !== null) ?? null, 2), n: inView.length }),
      draw: (x, _w, h) => {
        const y = (v: number) => h - 3 - Math.max(0, v) * (h - 6);
        // A gap in the record (null) lifts the pen, so the line never bridges missing data.
        const line = (vs: (number | null)[]) => {
          let out = "";
          let down = false;
          vs.forEach((v, i) => {
            if (v === null) return void (down = false);
            out += `${down ? "L" : "M"}${x(ts[i]!).toFixed(1)},${y(v).toFixed(1)}`;
            down = true;
          });
          return out;
        };
        const d = line(tr.cc);
        const th = line(tr.threshold);
        return (
          <>
            <path d={d} fill="none" stroke="var(--c-accent)" strokeWidth={1} />
            <path d={th} fill="none" stroke="var(--c-warn)" strokeDasharray="4 3" strokeWidth={1} />
            {inView.map((dd) => (
              <circle key={dd.id} cx={x(Date.parse(dd.time) / 1000)} cy={y(dd.cc)} r={3} fill={OUTCOME_COLOR[dd.outcome]} />
            ))}
          </>
        );
      },
    });
  }
  if (!lanes.length) return wave.isPending || trace.isPending ? <Loading label={t("loading")} /> : <p className="text-sm text-fg-muted">{t("noTrace")}</p>;
  return (
    <>
      <TimePanels t0={t0} t1={t1} lanes={lanes} marks={inView.map((d) => ({ t: Date.parse(d.time) / 1000, color: OUTCOME_COLOR[d.outcome] }))} />
      <div className="mt-2 flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
        {(Object.keys(OUTCOME_COLOR) as Detection["outcome"][]).map((o) => (
          <span key={o} className="inline-flex items-center gap-1">
            <span aria-hidden className="inline-block h-3 w-0.5" style={{ background: OUTCOME_COLOR[o] }} />
            {t(`outcome_${o}`)}
          </span>
        ))}
        <span>{t("traceKey")}</span>
        {!c && !wave.isPending && <span>{t("noWave")}</span>}
      </div>
    </>
  );
}

function DetectionTable({ dets, onFocus }: { dets: Detection[]; onFocus: (d: Detection) => void }) {
  const t = useST();
  if (dets.length === 0) return <p className="text-sm text-fg-muted">{t("noDetections")}</p>;
  return (
    <div className="max-h-96 overflow-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{t("detectionsTitle", { n: dets.length })}</caption>
        <thead className="sticky top-0 bg-surface text-xs text-fg-muted">
          <tr>
            <th className="px-2 py-1 text-start font-normal">{t("colTime", { zone: zoneName(displayZone()) })}</th>
            <th className="px-2 py-1 text-end font-normal">{t("colCc")}</th>
            <th className="px-2 py-1 text-end font-normal">{t("colThreshold")}</th>
            <th className="px-2 py-1 text-end font-normal">{t("colStationsN")}</th>
            <th className="px-2 py-1 text-end font-normal">{t("colDm")}</th>
            <th className="px-2 py-1 text-start font-normal">{t("colOutcome")}</th>
            <th className="px-2 py-1 text-start font-normal">{t("colEvent")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/60">
          {dets.map((d) => (
            <tr key={d.id}>
              <td className="px-2 py-0.5 whitespace-nowrap">
                <button type="button" className="text-link hover:underline" onClick={() => onFocus(d)} aria-label={t("showDetection", { when: when(d.time) })}>
                  {when(d.time)}
                </button>
              </td>
              <td className="px-2 py-0.5 text-end tabular-nums">{num(d.cc, 3)}</td>
              <td className="px-2 py-0.5 text-end tabular-nums">{num(d.threshold, 3)}</td>
              <td className="px-2 py-0.5 text-end tabular-nums">{d.stations}</td>
              <td className="px-2 py-0.5 text-end tabular-nums">{d.magnitude_offset === null ? "—" : `${d.magnitude_offset >= 0 ? "+" : ""}${num(d.magnitude_offset, 2)}`}</td>
              <td className="px-2 py-0.5">
                <Badge tone={OUTCOME_TONE[d.outcome]}>{t(`outcome_${d.outcome}`)}</Badge>
              </td>
              <td className="px-2 py-0.5">
                {d.event_id ? (
                  <Link to={`/picker?event=${encodeURIComponent(d.event_id)}`} className="font-mono text-xs text-link hover:underline">
                    {d.event_id}
                  </Link>
                ) : (
                  "—"
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
