/**
 * The report as sent out: one A4 document in both languages, from the frozen evidence, with the
 * observatory's name from the platform settings. Printing hides the console around it. A report that is not
 * published says so across the page; a withdrawn one is marked as such.
 */
import { Link, useParams } from "react-router";
import { ArrowLeft, Printer } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { usePlatformSettings } from "@openkaldera/sdk";
import { Button, buttonClass, ErrorState, Loading } from "@openkaldera/ui";
import { formatInstant, zoneLabel } from "@openkaldera/wavecharts";
import { useAssessment, useEventTypes, useVolcanoes } from "../api/assessments";
import { LEVEL_META, onLevel } from "../levels/levels";
import { assessmentMessages } from "../messages";
import { useAppPath } from "../shared/context";
import { formatEnergy, formatKm, formatMagnitude, periodText } from "../shared/format";
import { CountsChart } from "../editor/evidence/CountsChart";
import { both, PRINT } from "./labels";
import "./print.css";

export function PrintPage() {
  const t = useT(assessmentMessages);
  const locale = useLocale();
  const path = useAppPath();
  const { id = "" } = useParams();
  const q = useAssessment(id);
  const volcanoes = useVolcanoes();
  const types = useEventTypes();
  const settings = usePlatformSettings();
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const a = q.data;
  const s = a.snapshot;
  const tz = a.timezone;
  const volcano = volcanoes.data?.find((v) => v.id === a.volcano)?.display_name ?? a.volcano;
  const obs = settings.data?.settings.observatory;
  const info = (code: string) => types.data?.find((x) => x.code === code);
  const kind = a.kind === "daily" ? "kindDaily" : a.kind === "weekly" ? "kindWeekly" : "kindSpecial";
  const stamp = a.status === "withdrawn" ? both("withdrawn") : a.status === "draft" ? both("draft") : a.status === "in_review" ? both("inReview") : null;
  const level = a.level ?? a.level_before;
  const changed = !!a.level && a.level !== a.level_before;
  const rows = s ? [...new Set([...Object.keys(s.totals.by_type), ...Object.keys(s.previous.by_type)])].sort((x, y) => (s.totals.by_type[y] ?? 0) - (s.totals.by_type[x] ?? 0)) : [];
  const text = (k: "summary" | "interpretation" | "recommendations") => [a[`${k}_id`], a[`${k}_en`]] as const;
  const when = (iso: string | null) => (iso ? `${formatInstant(Date.parse(iso), tz, false).slice(0, 16)} ${zoneLabel(tz)}` : "–");

  return (
    <>
      <div className="no-print mb-4 flex flex-wrap items-center gap-2">
        <Link to={path(`reports/${a.id}`)} className={buttonClass("ghost", "sm")}>
          <ArrowLeft aria-hidden className="size-4" />
          {t("backToReport")}
        </Link>
        <Button size="sm" variant="primary" onClick={() => window.print()}>
          <Printer aria-hidden className="size-4" />
          {t("actPrint")}
        </Button>
        <span className="text-xs text-fg-muted">{t("printHint")}</span>
      </div>

      <article id="assessment-report" className="report relative mx-auto max-w-[210mm] bg-white p-[14mm] text-[#111] shadow-card print:shadow-none" lang="id">
        {stamp && (
          <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
            <span className="-rotate-[30deg] whitespace-nowrap text-5xl font-black tracking-widest text-[#e03131]/20">{stamp}</span>
          </div>
        )}
        <header className="mb-5 flex items-start justify-between gap-6 border-b-2 border-[#111] pb-3">
          <div>
            <p className="text-sm font-semibold text-[#444]">{obs?.name || "kaldera"}</p>
            <h1 className="mt-1 text-2xl font-bold leading-tight">
              {PRINT.title[0]} {volcano}
              <span className="block text-base font-semibold text-[#444]" lang="en">{PRINT.title[1]}: {volcano}</span>
            </h1>
          </div>
          <div className="text-end text-sm">
            <p className="font-semibold">{both(kind)}</p>
            <p>{periodText(a, "id")}</p>
            {periodText(a, "en") !== periodText(a, "id") && <p className="text-[#555]" lang="en">{periodText(a, "en")}</p>}
            <p className="mt-1 text-xs text-[#555]">{PRINT.times[0]} {zoneLabel(tz)} / {PRINT.times[1]} {zoneLabel(tz)}</p>
          </div>
        </header>

        {stamp && <p role="status" className="mb-4 rounded border border-[#e03131] px-3 py-1.5 text-sm font-semibold text-[#c92a2a]">{stamp}{a.status === "withdrawn" && a.withdraw_reason ? ` — ${a.withdraw_reason}` : ""}</p>}

        <section className="mb-5 flex items-center gap-4">
          <h2 className="w-40 shrink-0 text-sm font-semibold">{both("level")}</h2>
          {level ? (
            <span className="inline-flex items-center gap-3 rounded-lg px-4 py-2" style={{ backgroundColor: LEVEL_META[level].color, color: onLevel(level) }}>
              <span className="text-3xl font-black leading-none">{LEVEL_META[level].numeral}</span>
              <span className="text-xl font-bold">{LEVEL_META[level].name}</span>
            </span>
          ) : (
            <span className="text-sm">{both("levelNone")}</span>
          )}
          <span className="text-sm text-[#444]">
            {changed && a.level_before ? `${both("levelChanged")} ${LEVEL_META[a.level_before].numeral} ${LEVEL_META[a.level_before].name}` : !changed && level ? both("levelKept") : ""}
          </span>
        </section>

        {(["summary", "interpretation", "recommendations"] as const).map((k) => {
          const [id, en] = text(k);
          if (!id.trim() && !en.trim()) return null;
          return (
            <section key={k} className="report-block mb-4">
              <h2 className="mb-1 border-b border-[#ccc] text-sm font-bold uppercase tracking-wide">{both(k)}</h2>
              <div className="grid grid-cols-2 gap-5 text-sm leading-relaxed">
                <p className="whitespace-pre-line">{id || "–"}</p>
                <p className="whitespace-pre-line text-[#333]" lang="en">{en || "–"}</p>
              </div>
            </section>
          );
        })}

        {s && (
          <section className="report-block mb-4">
            <h2 className="mb-2 border-b border-[#ccc] text-sm font-bold uppercase tracking-wide">{both("seismicity")}</h2>
            <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-5">
              <div className="print-chart">
                <CountsChart
                  label={t("countsChartLabel", { count: s.totals.events })}
                  bins={s.seismicity.bins.map((b) => Date.parse(b))}
                  series={s.seismicity.types.map((code) => ({ key: code, label: code, color: info(code)?.color ?? "#868e96", values: s.seismicity.counts[code] ?? [] }))}
                  bin={s.bin}
                  tz={tz}
                  height={150}
                />
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[#999] text-xs">
                    <th scope="col" className="py-1 text-start">{both("type")}</th>
                    <th scope="col" className="py-1 text-end">{both("count")}</th>
                    <th scope="col" className="py-1 text-end">{both("previous")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((code) => (
                    <tr key={code} className="border-b border-[#e5e5e5]">
                      <th scope="row" className="py-1 text-start font-normal">
                        <span className="me-1.5 inline-block size-2.5 rounded-sm align-middle" style={{ backgroundColor: info(code)?.color ?? "#868e96" }} />
                        <strong>{code}</strong> <span className="text-xs text-[#555]">{info(code)?.name_id || info(code)?.name_en}</span>
                      </th>
                      <td className="py-1 text-end tabular-nums">{s.totals.by_type[code] ?? 0}</td>
                      <td className="py-1 text-end tabular-nums text-[#555]">{s.previous.by_type[code] ?? 0}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <th scope="row" className="py-1 text-start">{both("total")}</th>
                    <td className="py-1 text-end tabular-nums">{s.totals.events}</td>
                    <td className="py-1 text-end tabular-nums text-[#555]">{s.previous.events}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
              <div><dt className="text-xs text-[#555]">{both("energy")}</dt><dd className="font-semibold">{formatEnergy(s.totals.energy_j)}</dd></div>
              <div>
                <dt className="text-xs text-[#555]">{both("largest")}</dt>
                <dd className="font-semibold">{s.seismicity.largest ? `${s.seismicity.largest.type} · ${formatMagnitude(s.seismicity.largest.magnitude, s.seismicity.largest.magnitude_type)}` : both("none")}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#555]">{both("located")} · {both("depth")}</dt>
                <dd className="font-semibold">{s.hypocentres.located ? `${s.hypocentres.located} · ${formatKm(s.hypocentres.depth_min_km)} – ${formatKm(s.hypocentres.depth_median_km)} – ${formatKm(s.hypocentres.depth_max_km)}` : both("none")}</dd>
              </div>
            </dl>
            <div className="mt-3 text-sm">
              <span className="text-xs text-[#555]">{both("alerts")}: </span>
              {s.alerts.length ? s.alerts.map((x) => x.display_name).join(", ") : both("none")}
            </div>
            {s.seismicity.awaiting_review > 0 && <p className="mt-2 text-xs text-[#a15c00]">{s.seismicity.awaiting_review} {PRINT.unreviewed[0]} / {PRINT.unreviewed[1]}</p>}
          </section>
        )}

        <footer className="mt-6 grid grid-cols-3 gap-4 border-t border-[#999] pt-3 text-xs text-[#333]">
          <div><p className="text-[#666]">{both("author")}</p><p className="font-semibold">{a.author || "–"}</p></div>
          <div><p className="text-[#666]">{both("reviewer")}</p><p className="font-semibold">{a.reviewer || "–"}{a.self_published ? " *" : ""}</p></div>
          <div><p className="text-[#666]">{both("published")}</p><p className="font-semibold">{when(a.published_at)}</p></div>
          <p className="col-span-3 text-[#777]">{both("evidence")}: {s ? when(s.computed_at) : "–"} · {a.id} · v{a.version}</p>
        </footer>
      </article>
      <span className="sr-only">{periodText(a, locale)}</span>
    </>
  );
}
