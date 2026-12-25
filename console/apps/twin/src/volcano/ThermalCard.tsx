/**
 * The volcano's thermal cameras, each region of interest drawn as a gauge against its limit, the satellite hotspots
 * near it and the thermal alarms standing now. Live, a region shows its latest reading; replaying, its hottest reading
 * up to the time shown.
 */
import { Link } from "react-router";
import { ArrowUpRight, Flame, Satellite } from "lucide-react";
import { formatDateTime, formatNumber } from "@openkaldera/app-sdk";
import { Badge, Card, CardHeader } from "@openkaldera/ui";
import type { ThermalState } from "./api";
import { partText } from "./words";
import { useTT } from "../shared/condition";

type Roi = ThermalState["cameras"][number]["rois"][number];

function readingAt(r: Roi, index: number, live: boolean): number | null {
  if (live && r.latest) return r.latest.value_c;
  for (let i = Math.min(index, r.peak_c.length - 1); i >= 0; i--) if (r.peak_c[i] !== null && r.peak_c[i] !== undefined) return r.peak_c[i]!;
  return null;
}

export function ThermalCard({ thermal, volcano, index, live }: { thermal: ThermalState; volcano: string; index: number; live: boolean }) {
  const t = useTT();
  const c = (v: number) => t("vC", { v: formatNumber(v, { maximumFractionDigits: 1 }) });
  const h = thermal.hotspots;
  const open = `/thermal?volcano=${encodeURIComponent(volcano)}`;
  return (
    <Card>
      <CardHeader
        title={t("vThermalTitle")}
        description={thermal.status === "ok" ? t("vThermalDescription", { cameras: thermal.cameras.length, km: formatNumber(h.radius_km ?? 0, { maximumFractionDigits: 0 }) }) : undefined}
        actions={thermal.status === "ok" ? <Link to={open} className="inline-flex items-center gap-1 text-sm text-link hover:underline">{t("vThermalOpen")}<ArrowUpRight aria-hidden className="size-3.5" /></Link> : undefined}
      />
      {thermal.status !== "ok" ? (
        <p className="px-4 pb-4 text-sm text-fg-muted">{partText(t, thermal.status)}</p>
      ) : (
        <div className="flex flex-col gap-3 px-4 pb-4">
          {thermal.cameras.length === 0 && <p className="text-sm text-fg-muted">{t("vThermalNoCameras")}</p>}
          {thermal.cameras.map((cam) => (
            <section key={cam.sid} aria-label={cam.label} className="min-w-0">
              <div className="flex items-center gap-2">
                <Link to={`/thermal/cameras/${encodeURIComponent(cam.sid)}`} aria-label={t("vThermalOpenCamera", { camera: cam.label })} className="min-w-0 truncate text-sm font-semibold text-fg hover:underline">
                  {cam.label}
                </Link>
                <span className="text-xs text-fg-muted">{cam.station}</span>
                {!cam.enabled && <Badge>{t("vThermalOff")}</Badge>}
              </div>
              <ul className="mt-1 flex flex-col gap-1.5">
                {cam.rois.map((r) => {
                  const v = readingAt(r, index, live);
                  const over = v !== null && r.threshold_c !== null && v >= r.threshold_c;
                  const anomalous = live ? !!r.latest?.anomalous : (r.anomalies[index] ?? 0) > 0;
                  const hi = Math.max(50, (r.threshold_c ?? 0) * 1.25, (v ?? 0) * 1.1);
                  const fill = over ? "var(--c-bad)" : anomalous ? "var(--c-warn)" : "var(--c-accent)";
                  const state = v === null ? t("vThermalNoReading") : over ? t("vThermalOver") : anomalous ? t("vThermalAnomalous") : t("vThermalNormal");
                  const name = r.label || (r.id === "frame" ? t("vThermalWholeFrame") : r.id);
                  return (
                    <li key={r.id} className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)_4.5rem] items-center gap-2 text-xs">
                      <span className="truncate text-fg-muted" title={name}>{name}</span>
                      <span className="relative h-3 rounded-sm bg-surface-2" role="img" aria-label={`${name}: ${v !== null ? c(v) : "—"}, ${state}${r.threshold_c !== null ? `, ${t("vThermalLimit", { v: formatNumber(r.threshold_c) })}` : ""}`}>
                        {v !== null && <span className="absolute inset-y-0 start-0 rounded-sm" style={{ width: `${Math.min(100, (Math.max(0, v) / hi) * 100)}%`, background: fill }} />}
                        {r.threshold_c !== null && <span aria-hidden className="absolute -inset-y-0.5 w-0.5 bg-fg" style={{ insetInlineStart: `${(r.threshold_c / hi) * 100}%` }} />}
                      </span>
                      <span className={over ? "text-end font-semibold tabular-nums text-bad" : "text-end tabular-nums text-fg"}>{v !== null ? c(v) : "—"}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          <div className="flex items-start gap-2 border-t border-line pt-3 text-xs">
            <Satellite aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-fg">{t("vThermalHotspots")}</div>
              {h.count_7d === 0 ? (
                <div className="text-fg-muted">{t("vThermalHotspotsNone")}</div>
              ) : (
                <div className="flex flex-wrap gap-x-3 text-fg-muted">
                  <span>{t("vThermalHotspots24h", { n: formatNumber(h.count_24h) })}</span>
                  <span>{t("vThermalHotspots7d", { n: formatNumber(h.count_7d) })}</span>
                  {h.peak_vrp_24h_mw !== null && <span>{t("vThermalPeakVrp", { v: formatNumber(h.peak_vrp_24h_mw, { maximumFractionDigits: 1 }) })}</span>}
                  {h.last_at && <span>{t("vThermalHotspotsLast", { at: formatDateTime(h.last_at, { dateStyle: "medium", timeStyle: "short" }) })}</span>}
                </div>
              )}
            </div>
          </div>
          {thermal.alarms.length > 0 && (
            <div className="border-t border-line pt-3">
              <div className="text-sm font-semibold text-fg">{t("vThermalAlarms")}</div>
              <ul className="mt-1 flex flex-col gap-1">
                {thermal.alarms.map((a) => (
                  <li key={a.id} className="flex items-start gap-2 text-xs">
                    <Flame aria-hidden className={a.level === "warning" ? "mt-0.5 size-3.5 shrink-0 text-bad" : "mt-0.5 size-3.5 shrink-0 text-warn"} />
                    <span className="min-w-0 flex-1 text-fg">{a.detail}</span>
                    <Badge tone={a.level === "warning" ? "bad" : "warn"}>{a.level === "warning" ? t("vThermalWarning") : t("vThermalWatch")}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
