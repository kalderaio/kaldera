import { useMemo, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { clsx } from "clsx";
import { apiFetch } from "@openkaldera/sdk";
import { hasGeo, useNetwork, type NetworkDocument } from "@openkaldera/registry";
import { GeoMap, type Freshness, type MapKind, type MapOverlay, type MapPoint } from "@openkaldera/ui";
import type { Alarm, Severity } from "../api/schemas";
import { useAlarmPermissions, useAT, type AT } from "../shared/frame";
import { kindLabel, SEV, SeverityBadge, sevRank } from "../shared/ui";

const riverSchema = z.object({ id: z.string(), display_name: z.string(), volcano_id: z.string(), channel: z.array(z.tuple([z.number(), z.number()])) });
type River = z.infer<typeof riverSchema>;

/** Channels come from the lahar service, for people who may read it. */
function useRivers(enabled: boolean) {
  return useQuery({
    queryKey: ["alarms", "rivers"],
    queryFn: () => apiFetch("/api/lahar/v1/rivers", z.object({ rivers: z.array(riverSchema) })).then((r) => r.rivers),
    enabled,
    staleTime: 5 * 60_000,
  });
}

const MAP_KIND: Partial<Record<string, MapKind>> = { station: "station", post: "post", office: "office", repeater: "post" };
const FRESH: Record<Severity, Freshness> = { critical: "stopped", high: "stopped", medium: "late", low: "unknown" };
const PLACED = new Set(["station", "post", "gateway", "acquisition-server", "volcano", "river"]);

/** The point on the map an alarm's subject is: a station by its network code or site id, a place by site id, a volcano by id. */
function pointFor(doc: NetworkDocument, a: Alarm): string | null {
  const { kind, id } = a.subject;
  if (kind === "volcano") return doc.volcanoes.some((v) => v.id === id) ? `volcano:${id}` : null;
  const site = doc.sites.find((s) => s.id === id || (kind === "station" && (s.code === id || `${s.network_code}.${s.code}` === id)));
  return site ? site.id : null;
}

const worst = (list: Alarm[]) => list.reduce<Alarm | null>((w, a) => (!w || sevRank(a.severity) > sevRank(w.severity) ? a : w), null);

/** Platform layers in the order data flows through them; each alarm subject that is part of the platform sits in one. */
const LAYERS: { key: "layerIntake" | "layerData" | "layerServices" | "layerApps"; kinds: string[] }[] = [
  { key: "layerIntake", kinds: ["gateway", "acquisition-server", "stream"] },
  { key: "layerData", kinds: ["consumer-group", "catalogue"] },
  { key: "layerServices", kinds: ["service"] },
  { key: "layerApps", kinds: ["application"] },
];

/**
 * Where the alarms are: stations, posts and volcanoes on the network map with river channels drawn under them, the
 * platform as a chain of layers, and rivers in a column. Every placed alarm keeps its name and priority in text.
 */
export function StatusPicture({ alarms, aside }: { alarms: Alarm[]; aside?: ReactNode }) {
  const t = useAT();
  const perms = useAlarmPermissions();
  const net = useNetwork();
  const rivers = useRivers(perms.can("lahar.status.read"));
  const navigate = useNavigate();
  const doc = net.data;
  const active = alarms.filter((a) => a.active && (a.state === "raised" || a.state === "acknowledged"));

  const byPoint = useMemo(() => {
    const m = new Map<string, Alarm[]>();
    if (!doc) return m;
    for (const a of active) {
      const p = pointFor(doc, a);
      if (p) m.set(p, [...(m.get(p) ?? []), a]);
    }
    return m;
  }, [doc, active]);

  const points = useMemo<MapPoint[]>(() => {
    if (!doc) return [];
    const out: MapPoint[] = [];
    for (const v of doc.volcanoes) {
      if (!hasGeo(v.placement)) continue;
      const w = worst(byPoint.get(`volcano:${v.id}`) ?? []);
      out.push({ id: `volcano:${v.id}`, name: v.display_name, kind: "volcano", status: "facility", lon: v.placement.lon, lat: v.placement.lat, detail: w ? `${t(SEV[w.severity].key)} · ${w.title}` : undefined });
    }
    for (const s of doc.sites) {
      const kind = MAP_KIND[s.kind];
      if (!kind || !hasGeo(s.placement) || s.retired_at) continue;
      const list = byPoint.get(s.id) ?? [];
      const w = worst(list);
      out.push({
        id: s.id,
        name: s.kind === "station" && s.code ? `${s.display_name} · ${s.code}` : s.display_name,
        kind,
        status: "facility",
        freshness: w ? FRESH[w.severity] : undefined,
        faint: !w,
        detail: w ? [`${t(SEV[w.severity].key)} · ${w.title}`, list.length > 1 ? t("moreAlarms", { n: list.length - 1 }) : ""].filter(Boolean).join(" · ") : undefined,
        lon: s.placement.lon,
        lat: s.placement.lat,
      });
    }
    return out;
  }, [doc, byPoint, t]);

  const riverAlarm = (r: River) => worst(active.filter((a) => a.subject.kind === "river" && a.subject.id === r.id));
  const channels: MapOverlay = ({ project, unit }) => (
    <g aria-hidden>
      {(rivers.data ?? []).map((r) => {
        if (r.channel.length < 2) return null;
        const w = riverAlarm(r);
        const d = r.channel.map(([lon, lat], i) => {
          const p = project({ lon, lat });
          return `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        }).join("");
        return (
          <g key={r.id}>
            <path d={d} fill="none" stroke="var(--c-info)" strokeOpacity={0.35} strokeWidth={3 * unit} strokeLinecap="round" />
            {w && <path d={d} fill="none" stroke={SEV[w.severity].stroke} strokeWidth={5 * unit} strokeLinecap="round" strokeDasharray={w.severity === "critical" ? undefined : `${8 * unit} ${5 * unit}`} />}
          </g>
        );
      })}
    </g>
  );
  const halos: MapOverlay = ({ project, unit }) => (
    <g aria-hidden>
      {points.map((p) => {
        const w = worst(byPoint.get(p.id) ?? []);
        if (!w) return null;
        const xy = project(p);
        const n = byPoint.get(p.id)!.length;
        return (
          <g key={p.id} transform={`translate(${xy.x},${xy.y})`}>
            <circle r={13 * unit} fill="none" stroke={SEV[w.severity].stroke} strokeWidth={2.5 * unit} className={w.state === "raised" ? "motion-safe:animate-pulse" : undefined} />
            {n > 1 && (
              <g transform={`translate(${11 * unit},${-11 * unit})`}>
                <circle r={8 * unit} fill={SEV[w.severity].stroke} />
                <text textAnchor="middle" dy="0.35em" fontSize={12 * unit} fontWeight={700} fill="var(--c-surface)">{n}</text>
              </g>
            )}
          </g>
        );
      })}
    </g>
  );

  const unplaced = active.filter((a) => (PLACED.has(a.subject.kind) && a.subject.kind !== "river" ? !doc || !pointFor(doc, a) : false));
  const riverAlarms = active.filter((a) => a.subject.kind === "river");

  return (
    <section aria-labelledby="al-picture" className="grid min-w-0 items-start gap-[var(--d-gap)] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex min-w-0 flex-col gap-[var(--d-gap)]">
        <div className="min-w-0 rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] shadow-card">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="al-picture" className="type-heading text-fg">{t("pictureTitle")}</h2>
            <MapKey />
          </div>
          {points.length > 0 ? (
            <GeoMap
              label={t("mapLabel", { n: [...byPoint.values()].reduce((s, l) => s + l.length, 0) })}
              points={points}
              links={[]}
              hiddenCount={0}
              underlay={channels}
              overlay={halos}
              onSelect={(id) => {
                const w = worst(byPoint.get(id) ?? []);
                if (w) navigate(`/alarms/a/${encodeURIComponent(w.id)}`);
              }}
            />
          ) : (
            <p className="py-8 text-center text-sm text-fg-muted">{net.isPending ? t("loading") : t("mapEmpty")}</p>
          )}
          {unplaced.length > 0 && <p className="mt-2 text-xs text-fg-muted">{t("unplaced", { n: unplaced.length })}</p>}
        </div>
        <RiverColumn rivers={rivers.data ?? []} alarms={riverAlarms} />
      </div>
      <div className="flex min-w-0 flex-col gap-[var(--d-gap)]">
        <PlatformChain alarms={active} />
        {aside}
      </div>
    </section>
  );
}

function MapKey() {
  const t = useAT();
  return (
    <ul aria-label={t("mapKey")} className="flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-1 text-xs text-fg-muted">
      {(["critical", "high", "medium", "low"] as const).map((s) => (
        <li key={s} className="inline-flex items-center gap-1">
          <svg aria-hidden viewBox="0 0 16 16" className="size-4">
            <circle cx="8" cy="8" r="6" fill="none" stroke={SEV[s].stroke} strokeWidth="2.5" />
          </svg>
          {SEV[s].short} {t(SEV[s].key)}
        </li>
      ))}
    </ul>
  );
}

function chipFor(t: AT, a: Alarm) {
  return (
    <li key={a.id}>
      <Link
        to={`/alarms/a/${encodeURIComponent(a.id)}`}
        className={clsx("flex min-w-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs hover:bg-surface-2", SEV[a.severity].soft)}
        style={{ borderColor: SEV[a.severity].stroke }}
      >
        <span className={clsx("font-semibold", SEV[a.severity].text)}>{SEV[a.severity].short}</span>
        <span className="min-w-0 truncate text-fg">{a.subject.label || a.subject.id || a.title}</span>
        <span className="sr-only">{`${t(SEV[a.severity].key)}: ${a.title}`}</span>
      </Link>
    </li>
  );
}

/** The platform as stages from intake to the apps, each with the alarms on its parts; a stage with none shows a tick. */
function PlatformChain({ alarms }: { alarms: Alarm[] }) {
  const t = useAT();
  return (
    <div className="rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] shadow-card">
      <h2 className="type-heading mb-[var(--d-gap-s)] text-fg">{t("platformTitle")}</h2>
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {LAYERS.map((l, i) => {
          const here = alarms.filter((a) => l.kinds.includes(a.subject.kind)).sort((a, b) => sevRank(b.severity) - sevRank(a.severity));
          const w = worst(here);
          return (
            <li key={l.key} className="relative flex min-w-0 flex-col gap-2 rounded-lg border-2 p-2" style={{ borderColor: w ? SEV[w.severity].stroke : "var(--c-line)" }}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-semibold text-fg">{t(l.key)}</span>
                {i < LAYERS.length - 1 && <span aria-hidden className="absolute -right-2 top-3 z-10 hidden text-fg-subtle sm:block">›</span>}
              </div>
              {here.length === 0 ? (
                <span className="text-xs text-ok">{t("layerClear")}</span>
              ) : (
                <ul className="flex flex-col gap-1" aria-label={t(l.key)}>
                  {here.slice(0, 4).map((a) => chipFor(t, a))}
                  {here.length > 4 && <li className="text-xs text-fg-muted">{t("moreAlarms", { n: here.length - 4 })}</li>}
                </ul>
              )}
              <span className="text-xs text-fg-muted">{l.kinds.map((k) => kindLabel(t, k)).join(", ")}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Rivers as little channels, coloured by the lahar alarm on them; rivers without an alarm are listed calm. */
function RiverColumn({ rivers, alarms }: { rivers: River[]; alarms: Alarm[] }) {
  const t = useAT();
  const ids = new Set([...rivers.map((r) => r.id), ...alarms.map((a) => a.subject.id)]);
  if (ids.size === 0) return null;
  const rows = [...ids]
    .map((id) => ({ id, name: rivers.find((r) => r.id === id)?.display_name ?? id, alarm: worst(alarms.filter((a) => a.subject.id === id)) }))
    .sort((a, b) => (b.alarm ? sevRank(b.alarm.severity) : 0) - (a.alarm ? sevRank(a.alarm.severity) : 0) || a.name.localeCompare(b.name));
  return (
    <div className="rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] shadow-card">
      <h2 className="type-heading mb-[var(--d-gap-s)] text-fg">{t("riversTitle")}</h2>
      <ul className="grid gap-2 sm:grid-cols-2">
        {rows.map((r) => {
          const stroke = r.alarm ? SEV[r.alarm.severity].stroke : "var(--c-info)";
          const body = (
            <>
              <svg aria-hidden viewBox="0 0 60 16" className="h-4 w-12 shrink-0">
                <path d="M1 8 C 10 1, 20 15, 30 8 S 50 1, 59 8" fill="none" stroke={stroke} strokeWidth={r.alarm ? 3 : 2} strokeOpacity={r.alarm ? 1 : 0.4} strokeLinecap="round" />
              </svg>
              <span className="min-w-0 flex-1 truncate text-sm text-fg">{r.name}</span>
              {r.alarm ? <SeverityBadge severity={r.alarm.severity} compact /> : <span className="text-xs text-fg-muted">{t("calm")}</span>}
            </>
          );
          return (
            <li key={r.id}>
              {r.alarm ? (
                <Link to={`/alarms/a/${encodeURIComponent(r.alarm.id)}`} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-surface-2">{body}</Link>
              ) : (
                <div className="flex items-center gap-2 px-1 py-1">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
