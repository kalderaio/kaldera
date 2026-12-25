import { useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { AgentActivity, StationData, StationHealth, StationSummary } from "./StationOverview";
import { useStationViews } from "./stationData";
import type { StationView } from "./model";
import { stationsMessages } from "./messages";
import { StationLogsPanel } from "./StationLogs";
import { StationRemotePanel } from "./StationRemote";
import { StationNoise } from "./noise/StationNoise";
import { Link, useParams, useSearchParams } from "react-router";
import { parseSid, resourceName, useDesiredState, useGaps, usePermissions, usePlatformPermissions, useSaveDesiredState, type DesiredStateInput } from "@openkaldera/sdk";
import { MaintenancePanel, NO_VOLCANO, WhoHasAccess } from "@openkaldera/registry";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, Field, inputClass, Loading, PageHeader, StatTile, Table, Tabs, StatusIndicator, tabId, Td, Th, type Tone, buttonClass } from "@openkaldera/ui";
import { BACKLOG_ATTENTION_BYTES, channelHealth, formatBytes, formatNumber, formatRelative, validateSampleInterval } from "@openkaldera/sdk";
import type { StationRow } from "@openkaldera/sdk";

const TABS = ["overview", "health", "noise", "data", "maintenance", "agent", "logs", "remote", "access"] as const;
type Tab = (typeof TABS)[number];

export function StationDetail() {
  const t = useT(stationsMessages);
  const { id = "" } = useParams();
  const { views, now, pending, agentHistory, status } = useStationViews();
  const view = views.find((v) => v.code === id);
  const row = status.data?.stations.find((s) => s.station_id === id);
  const resource = view?.site?.station_name || resourceName("station", view?.site?.monitors[0] ?? NO_VOLCANO, id);
  const perms = usePermissions(resource, ["device.desiredState.update", "logs.stations.request", "access.stationSessions.create"]);
  const platform = usePlatformPermissions(["logs.lines.read"]);
  // A station without an agent has nothing to configure, read logs from or open remotely.
  const tabs = TABS.filter(
    (id) =>
      (row || (id !== "agent" && id !== "logs" && id !== "remote")) &&
      (id !== "logs" || platform.can("logs.lines.read")) &&
      (id !== "remote" || perms.can("access.stationSessions.create")) &&
      (id !== "noise" || view?.streams.some((s) => /_[A-Z]_[HLNP]_[A-Z0-9]+$/.test(s.sid))),
  );
  // The active tab lives in the URL, so a link can open straight to it.
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab") === "configuration" || params.get("tab") === "channels" ? "agent" : params.get("tab");
  const tab: Tab = tabs.find((id) => id === asked) ?? "overview";
  const setTab = (next: Tab) => setParams(next === "overview" ? {} : { tab: next }, { replace: true });

  if (pending) return <Loading label={t("loadingStation")} />;
  if (!view) {
    return (
      <EmptyState
        headingLevel={1}
        title={t("stationNotFound")}
        description={t("noStationCalledIs", { id })}
        action={<Link to="/stations" className="text-sm font-medium text-link hover:underline">{t("backToStations")}</Link>}
      />
    );
  }

  const description = row
    ? row.agent_version
      ? t("agentLastSeen", { version: row.agent_version, when: formatRelative(row.last_seen) })
      : t("agentUnknownLastSeen", { when: formatRelative(row.last_seen) })
    : view.site && view.site.display_name !== view.code
      ? view.site.display_name
      : undefined;
  return (
    <>
      <PageHeader
        title={view.code}
        description={description}
        actions={
          <>
            {row && <StatusIndicator status={row.status} />}
            <LiveLink view={view} />
            <Link to={`/data?station=${encodeURIComponent(view.code)}`} className={buttonClass("secondary")}>
              {t("openInDataExplorer")}
            </Link>
          </>
        }
      />
      <Tabs label={t("stationSections")} tabs={tabs.map((id) => ({ id, label: t(`tab_${id}`) }))} value={tab} onChange={setTab} panelId="station-panel" />
      <div className="mt-6" role="tabpanel" id="station-panel" aria-labelledby={tabId("station-panel", tab)}>
        {tab === "overview" && <StationSummary view={view} now={now} onOpen={setTab} />}
        {tab === "health" && <StationHealth view={view} now={now} />}
        {tab === "noise" && <StationNoise station={view.code} />}
        {tab === "data" && (
          <div className="flex flex-col gap-6">
            <StationData view={view} now={now} />
            {row && <ChannelsPanel station={row} />}
          </div>
        )}
        {tab === "maintenance" && <MaintenancePanel station={view.code} />}
        {tab === "agent" && row && (
          <div className="flex flex-col gap-6">
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <StatTile label={t("backlog")} value={formatBytes(row.pending_bytes)} tone={row.pending_bytes > BACKLOG_ATTENTION_BYTES ? "bad" : undefined} hint={t("waitingOnTheStation")} />
              <StatTile label={t("sampleInterval")} value={t("ms", { ms: row.sample_interval_ms })} hint={t("hz", { hz: 1000 / row.sample_interval_ms })} />
              <StatTile label={t("desiredVersion")} value={t("version", { version: row.desired_version })} hint={row.desired_version === 0 ? t("usingDefaults") : t("setByTheConsole")} />
              <StatTile label={t("channels")} value={row.channels.length} />
            </div>
            <AgentActivity view={view} now={now} history={agentHistory.get(view.code) ?? []} />
            <ConfigurationPanel station={row} saveReason={perms.reason("device.desiredState.update")} />
          </div>
        )}
        {tab === "logs" && row && <StationLogsPanel station={row} requestReason={perms.reason("logs.stations.request")} />}
        {tab === "remote" && row && <StationRemotePanel station={row} resource={resource} />}
        {tab === "access" && <WhoHasAccess resource={resource} label={view.code} />}
      </div>
    </>
  );
}

function LiveLink({ view }: { view: StationView }) {
  const t = useT(stationsMessages);
  const codes = view.streams.map((s) => parseSid(s.sid)?.code).filter(Boolean);
  if (codes.length === 0) return null;
  return (
    <Link to={`/live?ch=${encodeURIComponent(codes.join(","))}`} className={buttonClass("secondary")}>
      {t("watchLive")}
    </Link>
  );
}

function ChannelsPanel({ station }: { station: StationRow }) {
  const t = useT(stationsMessages);
  if (station.channels.length === 0) {
    return <EmptyState title={t("noChannels")} description={t("thisStationHasNo")} />;
  }
  return (
    <Card>
      <CardHeader
        title={t("channels")}
        description={t("sequenceHealthPerChannel")}
      />
      <Table label={t("channels")}>
        <thead>
          <tr>
            <Th>{t("channel")}</Th>
            <Th>{t("unit")}</Th>
            <Th align="right">{t("samples")}</Th>
            <Th align="right">{t("latestSequence")}</Th>
            <Th align="right">{t("missing")}</Th>
            <Th>{t("health")}</Th>
          </tr>
        </thead>
        <tbody>
          {station.channels.map((c) => (
            <ChannelRow key={c.id} station={station.station_id} channel={c.id} unit={c.unit} />
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function ChannelRow({ station, channel, unit }: { station: string; channel: string; unit: string }) {
  const t = useT(stationsMessages);
  const gaps = useGaps(station, channel);
  if (gaps.isPending) {
    return (
      <tr>
        <Td>{channel}</Td>
        <Td colSpan={5} className="text-fg-muted">{t("checkingSequence")}</Td>
      </tr>
    );
  }
  if (gaps.isError) {
    return (
      <tr>
        <Td>{channel}</Td>
        <Td colSpan={5}>
          <span className="text-bad">{t("couldNotCheck", { error: gaps.error.message })}</span>
        </Td>
      </tr>
    );
  }
  const g = gaps.data;
  const health = channelHealth(g.missing, g.count);
  const tone: Tone = health === "healthy" ? "ok" : health === "gaps" ? "bad" : "neutral";
  const label = health === "healthy" ? t("complete") : health === "gaps" ? t("gapsDetected") : t("noSamplesYet");
  return (
    <tr className="hover:bg-surface-2/60">
      <Td mono>{channel}</Td>
      <Td className="text-fg-muted">{unit}</Td>
      <Td align="right">{formatNumber(g.count)}</Td>
      <Td align="right">{formatNumber(g.max_seq)}</Td>
      <Td align="right" className={g.missing > 0 ? "text-bad" : undefined}>
        {formatNumber(g.missing)}
      </Td>
      <Td>
        <Badge tone={tone}>{label}</Badge>
      </Td>
    </tr>
  );
}

function ConfigurationPanel({ station, saveReason }: { station: StationRow; saveReason: string | undefined }) {
  const t = useT(stationsMessages);
  const desired = useDesiredState(station.station_id);
  const save = useSaveDesiredState(station.station_id);
  const [intervalMs, setIntervalMs] = useState<string | null>(null);

  if (desired.isPending) return <Loading label={t("loadingConfiguration")} />;
  if (desired.isError) return <ErrorState error={desired.error} onRetry={() => desired.refetch()} />;

  const current = desired.data;
  const value = intervalMs ?? String(current.sample_interval_ms);
  const parsed = Number(value);
  const error = value.trim() === "" ? t("enterSampleInterval") : validateSampleInterval(parsed);
  const dirty = Number(value) !== current.sample_interval_ms;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (error || !dirty) return;
    const input: DesiredStateInput = { sample_interval_ms: parsed, channels: current.channels };
    save.mutate(input, { onSuccess: () => setIntervalMs(null) });
  };

  return (
    <div className="grid gap-6 xl:grid-cols-3">
      <Card className="xl:col-span-2">
        <CardHeader
          title={t("sampling")}
          description={t("versionSavingCreatesA", { version: current.version })}
        />
        <form onSubmit={submit} className="flex flex-col gap-5 p-4">
          <Field
            label={t("sampleIntervalMs")}
            hint={t("howOftenEachChannel")}
            error={dirty ? error : null}
          >
            <input
              inputMode="numeric"
              value={value}
              onChange={(e) => setIntervalMs(e.target.value)}
              className={inputClass}
              aria-invalid={dirty && error ? true : undefined}
            />
          </Field>

          {save.isError && <ErrorState error={save.error} />}
          {save.isSuccess && !dirty && (
            <div role="status" className="text-sm text-ok">
              {t("savedConfigurationIsNow", { version: current.version })}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
            <Button variant="ghost" disabled={!dirty} onClick={() => setIntervalMs(null)}>
              {t("discard")}
            </Button>
            <Button type="submit" variant="primary" disabled={!dirty || error !== null || save.isPending} disabledReason={saveReason}>
              {save.isPending ? t("saving") : t("saveConfiguration")}
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <CardHeader title={t("channels")} description={t("setInTheStation")} />
        <ul className="divide-y divide-line">
          {current.channels.map((c) => (
            <li key={c.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
              <span className="font-mono text-xs text-fg">{c.id}</span>
              <span className="text-fg-muted">{c.unit}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
