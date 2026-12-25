import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { formatDateTime, formatRelative, useNotify } from "@openkaldera/app-sdk";
import { Button, ChartStack, EmptyState, ErrorState, Field, ListFilter, Loading, Select, Table, Td, Textarea, textMatches, Th, useNow } from "@openkaldera/ui";
import { useInstruments, useOverview, useReadings, useReviewReading } from "../api/client";
import { QUALITIES, type Alarm, type Instrument, type Quality, type Reading } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { GasWorkspace, useGasPermissions, useGT, useVolcano } from "../shared/frame";
import { niceTicks, num, QUALITY_COLOR, QualityBadge, ratio, SampleBadge, useWidth } from "../shared/ui";
import { PlumeLegend, PlumeMap } from "../visual/PlumeMap";
import { AlarmStrip } from "../overview/OverviewPage";

const RATIOS = [
  { key: "co2_so2", label: "CO₂/SO₂", color: "var(--gs-co2)" },
  { key: "h2s_so2", label: "H₂S/SO₂", color: "var(--gs-h2s)" },
  { key: "h2o_so2", label: "H₂O/SO₂", color: "var(--gs-h2o)" },
] as const;
type RatioKey = (typeof RATIOS)[number]["key"];

export function MultigasPage() {
  const [query, setQuery] = useState("");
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
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const title = t("multigasTitle");
  if (ins.error || rs.error) return <GasWorkspace title={title}><ErrorState error={ins.error ?? rs.error} onRetry={() => { void ins.refetch(); void rs.refetch(); }} /></GasWorkspace>;
  if (!ins.data || !rs.data || !o.data || !volcano) return <GasWorkspace title={title}><Loading label={t("loading")} /></GasWorkspace>;
  if (stations.length === 0) return <GasWorkspace title={title}><EmptyState title={t("noStations")} description={t("noStationsBody")} headingLevel={2} /></GasWorkspace>;
  const overview = o.data;
  const all = rs.data;
  const readings = all.filter((x) => !focus || x.instrument_id === focus);
  const ratioAlarms = overview.alarms.filter((a) => a.kind !== "so2_flux");
  const pick = (id: string) => {
    const p = new URLSearchParams(params);
    if (focus === id) p.delete("instrument");
    else p.set("instrument", id);
    setParams(p, { replace: true });
  };
  return (
    <GasWorkspace
      title={title}
      side={{
        label: t("rimTitle"),
        storageKey: "gas.multigas.stations",
        children: (
          <div className="flex flex-col gap-[var(--d-gap)]">
            <h2 className="text-sm font-semibold text-fg">{t("rimTitle")}</h2>
            <PlumeMap volcano={volcano} instruments={stations} overview={overview} selected={focus} />
            <PlumeLegend />
            <p className="text-xs text-fg-muted">{t("rimKey")}</p>
            <ListFilter count={stations.length} value={query} onChange={setQuery} className="w-full" />
            {[...stations].sort((a, b) => Number(b.id === focus) - Number(a.id === focus)).filter((s) => s.id === focus || textMatches(query, s.display_name)).map((s) => (
              <StationCard brief={stations.length > 4 && s.id !== focus} key={s.id} s={s} latest={all.find((r) => r.instrument_id === s.id)} now={now} selected={focus === s.id} onSelect={() => pick(s.id)} />
            ))}
          </div>
        ),
      }}
      bottom={{ label: t("latestReadings"), storageKey: "gas.multigas.readings", defaultOpen: false, children: <ReadingsTable readings={readings.slice(0, 40)} stations={stations} /> }}
    >
      {ratioAlarms.length > 0 && <div className="shrink-0 lg:border-b lg:border-line lg:p-2"><AlarmStrip alarms={ratioAlarms} now={now} /></div>}
      <ChartStack
        enlarged={enlarged}
        onEnlarge={setEnlarged}
        charts={RATIOS.map((r) => ({
          id: r.key,
          title: t("ratioTitle", { ratio: r.label }),
          minHeight: 110,
          fallback: 170,
          footer: r === RATIOS[RATIOS.length - 1] || enlarged ? <RatioKeyLine stations={stations} /> : undefined,
          render: (h: number) => (
            <RatioChart height={h} k={r.key} label={r.label} color={r.color} readings={readings} stations={stations} from={Date.parse(from)} to={now} alarm={overview.alarms.find((a) => a.kind === r.key)} />
          ),
        }))}
      />
    </GasWorkspace>
  );
}

function RatioKeyLine({ stations }: { stations: Instrument[] }) {
  const t = useGT();
  return (
    <ul className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1">
      {stations.length <= 3 && stations.map((s, i) => <li key={s.id}>{`${["●", "■", "◆"][i]} ${s.display_name}`}</li>)}
      <li>{t("ratiosKey")}</li>
    </ul>
  );
}

function StationCard({ s, latest, now, selected, onSelect, brief }: { brief: boolean; s: Instrument; latest?: Reading; now: number; selected: boolean; onSelect: () => void }) {
  const t = useGT();
  if (brief)
    return (
      <button type="button" aria-label={`${s.display_name}: ${t("showOnlyStation")}`} onClick={onSelect} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-surface px-2 py-1.5 text-start text-xs hover:border-accent focus-visible:outline-2 focus-visible:outline-accent">
        <span className="text-sm font-medium text-fg">{s.display_name}</span>
        {latest && <QualityBadge q={latest.quality} />}
        <span className="ms-auto tabular-nums text-fg-muted">{latest ? RATIOS.map((r) => `${r.label} ${ratio(latest[r.key], r.key === "h2o_so2" ? 0 : 2)}`).join(" · ") : t("noReadings")}</span>
      </button>
    );
  return (
    <div className={`flex flex-col gap-2 rounded-xl border bg-surface p-[min(1rem,var(--d-pad))] shadow-card ${selected ? "border-accent" : "border-line"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="type-subheading text-fg">{s.display_name}</h3>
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
function RatioChart({ height: H, k, label, color, readings, stations, from, to, alarm }: { height: number; k: RatioKey; label: string; color: string; readings: Reading[]; stations: Instrument[]; from: number; to: number; alarm?: Alarm }) {
  const t = useGT();
  const [ref, w] = useWidth<HTMLDivElement>();
  const W = Math.max(300, w || 640);
  const pad = { l: 48, r: 10, t: 8, b: 24 };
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
          const si = stations.length > 3 ? 0 : Math.max(0, stations.findIndex((s) => s.id === r.instrument_id));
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
    </div>
  );
}

function ReadingsTable({ readings, stations }: { readings: Reading[]; stations: Instrument[] }) {
  const t = useGT();
  const perms = useGasPermissions();
  const [target, setTarget] = useState<Reading | null>(null);
  return (
    <>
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
    </>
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
