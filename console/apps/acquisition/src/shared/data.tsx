import type { ReactNode } from "react";
import { useFleetStations, useGateways, usePlatformPermissions } from "@openkaldera/sdk";
import { ErrorState, Loading } from "@openkaldera/ui";
import { linkProbes, useNetwork, type NetworkDocument } from "@openkaldera/registry";
import type { Live } from "../model";
import { useAcquisitionT } from "../text";

export type AcquisitionData = { doc: NetworkDocument; live: Live };

/**
 * The registry document joined with what is live: agent heartbeats (for those who may read station status), gateway pushes and the link
 * probes they run. A source this viewer cannot read is null, so its acquisitions show as unknown, never healthy.
 */
export function WithAcquisitions({ children }: { children: (d: AcquisitionData) => ReactNode }) {
  const t = useAcquisitionT();
  const status = usePlatformPermissions(["device.status.read"]);
  const net = useNetwork();
  const stations = useFleetStations(status.can("device.status.read"));
  const gateways = useGateways();
  if (net.isPending) return <Loading label={t("loading")} />;
  if (net.isError) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;
  const now = Date.now();
  const live: Live = {
    stations: stations.data ? new Map(stations.data.map((s) => [s.station_id, s])) : null,
    gateways: gateways.data ?? null,
    probes: linkProbes(gateways.data ?? [], now),
    now,
  };
  return <>{children({ doc: net.data, live })}</>;
}
