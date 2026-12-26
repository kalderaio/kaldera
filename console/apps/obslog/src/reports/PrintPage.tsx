/** The report on paper: the period strip, the observations, what each service recorded, the narrative and who signed it. */
import { Link, useParams } from "react-router";
import { ArrowLeft, Printer } from "lucide-react";
import { Button, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { usePosts, useReport } from "../api/hooks";
import { Paper } from "../document/Paper";
import { PrintSheet } from "../document/PrintSheet";
import { op } from "../shared/paths";
import { fmt, useOT } from "../text";
import { PeriodStrip } from "../visual/PeriodStrip";
import { periodText } from "./ReportsPage";
import { AviationSection, DeformationSection, LaharSection, LevelSection, ObservationsSection, SeismicSection } from "./Sections";

export function PrintPage() {
  const t = useOT();
  const { id = "" } = useParams();
  const q = useReport(id);
  const posts = usePosts(q.data?.volcano || undefined);
  if (q.isPending) return <Loading label={t("loading")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const r = q.data;
  const tz = r.timezone;
  const s = r.data;
  const name = t("pdfName", { volcano: r.volcano_name || r.volcano, kind: t(`rkind_${r.kind}`), period: periodText(t, r) });
  return (
    <div className="mx-auto max-w-4xl">
      <div className="print:hidden">
        <PageHeader
          title={t("printTitle")}
          breadcrumbs={
            <Link to={op(`reports/${encodeURIComponent(r.id)}`)} className="inline-flex items-center gap-1 text-link hover:underline">
              <ArrowLeft aria-hidden className="size-3.5" />
              {t("backToReport")}
            </Link>
          }
          actions={
            <Button variant="primary" onClick={() => window.print()}>
              <Printer aria-hidden className="size-4" />
              {t(r.document ? "saveAsPdf" : "print")}
            </Button>
          }
        />
      </div>
      {r.document ? (
        <>
          <p className="mb-3 text-sm text-fg-muted print:hidden">{t("pdfHint")}</p>
          <div className="light-paper mx-auto w-full max-w-[210mm] border border-line bg-white p-5 shadow-card sm:px-[20mm] sm:py-[18mm]"><Paper doc={r.document} report={r} /></div>
          <PrintSheet doc={r.document} report={r} name={name} />
        </>
      ) : (
      <article className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-6 text-fg print:gap-3 print:border-0 print:p-0 [&_section]:break-inside-avoid">
        <header className="border-b border-line pb-3">
          <p className="text-xs uppercase tracking-wider text-fg-muted">{r.volcano_name || r.volcano}</p>
          <h2 className="type-title">{t("reportTitle", { kind: t(`rkind_${r.kind}`), period: periodText(t, r) })}</h2>
          <p className="text-sm text-fg-muted">
            {t(`rstatus_${r.status}`)}
            {r.version > 1 && ` · ${t("versionN", { n: r.version })}`} · {tz}
          </p>
          {r.status !== "signed" && <p className="mt-1 font-semibold text-warn">{t("notSignedBanner")}</p>}
          {r.corrected_by && <p className="mt-1 font-semibold text-warn">{t("supersededTitle")}</p>}
          {r.corrects && <p className="mt-1 text-sm">{t("correctsLine", { n: r.version - 1, note: r.correction_note })}</p>}
        </header>
        {s && (
          <>
            <section>
              <h3 className="type-subheading mb-2">{t("stripTitle")}</h3>
              <PeriodStrip s={s} tz={tz} />
            </section>
            <section>
              <ObservationsSection s={s} posts={posts.data ?? []} tz={tz} />
            </section>
            <div className="grid gap-3 sm:grid-cols-2 print:grid-cols-2">
              <section><LevelSection s={s} tz={tz} /></section>
              <section><SeismicSection s={s} /></section>
              <section><DeformationSection s={s} tz={tz} /></section>
              <section><LaharSection s={s} tz={tz} /></section>
              <section><AviationSection s={s} tz={tz} /></section>
            </div>
          </>
        )}
        <section>
          <h3 className="type-subheading mb-1">{t("fNarrative")}</h3>
          <p className="whitespace-pre-wrap text-sm">{r.narrative || t("noNarrative")}</p>
        </section>
        <section>
          <h3 className="type-subheading mb-1">{t("fRecommendations")}</h3>
          <p className="whitespace-pre-wrap text-sm">{r.recommendations || t("noRecommendations")}</p>
        </section>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 border-t border-line pt-3 text-sm">
          <dt className="text-fg-muted">{t("preparedBy")}</dt>
          <dd>{r.created_by || "—"}</dd>
          <dt className="text-fg-muted">{t("signedByLabel")}</dt>
          <dd>{r.signed_by ? `${r.signed_by} · ${fmt.dateTime(r.signed_at ?? r.created_at, tz)}` : "—"}</dd>
          {s && (
            <>
              <dt className="text-fg-muted">{t("dataAsOf")}</dt>
              <dd>{fmt.dateTime(s.computed_at, tz)}</dd>
            </>
          )}
        </dl>
      </article>
      )}
    </div>
  );
}
