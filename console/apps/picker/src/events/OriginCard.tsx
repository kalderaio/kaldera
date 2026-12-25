/** An event's location; each arrival's residual is a bar around zero, so a bad pick stands out. */
import { useT } from "@openkaldera/app-sdk";
import { Badge, Card, CardHeader, EmptyState, Table, Td, Th } from "@openkaldera/ui";
import { originKind, originModel, type Origin } from "../api";
import { pickerMessages } from "../messages";
import { localTime } from "../shared/util";

const f = (v: number | null, d = 2, unit = "") => (v === null ? "–" : `${v.toFixed(d)}${unit}`);

export function OriginCard({ origin, timeZone, labelOf }: { origin: Origin | null; timeZone: string; labelOf: (sid: string) => string }) {
  const t = useT(pickerMessages);
  if (!origin) {
    return (
      <Card className="mb-4">
        <CardHeader title={t("location")} />
        <EmptyState title={t("notLocated")} description={t("notLocatedBody")} />
      </Card>
    );
  }
  const o = origin;
  const above = o.depth_km < 0;
  const maxRes = Math.max(0.2, ...o.arrivals.map((a) => Math.abs(a.residual_s ?? 0)));
  const arrivals = [...o.arrivals].sort((a, b) => (a.distance_km ?? 0) - (b.distance_km ?? 0));
  const kind = originKind(o);
  const computed = o.created_at ? localTime(o.created_at, timeZone).slice(0, 16) : "";
  return (
    <Card className="mb-4">
      <CardHeader
        title={t("location")}
        description={[
          o.method,
          originModel(o),
          o.evaluation_mode && t(o.evaluation_mode === "automatic" ? "automatic" : "manual"),
          computed && t(kind === "relocated" ? "relocatedAt" : "computedAt", { time: computed }),
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={o.method ? <Badge tone={kind === "relocated" ? "info" : "neutral"}>{t(`kind_${kind}`)}</Badge> : undefined}
      />
      <div className="grid gap-4 px-4 pb-4 lg:grid-cols-[auto_minmax(0,1fr)]">
        <Ellipse origin={o} kmText={t("km", { n: "1" })} label={t("ellipseLabel", { major: f(o.semi_major_km), minor: f(o.semi_minor_km), azimuth: f(o.azimuth_deg, 0) })} />
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          <Item label={t("originTime")} value={localTime(o.time, timeZone, true).slice(11)} hint={o.time_uncertainty_s !== null ? `± ${o.time_uncertainty_s.toFixed(2)} s` : undefined} />
          <Item label={t("epicentre")} value={`${o.latitude.toFixed(4)}, ${o.longitude.toFixed(4)}`} hint={o.semi_major_km !== null ? t("ellipseShort", { major: f(o.semi_major_km), minor: f(o.semi_minor_km) }) : undefined} />
          <Item
            label={t("depth")}
            value={t("km", { n: Math.abs(o.depth_km).toFixed(2) })}
            hint={`${above ? t("aboveSeaLevel") : t("belowSeaLevel")}${o.depth_uncertainty_km !== null ? ` · ± ${t("km", { n: o.depth_uncertainty_km.toFixed(2) })}` : ""}${o.depth_type === "operator assigned" ? ` · ${t("depthFixed")}` : ""}`}
          />
          <Item label={t("rms")} value={f(o.rms_s, 3, " s")} />
          <Item label={t("azimuthalGap")} value={f(o.azimuthal_gap_deg, 0, "°")} hint={o.azimuthal_gap_deg !== null && o.azimuthal_gap_deg > 180 ? t("gapWide") : undefined} />
          <Item label={t("phasesStations")} value={`${o.used_phase_count ?? "–"} / ${o.used_station_count ?? "–"}`} hint={o.min_distance_km !== null ? t("nearestStation", { km: o.min_distance_km.toFixed(1) }) : undefined} />
        </dl>
      </div>
      {arrivals.length > 0 && (
        <div className="overflow-x-auto border-t border-line">
          <Table label={t("arrivals")}>
            <thead>
              <tr>
                <Th>{t("stream")}</Th>
                <Th>{t("phase")}</Th>
                <Th align="right">{t("distance")}</Th>
                <Th align="right">{t("azimuth")}</Th>
                <Th>{t("residual")}</Th>
                <Th align="right">{t("weight")}</Th>
              </tr>
            </thead>
            <tbody>
              {arrivals.map((a) => (
                <tr key={`${a.sid}/${a.phase}`}>
                  <Td>{labelOf(a.sid)}</Td>
                  <Td>{a.phase}</Td>
                  <Td align="right"><span className="tabular-nums">{f(a.distance_km, 2, " km")}</span></Td>
                  <Td align="right"><span className="tabular-nums">{f(a.azimuth_deg, 0, "°")}</span></Td>
                  <Td><ResidualBar value={a.residual_s} max={maxRes} /></Td>
                  <Td align="right"><span className="tabular-nums">{f(a.weight, 2)}</span></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </Card>
  );
}

export function Item({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <dt className="type-eyebrow">{label}</dt>
      <dd className="mt-0.5 font-mono text-sm tabular-nums text-fg">{value}</dd>
      {hint && <dd className="text-xs text-fg-muted">{hint}</dd>}
    </div>
  );
}

/** The horizontal 68% ellipse with a 1 km scale ring for reference. */
function Ellipse({ origin, label, kmText }: { origin: Origin; label: string; kmText: string }) {
  const size = 132;
  const c = size / 2;
  const major = origin.semi_major_km ?? 0;
  const minor = origin.semi_minor_km ?? 0;
  const extent = Math.max(1, major * 1.2);
  const k = (c - 10) / extent;
  return (
    <svg role="img" aria-label={label} width={size} height={size} className="shrink-0">
      <circle cx={c} cy={c} r={k} fill="none" stroke="var(--c-line)" strokeDasharray="3 3" />
      <text x={c + k + 2} y={c - 2} className="fill-fg-subtle text-xs">{kmText}</text>
      <line x1={c} x2={c} y1={6} y2={size - 6} stroke="var(--c-line)" />
      <line x1={6} x2={size - 6} y1={c} y2={c} stroke="var(--c-line)" />
      <text x={c + 3} y={13} className="fill-fg-muted text-xs">N</text>
      {major > 0 && (
        <ellipse
          cx={c}
          cy={c}
          rx={Math.max(1, minor * k)}
          ry={Math.max(1, major * k)}
          transform={`rotate(${origin.azimuth_deg ?? 0} ${c} ${c})`}
          fill="var(--c-accent-soft)"
          stroke="var(--c-accent)"
          strokeWidth={1.5}
        />
      )}
      <circle cx={c} cy={c} r={3} fill="var(--c-accent)" />
    </svg>
  );
}

/** A residual as a bar left (early) or right (late) of zero, red when beyond half a second. */
function ResidualBar({ value, max }: { value: number | null; max: number }) {
  if (value === null) return <span className="text-fg-muted">–</span>;
  const w = 96;
  const half = w / 2;
  const len = (Math.min(Math.abs(value), max) / max) * half;
  const bad = Math.abs(value) > 0.5;
  return (
    <span className="inline-flex items-center gap-2">
      <svg aria-hidden width={w} height={10} className="shrink-0">
        <line x1={half} x2={half} y1={0} y2={10} stroke="var(--c-fg-muted)" />
        <rect x={value < 0 ? half - len : half} y={2} width={Math.max(1, len)} height={6} rx={1} fill={bad ? "var(--c-bad)" : "var(--c-accent)"} />
      </svg>
      <span className="font-mono text-xs tabular-nums text-fg">{value >= 0 ? "+" : "−"}{Math.abs(value).toFixed(3)} s</span>
    </span>
  );
}
