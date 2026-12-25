import { useMemo, useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { surveysMessages } from "./messages";
import { Plus } from "lucide-react";
import { Badge, Button, Container, EmptyState, ErrorState, FilterBar, Loading, PageHeader, Table, TableFooter, Td, TextLink, Th } from "@openkaldera/ui";
import { formatDateTime, formatNumber } from "@openkaldera/sdk";
import { siteLabel, useCreateAnywhere, useNetwork, type NetworkDocument } from "@openkaldera/registry";
import { DatasetDialog, ReadingDialog } from "@openkaldera/registry";

const KINDS = ["all", "edm", "radar", "gbinsar", "seismic_derived", "manual", "other"] as const;
const KIND_KEY = {
  all: "kindAll",
  edm: "kindEdm",
  radar: "kindRadar",
  gbinsar: "kindGbinsar",
  seismic_derived: "kindSeismicDerived",
  manual: "kindManual",
  other: "kindOther",
} as const;

/** Two sidebar pages: survey datasets and products, and manual readings. */
export function SurveysPage({ section = "datasets" }: { section?: "datasets" | "readings" }) {
  const t = useT(surveysMessages);
  const net = useNetwork();
  const [kind, setKind] = useState<(typeof KINDS)[number]>("all");
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState(false);
  const [reading, setReading] = useState(false);

  const doc = net.data;
  const { reason } = useCreateAnywhere(doc, section === "datasets" ? "registry.datasets.create" : "registry.records.write");
  const rows = useMemo(() => {
    if (!doc) return [];
    const q = query.trim().toLowerCase();
    return doc.datasets.filter((d) => (kind === "all" || d.kind === kind) && (q === "" || d.title.toLowerCase().includes(q)));
  }, [doc, kind, query]);

  if (net.isPending) return <Loading label={t("loadingSurveys")} />;
  if (net.isError) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;

  return (
    <>
      {section === "datasets" ? (
        <PageHeader
          title={t("surveysAndProducts")}
          description={t("edmGnssRadarAnd")}
          actions={<Button variant="primary" onClick={() => setRecording(true)} disabled={!!reason} disabledReason={reason}><Plus aria-hidden className="size-4" />{t("recordDataset")}</Button>}
        />
      ) : (
        <PageHeader
          title={t("readingsTitle")}
          description={t("readingsDescription")}
          actions={<Button variant="primary" onClick={() => setReading(true)} disabled={!!reason} disabledReason={reason}><Plus aria-hidden className="size-4" />{t("recordReading")}</Button>}
        />
      )}
      {section === "datasets" && (
      <Container flush>
        <div role="group" aria-label={t("surveyKind")} className="flex flex-wrap gap-1 border-b border-line px-5 pt-3">
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
              className={`-mb-px border-b-2 px-3 pb-2.5 text-sm ${kind === k ? "border-accent font-medium text-fg" : "border-transparent text-fg-muted hover:text-fg"}`}
            >
              {t(KIND_KEY[k])}
            </button>
          ))}
        </div>
        <FilterBar label={t("searchSurveys")} value={query} onChange={setQuery} placeholder={t("searchByTitle")} count={rows.length} />
        {rows.length === 0 ? (
          <EmptyState headingLevel={2} title={t("noSurveysMatch")} description={t("recordASurveyOr")} />
        ) : (
          <>
            <Table label={t("surveysAndProducts")}>
              <thead>
                <tr>
                  <Th>{t("title")}</Th>
                  <Th>{t("kind")}</Th>
                  <Th>{t("site")}</Th>
                  <Th>{t("level")}</Th>
                  <Th>{t("captureWindowUtc")}</Th>
                  <Th>{t("lineage")}</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id} className="hover:bg-surface-2/60">
                    <Td className="font-medium">{d.title}</Td>
                    <Td>{d.kind in KIND_KEY ? t(KIND_KEY[d.kind as keyof typeof KIND_KEY]) : d.kind}</Td>
                    <Td>{siteName(doc, d.site_id)}</Td>
                    <Td><Badge tone={d.processing_level === "raw" ? "neutral" : "info"}>{d.processing_level}</Badge></Td>
                    <Td mono>{`${formatDateTime(d.captured_from)} → ${formatDateTime(d.captured_to)}`}</Td>
                    <Td>{d.derived_from.length ? t("fromDataset", { count: d.derived_from.length }) : t("original")}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <TableFooter shown={rows.length} total={doc?.datasets.length ?? 0} noun={t("datasets")} />
          </>
        )}
      </Container>
      )}
      {section === "readings" && doc && <Readings doc={doc} />}
      {!reason && doc && (
        <>
          <DatasetDialog open={recording} onClose={() => setRecording(false)} doc={doc} />
          {doc.sites[0] && <ReadingDialog open={reading} onClose={() => setReading(false)} siteId={(doc.sites.find((s) => s.kind === "station") ?? doc.sites[0]).id} doc={doc} />}
        </>
      )}
    </>
  );
}

function siteName(doc: NetworkDocument | undefined, id: string | null | undefined) {
  if (!id) return "—";
  const s = doc?.sites.find((x) => x.id === id);
  // The site's page has its map; a room's page shows the floor plan.
  return s ? (
    <TextLink to={`/network/sites/${encodeURIComponent(s.id)}`}>
      {siteLabel(s)}
    </TextLink>
  ) : (
    id
  );
}

/** Manual readings, with the post or office each was observed from. */
function Readings({ doc }: { doc: NetworkDocument }) {
  const t = useT(surveysMessages);
  const rows = [...doc.manual_observations].sort((a, b) => b.observed_at.localeCompare(a.observed_at));
  return (
    <div>
      <Container flush>
        {rows.length === 0 ? (
          <EmptyState headingLevel={2} title={t("noReadings")} description={t("noReadingsBody")} />
        ) : (
          <>
            <Table label={t("readingsTitle")}>
              <thead>
                <tr>
                  <Th>{t("observedAt")}</Th>
                  <Th>{t("site")}</Th>
                  <Th>{t("observedFrom")}</Th>
                  <Th>{t("parameter")}</Th>
                  <Th align="right">{t("value")}</Th>
                  <Th>{t("observer")}</Th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 100).map((r) => (
                  <tr key={r.id}>
                    <Td className="whitespace-nowrap">{formatDateTime(r.observed_at)}</Td>
                    <Td>{siteName(doc, r.site_id)}</Td>
                    <Td>{r.observed_from_site_id ? siteName(doc, r.observed_from_site_id) : t("onSite")}</Td>
                    <Td>{r.parameter}</Td>
                    <Td align="right">{t("valueWithUnit", { value: formatNumber(r.value), unit: r.unit })}</Td>
                    <Td>{r.observer || r.recorder}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <TableFooter shown={Math.min(rows.length, 100)} total={rows.length} noun={t("readingsNoun")} />
          </>
        )}
      </Container>
    </div>
  );
}
