import type { ReactNode } from "react";
import { useT } from "@openkaldera/app-sdk";
import { useGateways, useStationStatus } from "@openkaldera/sdk";
import { ErrorState, Loading, useNow } from "@openkaldera/ui";
import { linkFlows, stationArrivals, useNetwork, type LinkFlowState, type NetworkDocument } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { linkProbes } from "../linkProbes";
import type { ProbeMap, StatusMap } from "./model";

export type NetworkData = { doc: NetworkDocument; stationStatus: StatusMap; probes: ProbeMap; flows: Map<string, LinkFlowState>; now: number };

/** Station status older than this says nothing about data arriving now. */
const STATUS_MAX_AGE_MS = 30_000;

/**
 * Loads what every page of the app needs: the registry document, station status and link probes.
 * Without access to the device service, stations show as never seen and links stay unprobed.
 */
export function WithNetwork({ children }: { children: (d: NetworkData) => ReactNode }) {
  const t = useT(networkMessages);
  const net = useNetwork();
  const status = useStationStatus();
  const gateways = useGateways();
  const now = useNow();
  if (net.isPending) return <Loading label={t("loadingNetwork")} />;
  if (net.isError) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;
  const probes = linkProbes(gateways.data ?? [], now);
  const stations = now - status.dataUpdatedAt < STATUS_MAX_AGE_MS ? (status.data?.stations ?? []) : [];
  return (
    <>
      {children({
        doc: net.data,
        stationStatus: new Map((status.data?.stations ?? []).map((r) => [r.station_id, r.status])),
        probes,
        flows: linkFlows(net.data, probes, stationArrivals(stations, gateways.data ?? [], now)),
        now,
      })}
    </>
  );
}
