import { Link, useParams, useSearchParams } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { useGateways } from "@openkaldera/sdk";
import { ageSeconds, EmptyState, ErrorState, Loading, PageHeader, shortDuration, tabId, Tabs, useNow, Verdict } from "@openkaldera/ui";
import { gatewaysMessages } from "../messages";
import { gatewayState } from "../model";
import { sourceKindName, usePollHistory } from "../shared";
import { ConditionsTab } from "./ConditionsTab";
import { CountersTab } from "./CountersTab";
import { MappingTab } from "./MappingTab";
import { OverviewTab } from "./OverviewTab";
import { RawTab } from "./RawTab";
import { StreamsTab } from "./StreamsTab";

const TABS = ["overview", "streams", "mapping", "conditions", "counters", "raw"] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = { overview: "tabOverview", streams: "tabStreams", conditions: "tabConditions", counters: "tabCounters", mapping: "tabMapping", raw: "tabRaw" } as const;

export function GatewayDetail() {
  const t = useT(gatewaysMessages);
  const { id = "" } = useParams();
  const gateways = useGateways();
  const polls = usePollHistory(gateways.data);
  const now = Math.max(useNow(), Date.now());
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "overview";

  if (gateways.isPending) return <Loading label={t("loadingAll")} />;
  if (gateways.isError) return <ErrorState error={gateways.error} onRetry={() => gateways.refetch()} />;
  const r = gateways.data.find((g) => g.id === id);
  if (!r) {
    return (
      <EmptyState
        headingLevel={1}
        title={t("detailNotFound")}
        description={t("detailNotFoundBody", { id })}
        action={
          <Link to="/gateways" className="text-sm font-medium text-link hover:underline">
            {t("back")}
          </Link>
        }
      />
    );
  }
  const state = gatewayState(r, now);
  return (
    <>
      <PageHeader
        title={r.id}
        description={
          r.status.sources.length
            ? t("detailSources", { list: r.status.sources.map((s) => t("sourceAt", { name: s.name || sourceKindName(s.kind, t), addr: s.addr })).join(", ") })
            : t("detailNoSources")
        }
      />
      <Verdict
        status={state}
        detail={[t("reportAge", { time: shortDuration(ageSeconds(r.received_at, now) ?? 0) }), r.status.links.some((l) => !l.up) ? t("linksDownVerdict", { count: r.status.links.filter((l) => !l.up).length }) : null].filter(Boolean).join(" · ")}
      >
        {state === "ok" ? t("detailVerdictOk", { gateway: r.id }) : state === "late" ? t("detailVerdictLate", { gateway: r.id }) : t("detailVerdictStopped", { gateway: r.id })}
      </Verdict>
      <Tabs
        label={t("sections")}
        panelId="gw-panel"
        value={tab}
        onChange={(next) => setParams(next === "overview" ? {} : { tab: next }, { replace: true })}
        tabs={TABS.map((k) => ({ id: k, label: t(TAB_KEY[k]) }))}
      />
      <div role="tabpanel" id="gw-panel" aria-labelledby={tabId("gw-panel", tab)} className="mt-[var(--d-gap-l)]">
        {tab === "overview" && <OverviewTab r={r} now={now} polls={polls.get(r.id) ?? []} />}
        {tab === "streams" && <StreamsTab r={r} now={now} />}
        {tab === "conditions" && <ConditionsTab r={r} now={now} />}
        {tab === "counters" && <CountersTab r={r} />}
        {tab === "mapping" && <MappingTab r={r} />}
        {tab === "raw" && <RawTab r={r} />}
      </div>
    </>
  );
}
