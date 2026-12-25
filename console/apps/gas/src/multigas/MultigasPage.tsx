import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { formatDateTime, formatRelative, useNotify } from "@kalderaio/app-sdk";
import { Button, EmptyState, ErrorState, Field, Loading, Select, Table, Td, Textarea, Th, useNow } from "@kalderaio/ui";
import { useInstruments, useOverview, useReadings, useReviewReading } from "../api/client";
import { QUALITIES, type Alarm, type Instrument, type Quality, type Reading } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { GasPage, useGasPermissions, useGT, useVolcano } from "../shared/frame";
import { niceTicks, num, Panel, QUALITY_COLOR, QualityBadge, ratio, SampleBadge, useWidth } from "../shared/ui";
import { PlumeLegend, PlumeMap } from "../visual/PlumeMap";
import { AlarmStrip } from "../overview/OverviewPage";

const RATIOS = [
  { key: "co2_so2", label: "CO₂/SO₂", color: "var(--gs-co2)" },
  { key: "h2s_so2", label: "H₂S/SO₂", color: "var(--gs-h2s)" },
  { key: "h2o_so2", label: "H₂O/SO₂", color: "var(--gs-h2o)" },
] as const;
type RatioKey = (typeof RATIOS)[number]["key"];

export function MultigasPage() {
  const t = useGT();
  const { volcano } = useVolcano();
  const now = useNow(60_000);
  const from = useMemo(() => new Date(Math.floor(now / 600_000) * 600_000 - 72 * 3600_000).toISOString(), [now]);
  const ins = useInstruments(volcano?.id ?? null);
  const o = useOverview(volcano?.id ?? null);
  const rs = useReadings(volcano?.id ?? null, from);
  const [params, setParams] = useSearchParams();
  const stations = (ins.data ?? []).filter((i) => i.kind === "multigas");
  const focus = params.get("instrument");
  const body = (() => {
    if (ins.error || rs.error) return <ErrorState error={ins.error ?? rs.error} onRetry={() => { void ins.refetch(); void rs.refetch(); }} />;
    if (!ins.data || !rs.data || !o.data || !volcano) return <Loading label={t("loading")} />;
    if (stations.length === 0) return <EmptyState title={t("noStations")} description={t("noStationsBody")} headingLevel={2} />;
    const ratioAlarms = o.data.alarms.filter((a) => a.kind !== "so2_flux");
    return (
      <div className="flex flex-col gap-[var(--d-gap-l)]">
        {ratioAlarms.length > 0 && <AlarmStrip alarms={ratioAlarms} now={now} />}
        <div className="grid items-start gap-[var(--d-gap-l)] xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Panel id="gs-rim" title={t("rimTitle")}>
            <PlumeMap volcano={volcano} instruments={stations} overview={o.data} selected={focus} />
            <div className="mt-[var(--d-gap-s)]"><PlumeLegend /></div>
            <p className="mt-2 text-xs text-fg-muted">{t("rimKey")}</p>
          </Panel>
          <div className="flex min-w-0 flex-col gap-[var(--d-gap-l)]">
            <div className="grid content-start gap-[var(--d-gap)] sm:grid-cols-2 sm:[&>*:last-child:nth-child(odd)]:col-span-2">
              {stations.map((s) => (
                <StationCard key={s.id} s={s} latest={rs.data!.find((r) => r.instrument_id === s.id)} now={now} selected={focus === s.id}
                  onSelect={() => { const p = new URLSearchParams(params); if (focus === s.id) p.delete("instrument"); else p.set("instrument", s.id); setParams(p, { replace: true }); }} />
              ))}
            </div>
            <Panel id="gs-ratios" title={t("ratiosTitle")} actions={<span className="text-xs text-fg-muted">{t("ratiosKey")}</span>}>
              <div className="flex flex-col gap-[var(--d-gap)]">
                {RATIOS.map((r) => (
                  <RatioChart key={r.key} k={r.key} label={r.label} color={r.color} readings={rs.data!.filter((x) => !focus || x.instrument_id === focus)} stations={stations} from={Date.parse(from)} to={now}
                    alarm={o.data!.alarms.find((a) => a.kind === r.key)} />
                ))}
              </div>
            </Panel>
          </div>
        </div>
        <ReadingsTable readings={rs.data.filter((x) => !focus || x.instrument_id === focus).slice(0, 40)} stations={stations} />
      </div>
    );
  })();
  return <GasPage title={t("multigasTitle")} description={t("multigasDescription")}>{body}</GasPage>;
}

function StationCard({ s, latest, now, selected, onSelect }: { s: Instrument; latest?: Reading; now: number; selected: boolean; onSelect: () => void }) {
  const t = useGT();
  return (
    <div className={`flex flex-col gap-2 rounded-xl border bg-surface p-[min(1rem,var(--d-pad))] shadow-card ${selected ? "border-accent" : "border-line"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="type-subheading text-fg">{s.display_name}</h2>
        {s.origin === "sample" && <SampleBadge />}
        {latest && <QualityBadge q={latest.quality} />}
      </div>
      {latest ? (
        <>
          <dl className="grid grid-cols-3 gap-2">
            {RATIOS.map((r) => (
              <div key={r.key} className="rounded-md bg-surface-2 p-2">
                <dt className="text-xs text-fg-muted">{r.label}</dt>
                <dd className="type-figure text-lg text-fg">{ratio(latest[r.key], r.key === "h2o_so2" ? 0 : 2)}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-fg-muted">
            {t("readingLine", { when: formatRelative(latest.at, now), so2: num(latest.so2_peak_ppm, 1), r2: latest.r2_co2 === null ? "—" : num(latest.r2_co2, 2) })}
            {latest.flags.length > 0 && ` · ${latest.flags.map((f) => t(`flag_${f}` as "flag_wind")).join(", ")}`}
          </p>
        </>
      ) : <p className="text-sm text-fg-muted">{t("noReadings")}</p>}
      <Button size="sm" variant="ghost" aria-pressed={selected} onClick={onSelect}>{selected ? t("showAllStations") : t("showOnlyStation")}</Button>
    </div>
  );
}

/** One ratio over the last three days: each station's readings as points, solid when usable and hollow when poor. */
function RatioChart({ k, label, color, readings, stations, from, to, alarm }: { k: RatioKey; label: string; color: string; readings: Reading[]; stations: Instrument[]; from: number; to: number; alarm?: Alarm }) {
  const t = useGT();
  const [ref, w] = useWidth<HTMLDivElement>();
  const W = Math.max(300, w || 640);
  const H = 150;
  const pad = { l: 48, r: 10, t: 18, b: 24 };
  const pts = readings.filter((r) => r[k] !== null);
  const usable = pts.filter((r) => r.quality !== "poor").map((r) => r[k]!);
  const hi = Math.max(1, ...usable, alarm?.threshold ?? 0) * 1.1;
  const ticks = niceTicks(0, hi, 3);
  const top = ticks[ticks.length - 1] ?? hi;
  const x = (ms: number) => pad.l + ((ms - from) / (to - from)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - Math.min(v, top) / top) * (H - pad.t - pad.b);
  const shapes = ["circle", "square", "diamond"] as const;
  const latest = pts[0];
  return (
    <div ref={ref}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" className="block w-full" aria-label={t("ratioChartLabel", { ratio: label, n: pts.length, latest: latest ? num(latest[k]!, 2) : "—" })}>
        <text x={pad.l} y={12} fontSize={12} fontWeight={600} fill="var(--c-fg)">{label}</text>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--c-line)" />
            <text x={pad.l - 6} y={y(v) + 4} fontSize={12} textAnchor="end" fill="var(--c-fg-subtle)">{num(v, v % 1 ? 1 : 0)}</text>
          </g>
        ))}
        {alarm?.baseline !== null && alarm?.baseline !== undefined && (
          <g>
            <line x1={pad.l} x2={W - pad.r} y1={y(alarm.baseline)} y2={y(alarm.baseline)} stroke="var(--c-fg-muted)" strokeDasharray="2 3" />
            <text x={pad.l + 4} y={y(alarm.baseline) + 13} fontSize={12} fill="var(--c-fg-muted)" paintOrder="stroke" stroke="var(--c-surface)" strokeWidth={3}>{t("baseline")}</text>
            <line x1={pad.l} x2={W - pad.r} y1={y(alarm.threshold)} y2={y(alarm.threshold)} stroke="var(--c-warn)" strokeDasharray="6 3" />
            <text x={pad.l + 4} y={y(alarm.threshold) - 3} fontSize={12} fill="var(--c-warn)" paintOrder="stroke" stroke="var(--c-surface)" strokeWidth={3}>{t("jumpThreshold")}</text>
          </g>
        )}
        {pts.map((r) => {
          const si = Math.max(0, stations.findIndex((s) => s.id === r.instrument_id)) % 3;
          const cx = x(Date.parse(r.at));
          const cy = y(r[k]!);
          const poor = r.quality === "poor";
          const fill = poor ? "none" : r.quality === "fair" ? QUALITY_COLOR.fair : color;
          const stroke = poor ? QUALITY_COLOR.poor : color;
          return shapes[si] === "circle" ? <circle key={r.id} cx={cx} cy={cy} r={3} fill={fill} stroke={stroke} />
            : shapes[si] === "square" ? <rect key={r.id} x={cx - 3} y={cy - 3} width={6} height={6} fill={fill} stroke={stroke} />
            : <path key={r.id} d={`M${cx},${cy - 4} L${cx + 4},${cy} L${cx},${cy + 4} L${cx - 4},${cy} Z`} fill={fill} stroke={stroke} />;
        })}
        {[0, 1, 2, 3].map((d) => (
          <text key={d} x={x(from + d * 24 * 3600_000)} y={H - 6} fontSize={12} textAnchor={d === 0 ? "start" : d === 3 ? "end" : "middle"} fill="var(--c-fg-subtle)">
            {formatDateTime(from + d * 24 * 3600_000, { day: "numeric", month: "short" })}
          </text>
        ))}
      </svg>
      <ul className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 ps-12 text-xs text-fg-muted">
        {stations.map((s, i) => <li key={s.id}>{`${["●", "■", "◆"][i % 3]} ${s.display_name}`}</li>)}
        <li>{t("hollowPoor")}</li>
      </ul>
    </div>
  );
}

function ReadingsTable({ readings, stations }: { readings: Reading[]; stations: Instrument[] }) {
  const t = useGT();
  const perms = useGasPermissions();
  const [target, setTarget] = useState<Reading | null>(null);
  return (
    <Panel id="gs-readings" title={t("latestReadings")}>
      <div className="overflow-x-auto">
        <Table label={t("latestReadings")}>
          <thead>
            <tr>
              <Th>{t("time")}</Th><Th>{t("station")}</Th><Th align="right">{t("so2Ppm")}</Th><Th align="right">{t("r_co2_so2")}</Th><Th align="right">{t("r_h2s_so2")}</Th><Th align="right">r²</Th><Th>{t("quality")}</Th><Th>{t("flags")}</Th>
              {perms.can("gas.data.review") && <Th><span className="sr-only">{t("actions")}</span></Th>}
            </tr>
          </thead>
          <tbody>
            {readings.map((r) => (
              <tr key={r.id} className="border-t border-line">
                <Td>{formatDateTime(r.at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</Td>
                <Td>{stations.find((s) => s.id === r.instrument_id)?.display_name ?? r.instrument_id}</Td>
                <Td align="right">{num(r.so2_peak_ppm, 1)}</Td>
                <Td align="right">{ratio(r.co2_so2)}</Td>
                <Td align="right">{ratio(r.h2s_so2, 3)}</Td>
                <Td align="right">{ratio(r.r2_co2)}</Td>
                <Td><QualityBadge q={r.quality} /></Td>
                <Td>{r.flags.map((f) => t(`flag_${f}` as "flag_wind")).join(", ") || "—"}</Td>
                {perms.can("gas.data.review") && <Td><Button size="sm" variant="ghost" onClick={() => setTarget(r)}>{t("review")}</Button></Td>}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {target && <ReviewReading r={target} onClose={() => setTarget(null)} />}
    </Panel>
  );
}

function ReviewReading({ r, onClose }: { r: Reading; onClose: () => void }) {
  const t = useGT();
  const notify = useNotify();
  const m = useReviewReading();
  const [q, setQ] = useState<Quality>(r.quality);
  const [note, setNote] = useState("");
  return (
    <FormDialog open title={t("reviewQuality")} description={t("reviewReadingBody")} submitLabel={t("save")} pending={m.isPending} error={m.error} onClose={onClose}
      onSubmit={() => m.mutate({ id: r.id, quality: q, note }, { onSuccess: () => { notify({ type: "success", header: t("reviewSaved") }); onClose(); } })}>
      <Field label={t("quality")}><Select value={q} onChange={(e) => setQ(e.target.value as Quality)} options={QUALITIES.map((x) => ({ value: x, label: t(`q_${x}`) }))} /></Field>
      <Field label={t("note")}><Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} /></Field>
    </FormDialog>
  );
}
