import { formatDateTime } from "@openkaldera/app-sdk";
import type { Detector, DetectorState, DetectorStatus, DownstreamPoint, FlowEvent, Gauge, GaugeStatus, PointKind, River } from "../api/schemas";
import { chainageKm } from "../model/geo";
import { frontNowKm } from "../model/flow";
import { useWidth } from "./charts";
import { useLT } from "./frame";
import { km as kmText, mm, pointKindLabel, useMinutesText } from "./ui";

const DET_FILL: Record<DetectorState, string> = { quiet: "var(--c-ok)", elevated: "var(--c-warn)", flow: "var(--c-bad)", offline: "var(--c-surface)" };
const HOLD_MS = 3 * 3_600_000;

export type SchematicGauge = { gauge: Gauge; status?: GaugeStatus };

/** A place downstream as a small picture of what it is. */
function PlaceIcon({ kind, x, y }: { kind: PointKind; x: number; y: number }) {
  const ink = "var(--c-fg-muted)";
  switch (kind) {
    case "village":
      return (
        <g transform={`translate(${x},${y})`}>
          <path d="M-7,1 L0,-6 L7,1 Z" fill={ink} />
          <rect x={-5} y={1} width={10} height={7} fill="var(--c-surface)" stroke={ink} strokeWidth={1.5} />
        </g>
      );
    case "bridge":
      return (
        <g transform={`translate(${x},${y})`} fill="none" stroke={ink} strokeWidth={2}>
          <path d="M-10,-4 H10" />
          <path d="M-8,4 Q0,-6 8,4" />
        </g>
      );
    case "sand_mining":
      return (
        <g transform={`translate(${x},${y})`}>
          <path d="M-9,6 L-2,-4 L5,6 Z" fill={ink} opacity={0.55} />
          <rect x={2} y={0} width={8} height={4} rx={1} fill={ink} />
          <circle cx={4} cy={6} r={1.6} fill={ink} />
          <circle cx={8.5} cy={6} r={1.6} fill={ink} />
        </g>
      );
    case "road":
      return (
        <g transform={`translate(${x},${y})`} stroke={ink} strokeWidth={2}>
          <path d="M-4,-7 L-4,7 M4,-7 L4,7" />
        </g>
      );
    case "dam":
      return <rect x={x - 3} y={y - 7} width={6} height={14} rx={1} fill={ink} />;
    default:
      return <circle cx={x} cy={y} r={4} fill="var(--c-surface)" stroke={ink} strokeWidth={1.5} />;
  }
}

/**
 * A river drawn as its channel running from the summit down to the plain, with everything along it at its real
 * distance: flow detectors by state above the channel, rain gauges as small cylinders filled against the hourly
 * thresholds, the places downstream as pictures below it, and a detected lahar front moving down with its arrival
 * times. The compact form fits a row of an overview.
 */
export function RiverSchematic({
  river, detectors, detectorStatus, points, gauges = [], event, now, compact = false,
}: {
  river: River;
  detectors: Detector[];
  detectorStatus: DetectorStatus[];
  points: DownstreamPoint[];
  gauges?: SchematicGauge[];
  event: FlowEvent | null;
  now: number;
  compact?: boolean;
}) {
  const t = useLT();
  const minutes = useMinutesText();
  const [ref, w] = useWidth<HTMLDivElement>();
  const narrow = w < 640;
  const dets = [...detectors].sort((a, b) => a.distance_km - b.distance_km);
  const places = [...points].sort((a, b) => a.distance_km - b.distance_km);
  const gaugeAt = gauges.map((g) => ({ ...g, km: chainageKm(river.channel, { lon: g.gauge.lon, lat: g.gauge.lat }) }));
  const maxKm = Math.ceil(Math.max(10, ...places.map((p) => p.distance_km), ...dets.map((d) => d.distance_km)) + 1.5);

  const h = compact ? (narrow ? 162 : 144) : narrow ? 300 : 270;
  const padL = compact ? 34 : 44;
  const padR = 18;
  const top = compact ? 40 : 70;
  const base = compact ? h - 56 : h - (narrow ? 104 : 90);
  const iw = Math.max(10, w - padL - padR);
  const x = (k: number) => padL + (Math.min(k, maxKm) / maxKm) * iw;
  // The slope steepens toward the summit, as a volcano's flank does.
  const y = (k: number) => base - (base - top) * Math.exp(-Math.min(k, maxKm) / (maxKm * 0.32));
  const slope = Array.from({ length: 41 }, (_, i) => (i / 40) * maxKm);
  const line = slope.map((k, i) => `${i ? "L" : "M"}${x(k).toFixed(1)},${y(k).toFixed(1)}`).join("");
  const ground = `${line}L${x(maxKm)},${h - 14}L${x(0) - padL + 2},${h - 14}L${x(0) - padL + 2},${y(0)}Z`;

  const sightings = event
    ? event.stations.flatMap((s) => {
        const d = dets.find((x) => x.id === s.detector_id);
        return d ? [{ distance_km: d.distance_km, onset: s.onset }] : [];
      })
    : [];
  const live = !!event && event.status !== "rejected" && now - Date.parse(event.detected_at) < HOLD_MS;
  const frontKm = live ? frontNowKm(sightings, event.front_speed_ms, now) : null;
  const firstKm = sightings.length ? Math.min(...sightings.map((s) => s.distance_km)) : null;
  const front = frontKm !== null && firstKm !== null ? { from: firstKm, to: Math.min(frontKm, maxKm) } : null;
  const frontPath = front
    ? Array.from({ length: 21 }, (_, i) => front.from + ((front.to - front.from) * i) / 20).map((k, i) => `${i ? "L" : "M"}${x(k).toFixed(1)},${y(k).toFixed(1)}`).join("")
    : "";
  const ticks = Array.from({ length: Math.floor(maxKm / (narrow || compact ? 5 : 2)) + 1 }, (_, i) => i * (narrow || compact ? 5 : 2));
  const etaOf = (p: DownstreamPoint) => {
    const a = live ? event?.arrivals.find((x) => x.point_id === p.id) : undefined;
    if (!a) return null;
    return { passed: a.passed, text: a.passed ? t("etaPassed") : t("etaIn", { time: minutes(Date.parse(a.eta) - now) }) };
  };
  const wanted = (p: DownstreamPoint) => !compact || p.kind === "village" || (live && etaOf(p) !== null && !etaOf(p)!.passed);
  // In the small drawing a label that would run into the one before it is left to the caption.
  const labelled = new Set<string>();
  let lastRight = -Infinity;
  for (const p of [...places].sort((a, b) => a.distance_km - b.distance_km)) {
    if (!wanted(p)) continue;
    const half = (p.display_name.length * 7) / 2;
    if (compact && x(p.distance_km) - half < lastRight + 6) continue;
    labelled.add(p.id);
    lastRight = x(p.distance_km) + half;
  }
  const labelPlace = (p: DownstreamPoint) => labelled.has(p.id);
  const detName = (d: Detector) => (narrow ? d.display_name.split(" ").slice(-1)[0]! : d.display_name);
  const seenAt = (d: Detector) => event?.stations.find((s) => s.detector_id === d.id);
  const named = new Set<string>();
  const rowEnd = [-Infinity, -Infinity];
  dets.forEach((d, i) => {
    const half = ((detName(d).length + (seenAt(d) ? 8 : 0)) * 7) / 2;
    if (x(d.distance_km) - half < rowEnd[i % 2]! + 6) return;
    named.add(d.id);
    rowEnd[i % 2] = x(d.distance_km) + half;
  });
  const halo = { stroke: "var(--c-surface)", strokeWidth: 3, paintOrder: "stroke" as const };
  const summary = t("schematicLabel", { river: river.display_name, detectors: dets.length, points: places.length, gauges: gauges.length });

  return (
    <figure className="min-w-0">
      <div ref={ref}>
        {w > 0 && (
          <svg width={w} height={h} role="img" aria-label={summary} className="block select-none">
            <defs>
              <linearGradient id={`lh-sky-${river.id}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--c-surface)" stopOpacity={0} />
                <stop offset="1" stopColor="var(--lh-catchment)" />
              </linearGradient>
              <pattern id={`lh-gh-${river.id}`} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="4" stroke="var(--c-fg-muted)" strokeWidth="1" opacity={0.6} />
              </pattern>
            </defs>
            <path d={ground} fill="var(--c-surface-2)" />
            <path d={`M${x(0) - 22},${y(0) + 2}L${x(0)},${top - (compact ? 20 : 30)}L${x(0) + 26},${y(1.5)}Z`} fill="var(--c-fg-muted)" opacity={0.35} />
            <text x={compact ? 2 : x(0) + 4} y={compact ? h - 2 : y(0) + 26} fontSize={12} fill="var(--c-fg-muted)">{t("summit")}</text>
            <path d={line} fill="none" stroke="var(--lh-river)" strokeWidth={compact ? 4 : 6} strokeLinecap="round" strokeLinejoin="round" />
            {!compact && ticks.map((k) => (
              <text key={k} x={x(k)} y={h - 2} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{t("kmShort", { km: k })}</text>
            ))}
            {compact && <text x={x(maxKm)} y={h - 2} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{t("kmShort", { km: maxKm })}</text>}
            {front && (
              <g>
                <path d={frontPath} fill="none" stroke="var(--c-bad)" strokeWidth={compact ? 9 : 12} strokeLinecap="round" opacity={0.9} />
                <circle cx={x(front.to)} cy={y(front.to)} r={compact ? 6 : 8} fill="var(--c-bad)" stroke="var(--c-surface)" strokeWidth={2} />
                <path d={`M${x(front.to) + (compact ? 8 : 11)},${y(front.to)}l-7,-5v10z`} fill="var(--c-bad)" />
                <text x={Math.min(x(front.to), w - 4)} y={y(front.to) - (compact ? 12 : 16)} textAnchor={x(front.to) > w - 60 ? "end" : "middle"} fontSize={12} fontWeight={700} fill="var(--c-bad)" {...halo}>
                  {t("frontHere")}
                </text>
              </g>
            )}
            {gaugeAt.map(({ gauge, status, km }) => {
              const th = river.thresholds.rain_1h_mm;
              const v = status?.r1h ?? 0;
              const cap = th.warning * 1.25;
              const gh = compact ? 16 : 24;
              const gw = compact ? 8 : 11;
              const cx = x(km);
              const cy = y(km) - (compact ? 14 : 22);
              const fill = Math.min(1, v / cap) * gh;
              const stopped = status?.state !== "reporting";
              const tone = v >= th.warning ? "var(--c-bad)" : v >= th.watch ? "var(--c-warn)" : "var(--lh-rain-3)";
              return (
                <g key={gauge.id}>
                  <title>{`${gauge.display_name}: ${t("gaugeCylinderText", { v: mm(v), watch: th.watch, warning: th.warning })}${status && stopped ? ` · ${t(`gauge_${status.state}`)}` : ""}`}</title>
                  <rect x={cx - gw / 2} y={cy - gh} width={gw} height={gh} rx={2} fill="var(--c-surface)" stroke="var(--c-fg-muted)" strokeWidth={1.2} strokeDasharray={stopped ? "2 2" : undefined} />
                  {stopped ? (
                    <rect x={cx - gw / 2} y={cy - gh} width={gw} height={gh} rx={2} fill={`url(#lh-gh-${river.id})`} />
                  ) : (
                    <rect x={cx - gw / 2 + 1} y={cy - fill} width={gw - 2} height={fill} rx={1} fill={tone} />
                  )}
                  <line x1={cx - gw / 2 - 2} x2={cx + gw / 2 + 2} y1={cy - (th.watch / cap) * gh} y2={cy - (th.watch / cap) * gh} stroke="var(--c-warn)" strokeWidth={1.5} />
                  <line x1={cx - gw / 2 - 2} x2={cx + gw / 2 + 2} y1={cy - (th.warning / cap) * gh} y2={cy - (th.warning / cap) * gh} stroke="var(--c-bad)" strokeWidth={1.5} />
                </g>
              );
            })}
            {dets.map((d, i) => {
              const s = detectorStatus.find((x) => x.detector_id === d.id)?.state ?? "offline";
              const cx = x(d.distance_km);
              const cy = y(d.distance_km);
              const lift = compact ? 0 : 26 + (i % 2) * 18;
              const seen = seenAt(d);
              return (
                <g key={d.id}>
                  <title>{`${d.display_name}: ${t(`detector_${s}`)}`}</title>
                  {!compact && named.has(d.id) && <line x1={cx} x2={cx} y1={cy - 8} y2={cy - lift} stroke="var(--c-line)" />}
                  <path d={`M${cx},${cy - 17}L${cx + 7},${cy - 5}L${cx - 7},${cy - 5}Z`} fill={DET_FILL[s]} stroke={s === "offline" ? "var(--c-fg-muted)" : "var(--c-surface)"} strokeWidth={1.5} strokeDasharray={s === "offline" ? "3 2" : undefined} />
                  {!compact && named.has(d.id) && (
                    <text x={cx} y={cy - lift - 4} textAnchor="middle" fontSize={12} fill="var(--c-fg)" {...halo}>
                      {detName(d)}
                      {seen ? ` · ${formatDateTime(seen.onset, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}` : ""}
                    </text>
                  )}
                </g>
              );
            })}
            {places.map((p, i) => {
              const cx = x(p.distance_km);
              const cy = y(p.distance_km);
              const eta = etaOf(p);
              const drop = compact ? 18 : 22 + (i % (narrow ? 3 : 2)) * 30;
              return (
                <g key={p.id}>
                  <title>{`${p.display_name}, ${pointKindLabel(t, p.kind)}, ${t("kmFromSummit", { km: kmText(p.distance_km) })}${eta ? `, ${eta.text}` : ""}`}</title>
                  <PlaceIcon kind={p.kind} x={cx} y={cy + 12} />
                  {labelPlace(p) && (
                    <>
                      {!compact && <line x1={cx} x2={cx} y1={cy + 22} y2={cy + drop + 4} stroke="var(--c-line)" />}
                      <text x={cx} y={cy + drop + 18} textAnchor="middle" fontSize={12} fill="var(--c-fg)" {...halo}>{p.display_name}</text>
                      {eta && !(compact && eta.passed) && (
                        <text x={cx} y={cy + drop + 32} textAnchor="middle" fontSize={12} fontWeight={600} fill={eta.passed ? "var(--c-fg-muted)" : "var(--c-bad)"} {...halo}>{eta.text}</text>
                      )}
                    </>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <figcaption className="sr-only">
        {[
          ...dets.map((d) => `${d.display_name}, ${t(`detector_${detectorStatus.find((x) => x.detector_id === d.id)?.state ?? "offline"}`)}, ${t("kmFromSummit", { km: kmText(d.distance_km) })}`),
          ...places.map((p) => `${p.display_name}, ${pointKindLabel(t, p.kind)}, ${t("kmFromSummit", { km: kmText(p.distance_km) })}${etaOf(p) ? `, ${etaOf(p)!.text}` : ""}`),
          ...gaugeAt.map((g) => `${g.gauge.display_name}, ${t("gaugeCylinderText", { v: mm(g.status?.r1h ?? 0), watch: river.thresholds.rain_1h_mm.watch, warning: river.thresholds.rain_1h_mm.warning })}`),
        ].join("; ")}
      </figcaption>
    </figure>
  );
}
