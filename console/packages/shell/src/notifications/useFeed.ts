import { useMemo } from "react";
import { useT } from "@openkaldera/i18n";
import { useQuery } from "@tanstack/react-query";
import { apiFetch, useFiringAlerts, useHealth, usePlatformPermissions, useStationStatus } from "@openkaldera/sdk";
import { buildFeed } from "./feed";
import { notificationMessages } from "./messages";
import { fromAlarms, myAlarmsResponse } from "./sources/alarms";
import { fromAlerts } from "./sources/alerts";
import { fromApps } from "./sources/apps";
import { fromIncidents } from "./sources/incidents";
import { fromStations } from "./sources/stations";
import type { AppMessage, FeedItem, Source, Texts } from "./types";

/** The feed from every source, which sources could not be reached, and whether anything has loaded yet. */
export function useFeed(appMessages: AppMessage[]): { feed: FeedItem[]; failed: Source[]; loaded: boolean } {
  const t = useT(notificationMessages);
  const alerts = useFiringAlerts();
  const health = useHealth();
  const stations = useStationStatus();
  const alarms = useMyAlarms();
  return useMemo(() => {
    const tx: Texts = {
      alertDetail: (v) => t("alertDetail", v),
      incidentTitle: (v) => t("incidentTitle", v),
      incidentDetail: (v) => t("incidentDetail", v),
      stationOffline: t("stationOffline"),
      stationBacklog: (size) => t("stationBacklog", { size }),
      alarmRaised: (team) => t("alarmRaised", { team }),
      alarmAcknowledged: (team) => t("alarmAcknowledged", { team }),
    };
    const feed = buildFeed([
      fromAlarms(alarms.data ?? [], tx),
      fromAlerts(alerts.data ?? [], tx),
      fromIncidents(health.data?.open ?? [], tx),
      fromStations(stations.data?.stations ?? [], tx),
      fromApps(appMessages),
    ]);
    const failed: Source[] = [];
    if (alarms.isError) failed.push("alarm");
    if (alerts.isError) failed.push("alert");
    if (health.isError) failed.push("incident");
    if (stations.isError) failed.push("station");
    return { feed, failed, loaded: alerts.isFetched || health.isFetched || stations.isFetched };
  }, [alarms.data, alarms.isError, alerts.data, alerts.isError, alerts.isFetched, health.data, health.isError, health.isFetched, stations.data, stations.isError, stations.isFetched, appMessages, t]);
}

/** Open alarms assigned or paged to the signed-in person, for people who may read alarms. */
function useMyAlarms() {
  const perms = usePlatformPermissions(["alarms.alarms.read"]);
  return useQuery({
    queryKey: ["alarms", "list", { state: "active", mine: true, bell: true }],
    queryFn: () => apiFetch("/api/alarms/v1/alarms?state=active&mine=true&limit=50", myAlarmsResponse).then((r) => r.alarms),
    enabled: perms.can("alarms.alarms.read"),
    refetchInterval: 30_000,
    retry: 1,
  });
}
