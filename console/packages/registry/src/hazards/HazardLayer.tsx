import { useMemo } from "react";
import { Layers } from "lucide-react";
import { formatDateTime, useT } from "@openkaldera/i18n";
import { Button, type LonLat, type MapOverlay } from "@openkaldera/ui";
import { hazardMessages } from "./messages";
import type { HazardMap } from "./model";

type Project = (p: LonLat) => { x: number; y: number };

function Shapes({ maps, project, unit, outline }: { maps: HazardMap[]; project: Project; unit: number; outline: boolean }) {
  const shapes = useMemo(
    () =>
      maps.flatMap((m, i) =>
        m.zones
          .map((z, k) => ({
            key: `${i}-${k}`,
            zone: z,
            d: z.areas.flatMap((p) => p.map((r) => `M${r.map(([lon, lat]) => { const at = project({ lon, lat }); return `${at.x.toFixed(1)},${at.y.toFixed(1)}`; }).join("L")}Z`)).join(""),
          }))
          .reverse(),
      ),
    [maps, project],
  );
  return shapes.map(({ key, zone, d }) => (
    <path key={key} data-hazard-zone={zone.name} d={d} fill={outline ? "none" : zone.color} fillOpacity={0.22} fillRule="evenodd" stroke={zone.color} strokeWidth={(outline ? 2.5 : 1.5) * unit} strokeLinejoin="round">
      <title>{zone.name}</title>
    </path>
  ));
}

/** Draws hazard zones under a GeoMap's points, the most dangerous on top. `outline` leaves a map's own shading readable. */
export function hazardUnderlay(maps: HazardMap[], outline = false): MapOverlay | undefined {
  return maps.length ? ({ project, unit }) => <Shapes maps={maps} project={project} unit={unit} outline={outline} /> : undefined;
}

const issued = (m: HazardMap) => formatDateTime(`${m.issued}T00:00:00Z`, { dateStyle: "long", timeZone: "UTC" });

/** What the colours mean, who issued the map and when, and what it does not say. */
export function HazardLegend({ maps, compact = false }: { maps: HazardMap[]; compact?: boolean }) {
  const t = useT(hazardMessages);
  return maps.map((m) => (
    <div key={m.title} className="text-xs text-fg-muted">
      <ul aria-label={t("zones")} className="flex flex-wrap gap-x-4 gap-y-1">
        {m.zones.map((z) => (
          <li key={z.name} className="flex items-center gap-1.5" title={z.meaning || undefined}>
            <svg aria-hidden width="14" height="14" className="shrink-0"><rect x="1" y="1" width="12" height="12" rx="2" fill={z.color} fillOpacity={0.35} stroke={z.color} strokeWidth="1.5" /></svg>
            <span className="whitespace-nowrap text-fg">{z.name}</span>
            {!compact && z.meaning && <span>{z.meaning}</span>}
          </li>
        ))}
      </ul>
      {compact ? <p className="mt-1" title={`${m.title}. ${m.source}`}>{t("short", { date: issued(m) })}</p> : <p className="mt-1">{t("issuedBy", { title: m.title, source: m.source, date: issued(m) })} {t("planning")}</p>}
    </div>
  ));
}

export function HazardToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const t = useT(hazardMessages);
  return (
    <Button size="sm" variant={on ? "secondary" : "ghost"} aria-pressed={on} onClick={() => onChange(!on)}>
      <Layers aria-hidden className="size-4" />
      {t("zones")}
    </Button>
  );
}

export function HazardFailed() {
  const t = useT(hazardMessages);
  return <p role="status" className="text-xs text-warn">{t("failed")}</p>;
}
