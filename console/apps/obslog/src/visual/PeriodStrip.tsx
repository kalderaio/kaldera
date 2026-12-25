/**
 * The period at a glance: one small multiple per parameter over the same bins (the alert level, earthquakes, RSAM,
 * plume height, avalanches, incandescence, rain, flow detections and aviation notices), each with its summary.
 */
import type { ReactNode } from "react";
import { LEVEL_META } from "@openkaldera/app-assessment/levels";
import type { Snapshot } from "../api/schemas";
import { fmt, useOT, type OT } from "../text";
import { useWidth } from "./useWidth";

type Level = keyof typeof LEVEL_META;
const isLevel = (v: string | null): v is Level => !!v && v in LEVEL_META;

/** The level in force in each bin: the one at the start, then each change from its bin on. */
export function levelPerBin(s: Snapshot): (string | null)[] {
  const bins = s.bins.map((b) => Date.parse(b));
  const changes = [...s.level.changes].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return bins.map((_, i) => {
    const end = bins[i + 1] ?? Infinity;
    let lv = s.level.at_start;
    for (const c of changes) if (Date.parse(c.at) < end) lv = c.level;
    return lv;
  });
}

/** The highest RSAM background of any station in each bin. */
export function rsamPerBin(s: Snapshot): (number | null)[] {
  return s.bins.map((_, i) => {
    let m: number | null = null;
    for (const st of s.rsam.stations) {
      const v = st.level[i];
      if (v !== null && v !== undefined && (m === null || v > m)) m = v;
    }
    return m;
  });
}

/** The wettest river in each bin, mm. */
export function rainPerBin(s: Snapshot): (number | null)[] {
  return s.bins.map((_, i) => {
    let m: number | null = null;
    for (const r of s.lahar.rain) {
      const v = r.mm[i];
      if (v !== null && v !== undefined && (m === null || v > m)) m = v;
    }
    return m;
  });
}

/** Which bin each instant falls in. */
export function binOf(s: Snapshot, at: string): number {
  const t = Date.parse(at);
  const bins = s.bins.map((b) => Date.parse(b));
  for (let i = bins.length - 1; i >= 0; i--) if (t >= bins[i]!) return i;
  return -1;
}

const max = (v: (number | null)[]) => v.reduce<number | null>((m, x) => (x !== null && (m === null || x > m) ? x : m), null);
const sum = (v: (number | null)[]) => v.reduce<number>((s, x) => s + (x ?? 0), 0);

type Row = { key: string; label: string; summary: string; status: string; draw: (w: number, h: number) => ReactNode };

export function PeriodStrip({ s, tz }: { s: Snapshot; tz: string }) {
  const t = useOT();
  const [ref, width] = useWidth(720);
  const narrow = width < 560;
  const labelW = narrow ? 0 : 150;
  const sumW = narrow ? 0 : 130;
  const plotW = Math.max(120, width - labelW - sumW - 16);
  const h = 30;
  const n = Math.max(1, s.bins.length);
  const bw = plotW / n;
  const rows = buildRows(t, s, bw, h);
  const tickEvery = s.bin === "hour" ? (n <= 6 ? 1 : n <= 12 ? 2 : 6) : n <= 7 ? 1 : 7;

  return (
    <div ref={ref} className="w-full">
      <ul className="flex flex-col divide-y divide-line" aria-label={t("stripLabel")}>
        {rows.map((r) => (
          <li key={r.key} className={narrow ? "py-2" : "grid items-center gap-2 py-1.5"} style={narrow ? undefined : { gridTemplateColumns: `${labelW}px ${plotW}px ${sumW}px` }}>
            <div className={narrow ? "mb-1 flex items-baseline justify-between gap-2" : ""}>
              <span className="text-sm font-medium text-fg">{r.label}</span>
              {narrow && <span className="text-xs tabular-nums text-fg-muted">{r.status === "ok" ? r.summary : t(`status_${r.status}` as "status_unavailable")}</span>}
            </div>
            {r.status === "ok" ? (
              <svg role="img" aria-label={`${r.label}: ${r.summary}`} width={plotW} height={h} viewBox={`0 0 ${plotW} ${h}`} className="block max-w-full">
                <line x1={0} x2={plotW} y1={h - 0.5} y2={h - 0.5} stroke="var(--c-line)" />
                {r.draw(plotW, h)}
              </svg>
            ) : (
              <div className="flex h-[30px] items-center rounded border border-dashed border-line px-2 text-xs text-fg-muted">{t(`status_${r.status}` as "status_unavailable")}</div>
            )}
            {!narrow && <span className="text-right text-xs tabular-nums text-fg-muted">{r.status === "ok" ? r.summary : ""}</span>}
          </li>
        ))}
      </ul>
      <svg width={narrow ? plotW : width} height={18} className="block max-w-full" aria-hidden>
        {s.bins.map((b, i) =>
          i % tickEvery === 0 ? (
            <text key={b} x={labelW + (narrow ? 0 : 8) + i * bw + 1} y={13} fontSize={12} fill="var(--c-fg-muted)">
              {s.bin === "hour" ? fmt.time(b, tz) : new Intl.DateTimeFormat(undefined, { day: "numeric", timeZone: tz }).format(Date.parse(b))}
            </text>
          ) : null,
        )}
      </svg>
    </div>
  );
}

function bars(values: (number | null)[], bw: number, h: number, color: string) {
  const top = Math.max(1, max(values) ?? 0);
  return values.map((v, i) => (v ? <rect key={i} x={i * bw + bw * 0.12} width={Math.max(1, bw * 0.76)} y={h - 1 - (v / top) * (h - 4)} height={(v / top) * (h - 4)} fill={color} rx={1} /> : null));
}

function line(values: (number | null)[], bw: number, h: number, color: string) {
  const top = Math.max(1e-9, max(values) ?? 0);
  let d = "";
  values.forEach((v, i) => {
    if (v === null) return;
    const x = i * bw + bw / 2;
    const y = h - 2 - (v / top) * (h - 6);
    d += `${d && values[i - 1] !== null ? "L" : "M"}${x},${y}`;
  });
  return <path d={d} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" />;
}

function ticks(idx: number[], bw: number, h: number, color: string) {
  return idx.filter((i) => i >= 0).map((i, k) => <rect key={k} x={i * bw + bw / 2 - 2} y={4} width={4} height={h - 8} rx={2} fill={color} />);
}

function buildRows(t: OT, s: Snapshot, bw: number, h: number): Row[] {
  const levels = levelPerBin(s);
  const rsam = rsamPerBin(s);
  const rain = rainPerBin(s);
  const plume = s.observations.plume_height_m;
  const evs = s.observations.events;
  const glow = s.observations.incandescence;
  const flowIdx = s.lahar.flow_events.map((e) => binOf(s, e.detected_at));
  const vonaIdx = s.aviation.notices.map((n) => (n.sent_at ? binOf(s, n.sent_at) : -1));
  const plumeMax = max(plume);
  const rsamMax = max(rsam);
  const rainMax = max(rain);
  return [
    {
      key: "level",
      label: t("rowLevel"),
      status: s.level.status,
      summary: isLevel(s.level.at_end) ? `${LEVEL_META[s.level.at_end].numeral} ${LEVEL_META[s.level.at_end].name}` : t("levelNone"),
      draw: (_w, hh) =>
        levels.map((lv, i) =>
          isLevel(lv) ? (
            <rect key={i} x={i * bw} width={bw + 0.5} y={6} height={hh - 12} fill={LEVEL_META[lv].color} />
          ) : (
            <rect key={i} x={i * bw} width={bw + 0.5} y={6} height={hh - 12} fill="var(--c-surface-2)" />
          ),
        ),
    },
    { key: "quakes", label: t("rowQuakes"), status: s.seismicity.status, summary: t("sumQuakes", { count: s.seismicity.events }), draw: () => bars(s.seismicity.total, bw, h, "var(--c-accent)") },
    { key: "rsam", label: t("rowRsam"), status: s.rsam.status, summary: rsamMax !== null ? t("sumRsam", { v: fmt.num(rsamMax, 1) }) : t("noData"), draw: () => line(rsam, bw, h, "var(--c-teal)") },
    { key: "plume", label: t("rowPlume"), status: s.observations.status, summary: plumeMax !== null ? t("sumPlume", { m: fmt.num(plumeMax) }) : t("noPlume"), draw: () => bars(plume, bw, h, "#868e96") },
    {
      key: "avalanches",
      label: t("rowAvalanches"),
      status: s.observations.status,
      summary: t("sumAvalanches", { count: sum(evs), km: s.observations.max_runout_m !== null ? fmt.num(s.observations.max_runout_m / 1000, 1) : "–" }),
      draw: () => bars(evs, bw, h, "var(--c-warn)"),
    },
    {
      key: "glow",
      label: t("rowGlow"),
      status: s.observations.status,
      summary: t("sumGlow", { count: glow.filter((g) => g > 0).length }),
      draw: (_w, hh) => glow.map((g, i) => (g > 0 ? <rect key={i} x={i * bw + 1} width={Math.max(1, bw - 2)} y={6} height={hh - 12} rx={2} fill="#f76707" fillOpacity={0.25 + g * 0.25} /> : null)),
    },
    { key: "rain", label: t("rowRain"), status: s.lahar.status, summary: rainMax !== null ? t("sumRain", { mm: fmt.num(Math.max(...s.lahar.rain.map((r) => r.total_mm)), 1) }) : t("noData"), draw: () => bars(rain, bw, h, "var(--c-info)") },
    { key: "flows", label: t("rowFlows"), status: s.lahar.status, summary: t("sumFlows", { count: s.lahar.flow_events.length }), draw: () => ticks(flowIdx, bw, h, "var(--c-bad)") },
    { key: "vona", label: t("rowVona"), status: s.aviation.status, summary: t("sumVona", { count: s.aviation.notices.length }), draw: () => ticks(vonaIdx, bw, h, "var(--c-accent)") },
  ];
}
