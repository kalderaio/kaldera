/** What the report quotes from each service, drawn: observations, the alert level, earthquakes, deformation, rain and lahars, aviation. */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { LEVEL_META } from "@openkaldera/app-assessment/levels";
import { BarList, Card, CardHeader, Sparkline } from "@openkaldera/ui";
import type { Post, Snapshot } from "../api/schemas";
import { Thumb } from "../shared/Frames";
import { fmt, useOT } from "../text";
import { CompassRose } from "../visual/CompassRose";
import { VolcanoView } from "../visual/VolcanoView";

type Section = { status: string; error: string };

function Body({ s, children }: { s: Section; children: ReactNode }) {
  const t = useOT();
  if (s.status === "ok") return <div className="p-4">{children}</div>;
  return (
    <div className="p-4">
      <p className="rounded border border-dashed border-line px-3 py-2 text-sm text-fg-muted">{t(`status_${s.status}` as "status_unavailable")}</p>
    </div>
  );
}

function LevelChip({ level }: { level: string | null }) {
  const t = useOT();
  const m = level && level in LEVEL_META ? LEVEL_META[level as keyof typeof LEVEL_META] : null;
  if (!m) return <span className="text-sm text-fg-muted">{t("levelNone")}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-fg">
      <span aria-hidden className="inline-block size-3 rounded-sm" style={{ background: m.color }} />
      {m.numeral} {m.name}
    </span>
  );
}

export function ObservationsSection({ s, posts, tz }: { s: Snapshot; posts: Post[]; tz: string }) {
  const t = useOT();
  const o = s.observations;
  const byPost = new Map(posts.map((p) => [p.id, p]));
  const weight = (i: (typeof o.items)[number]) => (i.plume.height_m ?? 0) + i.activity.reduce((n, a) => n + a.count, 0) * 300 + (i.summit === "covered" ? -5000 : 0);
  const strongest = [...o.items].sort((a, b) => weight(b) - weight(a))[0];
  const post = strongest ? byPost.get(strongest.post_id) : undefined;
  const photos = o.items.flatMap((i) => i.frames).slice(0, 6);
  return (
    <Card>
      <CardHeader title={t("obsTitle")} description={o.status === "ok" ? t("obsSummary", { entries: o.entries, posts: o.posts.length, signed: o.shifts_signed, shifts: o.shifts }) : undefined} />
      <Body s={o}>
        {o.entries === 0 ? (
          <p className="text-sm text-fg-muted">{t("obsNone")}</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-[auto_minmax(0,1fr)]">
            <figure className="flex flex-col items-center">
              <CompassRose totals={o.by_direction} size={200} />
              <figcaption className="mt-1 text-center text-xs text-fg-muted">{t("roseCaption")}</figcaption>
            </figure>
            <div className="flex min-w-0 flex-col gap-3">
              {strongest && post && (
                <figure>
                  <VolcanoView postName={post.display_name} azimuth={post.view_azimuth_deg} view={strongest} height={200} />
                  <figcaption className="text-xs text-fg-muted">{t("strongestCaption", { post: post.display_name, time: fmt.dateTime(strongest.observed_at, tz) })}</figcaption>
                </figure>
              )}
              <dl className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                <dt className="text-fg-muted">{t("statSummitSeen")}</dt>
                <dd className="font-medium tabular-nums">{t("ofEntries", { n: o.summit_seen, total: o.entries })}</dd>
                <dt className="text-fg-muted">{t("statLongest")}</dt>
                <dd className="font-medium tabular-nums">{o.max_runout_m !== null ? t("km", { km: fmt.num(o.max_runout_m / 1000, 1) }) : "–"}</dd>
              </dl>
              {photos.length > 0 && (
                <ul className="flex flex-wrap gap-2" aria-label={t("photosLabel")}>
                  {photos.map((f) => (
                    <li key={`${f.sid}-${f.sha256}`}>
                      <Thumb frame={f} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Body>
    </Card>
  );
}

export function LevelSection({ s, tz }: { s: Snapshot; tz: string }) {
  const t = useOT();
  const l = s.level;
  return (
    <Card>
      <CardHeader title={t("levelTitle")} description={t("levelOwned")} />
      <Body s={l}>
        <div className="flex flex-wrap items-center gap-3">
          <LevelChip level={l.at_start} />
          <span aria-hidden className="text-fg-muted">→</span>
          <LevelChip level={l.at_end} />
          <span className="text-sm text-fg-muted">{l.changes.length === 0 ? t("levelUnchanged") : t("levelChanges", { count: l.changes.length })}</span>
        </div>
        {l.changes.length > 0 && (
          <ul className="mt-2 text-sm">
            {l.changes.map((c) => (
              <li key={c.at}>
                {fmt.dateTime(c.at, tz)}: <LevelChip level={c.level} />
              </li>
            ))}
          </ul>
        )}
        {l.assessments.length > 0 && (
          <div className="mt-3">
            <h3 className="mb-1 text-sm font-semibold text-fg">{t("assessmentsTitle")}</h3>
            <ul className="flex flex-col gap-2">
              {l.assessments.map((a) => (
                <li key={a.id} className="text-sm">
                  <Link to={`/assessment/reports/${encodeURIComponent(a.id)}`} className="font-medium text-link hover:underline">
                    {t("assessmentLink", { date: fmt.date(a.period_start, tz) })}
                  </Link>{" "}
                  <LevelChip level={a.level} />
                  {(a.summary_en || a.summary_id) && <p className="line-clamp-2 text-fg-muted">{a.summary_en || a.summary_id}</p>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Body>
    </Card>
  );
}

export function SeismicSection({ s }: { s: Snapshot }) {
  const t = useOT();
  const q = s.seismicity;
  const items = Object.entries(q.totals)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => ({ key: k, label: k, count: n }));
  return (
    <Card>
      <CardHeader title={t("seisTitle")} description={q.status === "ok" ? t("sumQuakes", { count: q.events }) : undefined} />
      <Body s={q}>
        {items.length === 0 ? <p className="text-sm text-fg-muted">{t("noQuakes")}</p> : <BarList label={t("seisTypes")} items={items} />}
        {s.rsam.status === "ok" && s.rsam.stations.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-1 text-sm font-semibold text-fg">{t("rsamTitle")}</h3>
            <ul tabIndex={0} aria-label={t("rsamTitle")} className="flex max-h-80 flex-col gap-1 overflow-y-auto print:max-h-none print:overflow-visible">
              {s.rsam.stations.map((st) => (
                <li key={st.station} className="flex items-center gap-3 text-sm">
                  <span className="w-20 shrink-0 font-medium">{st.station}</span>
                  <Sparkline values={st.level} label={t("rsamSpark", { station: st.station })} width={180} height={28} tone="muted" />
                </li>
              ))}
            </ul>
          </div>
        )}
      </Body>
    </Card>
  );
}

export function DeformationSection({ s, tz }: { s: Snapshot; tz: string }) {
  const t = useOT();
  const d = s.deformation;
  const base = d.baselines.slice(0, 6);
  const most = Math.max(1, ...base.map((b) => Math.abs(b.change_mm)));
  return (
    <Card>
      <CardHeader title={t("defTitle")} description={d.window_from ? t("defWindow", { from: fmt.date(d.window_from, tz), to: fmt.date(d.window_to, tz) }) : undefined} />
      <Body s={d}>
        {base.length === 0 && d.tilt.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("noData")}</p>
        ) : (
          <>
            {base.length > 0 && (
              <ul className="flex flex-col gap-1.5" aria-label={t("baselinesLabel")}>
                {base.map((b) => {
                  const w = (Math.abs(b.change_mm) / most) * 50;
                  return (
                    <li key={b.id} className="grid grid-cols-[minmax(0,8rem)_1fr_4.5rem] items-center gap-2 text-sm">
                      <span className="truncate">{b.a && b.b ? `${b.a}–${b.b}` : b.id}</span>
                      <span aria-hidden className="relative h-3 rounded-sm bg-surface-2">
                        <span className="absolute inset-y-0 left-1/2 w-px bg-fg-muted" />
                        <span className="absolute inset-y-0 rounded-sm" style={{ background: b.change_mm >= 0 ? "var(--c-warn)" : "var(--c-info)", left: b.change_mm >= 0 ? "50%" : `${50 - w}%`, width: `${w}%` }} />
                      </span>
                      <span className="text-end tabular-nums">{t("mm", { mm: `${b.change_mm > 0 ? "+" : ""}${fmt.num(b.change_mm, 1)}` })}</span>
                    </li>
                  );
                })}
              </ul>
            )}
            {d.tilt.length > 0 && (
              <ul tabIndex={0} aria-label={t("tiltLabel")} className="mt-3 flex max-h-80 flex-col gap-1 overflow-y-auto print:max-h-none print:overflow-visible">
                {d.tilt.map((x) => (
                  <li key={x.station} className="flex items-center gap-3 text-sm">
                    <span className="w-20 shrink-0 font-medium">{x.station}</span>
                    <Sparkline values={x.radial} label={t("tiltSpark", { station: x.station })} width={180} height={28} />
                    {x.change_urad !== null && <span className="tabular-nums text-fg-muted">{t("urad", { v: fmt.num(x.change_urad, 1) })}</span>}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Body>
    </Card>
  );
}

export function LaharSection({ s, tz }: { s: Snapshot; tz: string }) {
  const t = useOT();
  const l = s.lahar;
  return (
    <Card>
      <CardHeader title={t("laharTitle")} />
      <Body s={l}>
        {l.rain.length > 0 && <BarList label={t("rainLabel")} items={l.rain.map((r) => ({ key: r.river, label: t("rainItem", { river: r.display_name || r.river, mm: fmt.num(r.total_mm, 1) }), count: Math.round(r.total_mm) }))} />}
        <p className="mt-3 text-sm">{t("flowLine", { flows: l.flow_events.length, lahars: l.lahars.length })}</p>
        {l.lahars.length > 0 && (
          <ul className="mt-1 text-sm text-fg-muted">
            {l.lahars.map((x) => (
              <li key={x.id}>{t("laharItem", { river: x.river_id, time: fmt.dateTime(x.started_at, tz), km: x.furthest_km !== null ? fmt.num(x.furthest_km, 1) : "?" })}</li>
            ))}
          </ul>
        )}
      </Body>
    </Card>
  );
}

export function AviationSection({ s, tz }: { s: Snapshot; tz: string }) {
  const t = useOT();
  const a = s.aviation;
  return (
    <Card>
      <CardHeader title={t("aviationTitle")} />
      <Body s={a}>
        {a.notices.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("noNotices")}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {a.notices.map((n) => (
              <li key={n.id}>
                <Link to={`/aviation/notices/${encodeURIComponent(n.id)}`} className="font-medium text-link hover:underline">
                  {n.number ?? n.id}
                </Link>{" "}
                <span className="text-fg-muted">
                  {n.sent_at ? fmt.dateTime(n.sent_at, tz) : ""} · {n.previous_code ? `${n.previous_code} → ` : ""}
                  {n.current_code}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Body>
    </Card>
  );
}
