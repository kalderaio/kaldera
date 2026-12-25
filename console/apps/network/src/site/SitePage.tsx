import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Archive, EyeOff } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { formatNumber, useGateways, useLiveFeeds, usePermissions, useStationStatus } from "@openkaldera/sdk";
import { EmptyState, ErrorState, Loading, PageHeader, StatusIndicator, Tabs } from "@openkaldera/ui";
import {
  ChangeHistory,
  Gallery,
  hasGeo,
  KIND_LABEL,
  isCurrent,
  isRetired,
  workRecords,
  WorkLog,
  siteLabel,
  siteResource,
  useNetwork,
  WhoHasAccess,
  type NetworkDocument,
} from "@openkaldera/registry";
import { formatDateTime as formatDate } from "@openkaldera/i18n";
import { networkMessages } from "../messages";
import { linkProbes, type LinkProbe } from "../linkProbes";
import { SiteCameras } from "./SiteCameras";
import { PlaceActions } from "../shared/PlaceActions";
import { RoomsPanel } from "./RoomsPanel";
import { SiteOverviewTab } from "./SiteOverviewTab";
import { SiteReadingsTab } from "./SiteReadingsTab";
import { SiteSurveysTab } from "./SiteSurveysTab";

const TABS = ["overview", "rooms", "cameras", "maintenance", "media", "surveys", "readings", "history", "access"] as const;
/** Places with buildings: their rooms are on a tab of their own. */
const BUILDINGS = ["office", "post", "depot"];
type Tab = (typeof TABS)[number];

export function SitePage() {
  const t = useT(networkMessages);
  const { id = "" } = useParams();
  const net = useNetwork();
  const status = useStationStatus();
  const gateways = useGateways();
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "overview";

  if (net.isPending) return <Loading label={t("loadingSite")} />;
  if (net.isError) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;
  const doc = net.data;
  const site = doc.sites.find((s) => s.id === id);
  if (!site) {
    return (
      <EmptyState
        headingLevel={1}
        title={t("siteNotFound")}
        description={t("siteNotFoundBody")}
        action={
          <Link to="/network" className="text-sm font-medium text-link hover:underline">
            {t("backToNetwork")}
          </Link>
        }
      />
    );
  }
  const stationStatus = site.kind === "station" ? status.data?.stations.find((s) => s.station_id === site.code) : undefined;
  const st = site.planned_only ? "planned" : site.kind !== "station" ? "facility" : stationStatus?.status ?? "never_seen";

  const now = Date.now();
  return <SiteView doc={doc} siteId={site.id} status={st} probes={linkProbes(gateways.data ?? [], now)} now={now} tab={tab} onTab={(x) => setParams(x === "overview" ? {} : { tab: x }, { replace: true })} />;
}

function SiteView({
  doc,
  siteId,
  status,
  probes,
  now,
  tab,
  onTab,
}: {
  doc: NetworkDocument;
  siteId: string;
  status: "online" | "offline" | "never_seen" | "planned" | "facility";
  probes: Map<string, LinkProbe>;
  now: number;
  tab: Tab;
  onTab: (t: Tab) => void;
}) {
  const t = useT(networkMessages);
  const site = doc.sites.find((s) => s.id === siteId)!;
  const resource = siteResource(site);
  // A room, a link from here or a survey goes into this site; records are about it.
  const perms = usePermissions(resource, ["registry.sites.update", "live.feeds.create", "registry.sites.create", "registry.links.create", "registry.datasets.create", "registry.records.write"]);
  const canRecord = perms.can("registry.records.write");

  const attachments = useMemo(() => doc.attachments.filter((a) => a.object_id === siteId), [doc, siteId]);
  const live = useLiveFeeds();
  const cameras = useMemo(() => (live.data?.feeds ?? []).filter((f) => f.site_id === siteId), [live.data, siteId]);
  const datasets = useMemo(() => doc.datasets.filter((d) => d.site_id === siteId), [doc, siteId]);
  const readings = useMemo(() => doc.manual_observations.filter((m) => m.site_id === siteId), [doc, siteId]);
  const restricted = site.classification === "restricted";
  const position = hasGeo(site.placement)
    ? `${formatNumber(site.placement.lat, { maximumFractionDigits: 4 })}, ${formatNumber(site.placement.lon, { maximumFractionDigits: 4 })}`
    : t("restricted");

  return (
    <>
      <PageHeader
        title={site.kind === "station" ? `${site.code} · ${site.display_name}` : site.display_name}
        description={t("siteDescription", { kind: KIND_LABEL[site.kind], planned: String(site.planned_only), position })}
        actions={
          <>
            {status !== "facility" && status !== "planned" && <StatusIndicator status={status} />}
            <PlaceActions doc={doc} site={site} labels afterDelete={site.kind === "station" ? "/network/stations" : "/network/places"} />
          </>
        }
      />

      {isRetired(site) && (
        <div role="note" className="mb-[var(--d-gap-l)] flex items-start gap-[var(--d-gap-s)] rounded-lg border border-line bg-surface-2 px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
          <Archive aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
          <p className="type-body text-fg">
            <span className="font-semibold">{t("retiredSite", { when: formatDate(site.retired_at!, { dateStyle: "medium" }) })}</span>{" "}
            {site.retired_reason ? t("retiredBecause", { reason: site.retired_reason }) : null} {t("retiredSiteBody")}
          </p>
        </div>
      )}

      {restricted && (
        <div role="note" className="mb-[var(--d-gap-l)] flex items-start gap-[var(--d-gap-s)] rounded-lg border border-warn/40 bg-warn-soft px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
          <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
          <p className="type-body text-fg">
            <span className="font-semibold">{t("restrictedSite")}</span> {t("restrictedSiteBody")}
          </p>
        </div>
      )}

      <Tabs
        label={t("siteSections")}
        value={tab}
        onChange={onTab}
        panelId="site-panel"
        tabs={[
          { id: "overview", label: t("tabOverview") },
          ...(BUILDINGS.includes(site.kind) ? [{ id: "rooms" as const, label: t("tabRooms", { count: doc.sites.filter((r) => r.parent_id === site.id && (!isRetired(r) || isRetired(site))).length }) }] : []),
          ...(cameras.length ? [{ id: "cameras" as const, label: t("tabCameras", { count: cameras.length }) }] : []),
          { id: "maintenance", label: t("tabMaintenance", { count: workRecords(doc, "site", siteId).filter(isCurrent).length }) },
          { id: "media", label: t("tabMedia", { count: attachments.length }) },
          { id: "surveys", label: t("tabSurveys", { count: datasets.length }) },
          { id: "readings", label: t("tabReadings", { count: readings.length }) },
          { id: "history", label: t("tabHistory") },
          { id: "access", label: t("tabAccess") },
        ]}
      />

      <div id="site-panel" role="tabpanel" className="mt-[var(--d-gap-l)]">
        {tab === "overview" && <SiteOverviewTab doc={doc} site={site} linkReason={perms.reason("registry.links.create")} probes={probes} now={now} />}

        {tab === "rooms" && BUILDINGS.includes(site.kind) && <RoomsPanel doc={doc} building={site} addReason={perms.reason("registry.sites.create")} />}

        {tab === "cameras" && <SiteCameras feeds={cameras} canManage={perms.can("live.feeds.create")} />}
        {tab === "maintenance" && <WorkLog doc={doc} objectType="site" objectId={siteId} canWrite={canRecord && !isRetired(site)} />}

        {tab === "history" && <ChangeHistory doc={doc} objectType="site" objectId={siteId} />}

        {tab === "media" && <Gallery doc={doc} objectType="site" objectId={siteId} name={siteLabel(site)} canUpload={canRecord} />}

        {tab === "surveys" && <SiteSurveysTab doc={doc} siteId={siteId} recordReason={perms.reason("registry.datasets.create")} />}

        {tab === "readings" && <SiteReadingsTab doc={doc} siteId={siteId} recordReason={perms.reason("registry.records.write")} />}

        {tab === "access" && <WhoHasAccess resource={resource} label={siteLabel(site)} />}
      </div>
    </>
  );
}
