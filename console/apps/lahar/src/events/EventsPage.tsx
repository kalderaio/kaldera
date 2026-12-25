import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Images, Pencil, Plus, Trash2 } from "lucide-react";
import { useNotify } from "@kalderaio/app-sdk";
import { formatDateTime } from "@kalderaio/app-sdk";
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, Field, IconButton, Loading, Select, StatTile } from "@kalderaio/ui";
import { useDeleteLahar, useLahars } from "../api/client";
import { IMPACT_SEVERITIES, type ImpactSeverity, type Lahar } from "../api/schemas";
import { galleryHref, nearestCamera, useCameras } from "../shared/cameras";
import { useWidth } from "../shared/charts";
import { LaharPage, useLaharPermissions, useLT, VolcanoPicker } from "../shared/frame";
import { km, mm, useMinutesText, volume } from "../shared/ui";
import { useLaharData, type LaharData } from "../shared/useLaharData";
import { LaharDialog, type LaharDraft } from "./LaharDialog";

const SEV_TONE = { none: "neutral", minor: "info", moderate: "warn", severe: "bad" } as const;
const SEV_FILL: Record<ImpactSeverity, string> = { none: "var(--c-fg-subtle)", minor: "var(--c-info)", moderate: "var(--c-warn)", severe: "var(--c-bad)" };

export function EventsPage() {
  const t = useLT();
  const q = useLaharData();
  const body = q.noVolcano ? (
    <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : q.error ? (
    <ErrorState error={q.error} onRetry={q.refetch} />
  ) : q.pending || !q.data ? (
    <Loading label={t("loading")} />
  ) : (
    <EventsBody d={q.data} />
  );
  return (
    <LaharPage title={t("eventsTitle")} description={t("eventsDescription")} actions={<VolcanoPicker />}>
      {body}
    </LaharPage>
  );
}

function EventsBody({ d }: { d: LaharData }) {
  const t = useLT();
  const perms = useLaharPermissions();
  const [params, setParams] = useSearchParams();
  const all = useLahars({});
  const seasons = all.data?.seasons ?? [];
  const season = params.get("season") ?? seasons[0] ?? "";
  const riverFilter = params.get("river") ?? "";
  const [dialog, setDialog] = useState<LaharDraft | null>(null);
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    p.delete("record");
    setParams(p, { replace: true });
  };
  const riverIds = new Set(d.rivers.map((r) => r.id));
  const list = (all.data?.lahars ?? []).filter((l) => riverIds.has(l.river_id) && (season === "all" || l.season === season) && (!riverFilter || l.river_id === riverFilter));

  // From a confirmed detection: the dialog opens prefilled with what the detection and the alarm know.
  const record = params.get("record");
  useEffect(() => {
    if (!record || !perms.can("lahar.lahars.update")) return;
    const e = d.events.find((x) => x.id === record);
    if (!e || e.lahar_id) return;
    const rain = d.overview.rivers.find((r) => r.river_id === e.river_id)?.rain;
    const alarm = d.overview.alarms.find((a) => a.river_id === e.river_id);
    const onset = [...e.stations].sort((a, b) => a.onset.localeCompare(b.onset))[0]?.onset ?? e.detected_at;
    const furthest = Math.max(...e.stations.map((s) => d.detectors.find((x) => x.id === s.detector_id)?.distance_km ?? 0));
    setDialog({
      river_id: e.river_id,
      flow_event_id: e.id,
      started_at: onset,
      detected_at: e.detected_at,
      furthest_km: furthest || null,
      rain: { event_mm: rain?.event_mm ?? null, peak_mm_h: null, antecedent_7d_mm: rain?.antecedent_7d ?? null },
      warnings: (alarm?.warnings ?? []).filter((w) => w.at >= onset).map((w) => ({ at: w.at, summary: w.title, broadcast_id: w.broadcast_id })),
      impact: { severity: "none", kinds: [], summary: "" },
    });
  }, [record, d, perms]); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = useMemo(() => {
    const c: Record<ImpactSeverity, number> = { none: 0, minor: 0, moderate: 0, severe: 0 };
    for (const l of list) c[l.impact.severity]++;
    return c;
  }, [list]);
  const warned = list.filter((l) => l.warnings.length > 0).length;
  const detected = list.filter((l) => l.detected_at).length;

  return (
    <div className="flex flex-col gap-6">
      <div role="group" aria-label={t("viewControls")} className="flex flex-wrap items-end gap-4 rounded-xl border border-line bg-surface px-4 py-3">
        <div className="w-44">
          <Field label={t("season")}>
            <Select value={season} onChange={(e) => set("season", e.target.value)} options={[...seasons.map((s) => ({ value: s, label: t("seasonLabel", { s }) })), { value: "all", label: t("allSeasons") }]} />
          </Field>
        </div>
        <div className="w-48">
          <Field label={t("river")}>
            <Select value={riverFilter} onChange={(e) => set("river", e.target.value)} options={[{ value: "", label: t("allRivers") }, ...d.rivers.map((r) => ({ value: r.id, label: r.display_name }))]} />
          </Field>
        </div>
        {perms.can("lahar.lahars.update") && d.rivers.length > 0 && (
          <Button variant="primary" className="ms-auto" onClick={() => setDialog({ river_id: riverFilter || d.rivers[0]!.id, started_at: new Date().toISOString(), impact: { severity: "none", kinds: [], summary: "" } })}>
            <Plus aria-hidden className="size-4" />
            {t("recordLahar")}
          </Button>
        )}
      </div>

      {all.error ? (
        <ErrorState error={all.error} onRetry={() => all.refetch()} />
      ) : !all.data ? (
        <Loading />
      ) : (
        <>
          <section aria-label={t("seasonSummary")} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label={t("tileLahars")} value={list.length} hint={season === "all" ? t("allSeasons") : t("seasonLabel", { s: season })} />
            <StatTile label={t("tileSevere")} value={counts.severe + counts.moderate} hint={t("tileSevereHint", { severe: counts.severe, moderate: counts.moderate })} tone={counts.severe ? "bad" : counts.moderate ? "warn" : "neutral"} />
            <StatTile label={t("tileDetected")} value={`${detected}/${list.length}`} hint={t("tileDetectedHint")} />
            <StatTile label={t("tileWarned")} value={`${warned}/${list.length}`} hint={t("tileWarnedHint")} tone={warned < list.length ? "warn" : "ok"} />
          </section>
          {list.length > 0 && season !== "all" && <SeasonStrip d={d} lahars={list} season={season} startMonth={all.data.season_start_month} />}
          {list.length === 0 ? (
            <EmptyState title={t("noLahars")} description={t("noLaharsBody")} headingLevel={2} />
          ) : (
            <>
              <h2 id="lh-list" className="sr-only">{t("tileLahars")}</h2>
              <ul className="flex flex-col gap-3" aria-labelledby="lh-list">
                {list.map((l) => <LaharCard key={l.id} d={d} l={l} focused={params.get("open") === l.id} onEdit={() => setDialog(l)} />)}
              </ul>
            </>
          )}
        </>
      )}
      <LaharDialog open={dialog !== null} initial={dialog} rivers={d.rivers} onClose={() => { setDialog(null); if (record) set("record", ""); }} />
    </div>
  );
}

/** The season month by month, one row per river, each lahar a dot by severity. */
function SeasonStrip({ d, lahars, season, startMonth }: { d: LaharData; lahars: Lahar[]; season: string; startMonth: number }) {
  const t = useLT();
  const [ref, w] = useWidth<HTMLDivElement>();
  const year = Number(season.slice(0, 4));
  const from = Date.UTC(year, startMonth <= 1 ? 0 : startMonth - 1, 1);
  const to = Date.UTC(year + 1, startMonth <= 1 ? 0 : startMonth - 1, 1);
  const rivers = d.rivers.filter((r) => lahars.some((l) => l.river_id === r.id));
  const labelW = Math.min(110, w * 0.25);
  const x = (ms: number) => labelW + ((ms - from) / (to - from)) * (w - labelW - 10);
  const rh = 28;
  const h = rivers.length * rh + 24;
  return (
    <section aria-labelledby="lh-strip" className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="lh-strip" className="type-heading text-fg">{t("stripTitle", { s: season })}</h2>
        <span className="flex flex-wrap gap-x-3 text-xs text-fg-muted">
          {IMPACT_SEVERITIES.map((s) => (
            <span key={s} className="inline-flex items-center gap-1"><span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: SEV_FILL[s] }} />{t(`severity_${s}`)}</span>
          ))}
        </span>
      </div>
      <div ref={ref}>
        {w > 0 && (
          <svg width={w} height={h} role="img" aria-label={t("stripLabel", { n: lahars.length, s: season })} className="block">
            {Array.from({ length: 12 }, (_, i) => Date.UTC(year, (startMonth <= 1 ? 0 : startMonth - 1) + i, 1)).map((m, i) => (
              <g key={m}>
                <line x1={x(m)} x2={x(m)} y1={0} y2={h - 18} stroke="var(--c-line)" />
                {(w > 560 || i % 2 === 0) && <text x={x(m) + 3} y={h - 4} fontSize={12} fill="var(--c-fg-muted)">{formatDateTime(m, { month: "short", timeZone: "UTC" })}</text>}
              </g>
            ))}
            {rivers.map((r, ri) => (
              <g key={r.id}>
                <text x={0} y={ri * rh + 18} fontSize={12} fill="var(--c-fg)">{r.display_name}</text>
                <line x1={labelW} x2={w - 10} y1={ri * rh + 14} y2={ri * rh + 14} stroke="var(--c-line)" strokeDasharray="2 3" />
                {lahars.filter((l) => l.river_id === r.id).map((l) => (
                  <circle key={l.id} cx={x(Date.parse(l.started_at))} cy={ri * rh + 14} r={7} fill={SEV_FILL[l.impact.severity]} stroke="var(--c-surface)" strokeWidth={2}>
                    <title>{`${r.display_name}, ${formatDateTime(l.started_at, { day: "numeric", month: "short" })}: ${t(`severity_${l.impact.severity}`)}`}</title>
                  </circle>
                ))}
              </g>
            ))}
          </svg>
        )}
      </div>
    </section>
  );
}

function LaharCard({ d, l, focused, onEdit }: { d: LaharData; l: Lahar; focused: boolean; onEdit: () => void }) {
  const t = useLT();
  const perms = useLaharPermissions();
  const notify = useNotify();
  const del = useDeleteLahar();
  const minutes = useMinutesText();
  const cams = useCameras();
  const [confirm, setConfirm] = useState(false);
  const river = d.rivers.find((r) => r.id === l.river_id);
  const lowest = d.detectors.filter((x) => x.river_id === l.river_id).sort((a, b) => b.distance_km - a.distance_km)[0];
  const cam = l.camera ? { key: l.camera } : lowest ? nearestCamera(cams, lowest) : null;
  const lead = l.detected_at && l.warnings[0] ? Date.parse(l.warnings[0].at) - Date.parse(l.detected_at) : null;
  return (
    <li id={`lahar-${l.id}`} className={clsx("rounded-xl border bg-surface p-4 shadow-card", focused ? "border-accent ring-2 ring-accent" : "border-line")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="type-subheading text-fg">{t("laharHeading", { river: river?.display_name ?? l.river_id, when: formatDateTime(l.started_at, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) })}</h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge tone={SEV_TONE[l.impact.severity]}>{t(`severity_${l.impact.severity}`)}</Badge>
            {l.impact.kinds.map((k) => <Badge key={k}>{t(`impact_${k}`)}</Badge>)}
            <span className="text-xs text-fg-muted">{t("seasonLabel", { s: l.season })}</span>
          </div>
        </div>
        {perms.can("lahar.lahars.update") && (
          <div className="flex gap-1">
            <IconButton label={t("editLahar")} icon={Pencil} onClick={onEdit} />
            <IconButton label={t("deleteLahar")} icon={Trash2} onClick={() => setConfirm(true)} />
          </div>
        )}
      </div>
      {l.impact.summary && <p className="mt-2 text-sm text-fg">{l.impact.summary}</p>}
      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-fg-muted">{t("rainBefore")}</dt><dd className="tabular-nums text-fg">{t("rainBeforeValue", { mm: mm(l.rain.event_mm), peak: mm(l.rain.peak_mm_h), ante: mm(l.rain.antecedent_7d_mm) })}</dd></div>
        <div><dt className="text-xs text-fg-muted">{t("detection")}</dt><dd className="text-fg">{l.detected_at ? (l.flow_event_id ? <Link to={`/lahar/flow/events/${l.flow_event_id}`} className="text-link hover:underline">{formatDateTime(l.detected_at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</Link> : formatDateTime(l.detected_at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })) : t("notDetected")}</dd></div>
        <div><dt className="text-xs text-fg-muted">{t("reach")}</dt><dd className="tabular-nums text-fg">{t("reachValue", { km: km(l.furthest_km), v: volume(l.volume_m3) })}</dd></div>
        <div><dt className="text-xs text-fg-muted">{t("warningsSent")}</dt><dd className="text-fg">{l.warnings.length === 0 ? t("noWarnings") : lead !== null ? t("warningsLead", { n: l.warnings.length, lead: minutes(lead) }) : t("warningsCount", { n: l.warnings.length })}</dd></div>
      </dl>
      {l.warnings.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 text-xs text-fg-muted">
          {l.warnings.map((w) => (
            <li key={w.at}>
              {formatDateTime(w.at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} · {w.broadcast_id && perms.can("broadcast.messages.list") ? <Link to={`/broadcast/broadcasts/${encodeURIComponent(w.broadcast_id)}`} className="text-link hover:underline">{w.summary}</Link> : w.summary}
            </li>
          ))}
        </ul>
      )}
      {l.notes && <p className="mt-2 text-xs text-fg-muted">{l.notes}</p>}
      <div className="mt-3">
        <Link to={galleryHref(l.started_at, cam?.key)} className="inline-flex items-center gap-1 text-sm text-link hover:underline">
          <Images aria-hidden className="size-4" />
          {t("photosAround")}
        </Link>
      </div>
      <ConfirmDialog
        open={confirm}
        title={t("deleteLaharTitle")}
        description={t("deleteLaharBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setConfirm(false)}
        onConfirm={() => del.mutate(l.id, { onSuccess: () => { setConfirm(false); notify({ type: "success", header: t("laharDeleted") }); } })}
      />
    </li>
  );
}
