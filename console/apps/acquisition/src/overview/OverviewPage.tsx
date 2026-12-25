import type { ReactNode } from "react";
import { Link } from "react-router";
import { AlertTriangle, Cpu } from "lucide-react";
import { acquisitionStateLabel, osLabel, siteLocation, type Acquisition, type NetworkDocument } from "@openkaldera/registry";
import { Badge, Card, Container, EmptyState, PageHeader, ProportionBar, TextLink, Verdict } from "@openkaldera/ui";
import { agentSupportPending, byComputer, countHealth, gapsOf, healthOf, isRetired, STATE_BAR, stateCounts, verdictOf, type ComputerGroup, type Live } from "../model";
import { Chain } from "../shared/Chain";
import { WithAcquisitions } from "../shared/data";
import { HealthBadge } from "../shared/HealthBadge";
import { RegisterAcquisition } from "../shared/RegisterAcquisition";
import { StationLine } from "../shared/StationLine";
import { useAcquisitionT } from "../text";

export function OverviewPage() {
  const t = useAcquisitionT();
  return (
    <WithAcquisitions>
      {({ doc, live }) => (
        <>
          <PageHeader title={t("overviewTitle")} description={t("overviewDescription")} actions={<RegisterAcquisition doc={doc} />} />
          <Overview doc={doc} live={live} />
        </>
      )}
    </WithAcquisitions>
  );
}

function Overview({ doc, live }: { doc: NetworkDocument; live: Live }) {
  const t = useAcquisitionT();
  const acqs = doc.acquisitions;
  const v = verdictOf(countHealth(acqs, live));
  const retired = acqs.filter(isRetired).length;
  const states = stateCounts(acqs);
  const groups = byComputer(doc, acqs, live);
  return (
    <div className="flex flex-col gap-6">
      <Verdict
        status={v.status}
        detail={v.total === 0 ? t("verdictNoneDetail") : retired ? t("verdictRetired", { count: retired }) : undefined}
      >
        {v.total === 0 ? t("verdictNone") : t("verdict", { total: v.total, parts: v.parts.map((p) => t(`part_${p.health}`, { count: p.count })).join(", ") })}
      </Verdict>
      {v.total > 0 && (
        <Container title={t("progressTitle")} description={t("progressDescription")}>
          <ProportionBar label={t("progressLabel")} items={STATE_BAR.map((s) => ({ key: s.state, label: acquisitionStateLabel(s.state), count: states[s.state] ?? 0, tone: s.tone }))} />
        </Container>
      )}
      <section aria-labelledby="by-computer" className="flex flex-col gap-3">
        <h2 id="by-computer" className="type-heading text-fg">
          {t("byComputerTitle")}
        </h2>
        {groups.length === 0 ? (
          <Card>
            <EmptyState title={t("byComputerEmpty")} description={t("byComputerEmptyDetail")} />
          </Card>
        ) : (
          <div className="grid gap-4 xl:grid-cols-2">
            {groups.map((g) => (
              <ComputerCard key={g.hostId} doc={doc} group={g} live={live} />
            ))}
          </div>
        )}
      </section>
      <Gaps doc={doc} acqs={acqs} />
    </div>
  );
}

function ComputerCard({ doc, group: g, live }: { doc: NetworkDocument; group: ComputerGroup; live: Live }) {
  const t = useAcquisitionT();
  const a = g.asset;
  return (
    <Card>
      <header className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-line px-4 py-3">
        <Cpu aria-hidden className="mt-0.5 size-5 shrink-0 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <h3 className="type-subheading text-fg">
            {a ? (
              <Link to={`/assets/${encodeURIComponent(a.id)}`} className="hover:underline">
                {t("computerTitle", { tag: a.asset_tag, model: a.model })}
              </Link>
            ) : (
              t("unknownComputerId", { id: g.hostId || "—" })
            )}
          </h3>
          <p className="text-xs text-fg-muted">{a?.site_id ? siteLocation(doc, a.site_id) : t("noPlace")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {a?.os ? <Badge tone="neutral">{osLabel(a.os)}</Badge> : <Badge tone="neutral">{t("osNotRecorded")}</Badge>}
          {agentSupportPending(a) && (
            <Badge tone="warn">
              <AlertTriangle aria-hidden className="size-3.5" />
              {t("agentSupportPending")}
            </Badge>
          )}
        </div>
      </header>
      {g.stations.length > 0 && (
        <div className="flex flex-col gap-1 border-b border-line px-4 py-2">
          {g.stations.map((code) => (
            <StationLine key={code} code={code} live={live} />
          ))}
        </div>
      )}
      <ul className="divide-y divide-line">
        {g.acquisitions.map((x) => (
          <AcquisitionRow key={x.id} doc={doc} acquisition={x} live={live} />
        ))}
      </ul>
    </Card>
  );
}

function AcquisitionRow({ doc, acquisition: a, live }: { doc: NetworkDocument; acquisition: Acquisition; live: Live }) {
  return (
    <li>
      <Link to={`/acquisition/${encodeURIComponent(a.id)}`} className="flex flex-col gap-2 px-4 py-3 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-fg">{a.display_name}</span>
          <HealthBadge health={healthOf(a, live)} />
        </span>
        <Chain doc={doc} acquisition={a} live={live} />
      </Link>
    </li>
  );
}

function Gaps({ doc, acqs }: { doc: NetworkDocument; acqs: Acquisition[] }) {
  const t = useAcquisitionT();
  const g = gapsOf(doc, acqs);
  const col = (title: string, count: number, empty: string, children: ReactNode) => (
    <div className="min-w-0">
      <h3 className="type-subheading mb-2 flex items-center gap-2 text-fg">
        {title}
        <Badge tone={count ? "warn" : "ok"}>{count}</Badge>
      </h3>
      {count === 0 ? <p className="text-sm text-fg-muted">{empty}</p> : <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto text-sm">{children}</ul>}
    </div>
  );
  return (
    <Container title={t("gapsTitle")} description={t("gapsDescription")}>
      <div className="grid gap-6 md:grid-cols-3">
        {col(
          t("gapInstruments"),
          g.instruments.length,
          t("gapInstrumentsNone"),
          g.instruments.map((i) => (
            <li key={i.id} className="flex flex-col">
              <span className="text-fg">{t("instrumentHop", { kind: i.kind, model: i.model })}</span>
              <span className="text-xs text-fg-muted">{siteLocation(doc, i.site_id)}</span>
            </li>
          )),
        )}
        {col(
          t("gapComputers"),
          g.computers.length,
          t("gapComputersNone"),
          g.computers.map((c) => (
            <li key={c.id} className="flex flex-col">
              <TextLink to={`/assets/${encodeURIComponent(c.id)}`}>
                {t("computerTitle", { tag: c.asset_tag, model: c.model })}
              </TextLink>
              <span className="text-xs text-fg-muted">{c.site_id ? siteLocation(doc, c.site_id) : t("noPlace")}</span>
            </li>
          )),
        )}
        {col(
          t("gapMigrate"),
          g.toMigrate.length,
          t("gapMigrateNone"),
          g.toMigrate.map((a) => (
            <li key={a.id} className="flex flex-col">
              <TextLink to={`/acquisition/${encodeURIComponent(a.id)}`}>
                {a.display_name}
              </TextLink>
              <span className="break-all font-mono text-xs text-fg-muted">{a.output_detail || t("outputUnknown")}</span>
            </li>
          )),
        )}
      </div>
    </Container>
  );
}
