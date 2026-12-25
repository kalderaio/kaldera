import type { ReactNode } from "react";
import { useT } from "@openkaldera/app-sdk";
import { useGateways, useStationStatus } from "@openkaldera/sdk";
import { ErrorState, Loading } from "@openkaldera/ui";
import { useNetwork, type NetworkDocument } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { linkProbes } from "../linkProbes";
import type { ProbeMap, StatusMap } from "./model";

export type NetworkData = { doc: NetworkDocument; stationStatus: StatusMap; probes: ProbeMap; now: number };

/**
 * Loads what every page of the app needs: the registry document, station status and link probes.
 * Without access to the device service, stations show as never seen and links stay unprobed.
 */
export function WithNetwork({ children }: { children: (d: NetworkData) => ReactNode }) {
  const t = useT(networkMessages);
  const net = useNetwork();
  const status = useStationStatus();
  const gateways = useGateways();
  if (net.isPending) return <Loading label={t("loadingNetwork")} />;
  if (net.isError) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;
  const now = Date.now();
  return (
    <>
      {children({
        doc: net.data,
        stationStatus: new Map((status.data?.stations ?? []).map((r) => [r.station_id, r.status])),
        probes: linkProbes(gateways.data ?? [], now),
        now,
      })}
    </>
  );
}
