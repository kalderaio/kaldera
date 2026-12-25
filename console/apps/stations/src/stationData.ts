import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useHealth, useQc, useStationStatus, type StationRow } from "@openkaldera/sdk";
import { useNetwork } from "@openkaldera/registry";
import { useNow } from "@openkaldera/ui";
import { appendSample, stationViews, type Sample, type StationView } from "./model";

// ---- agent history for the session (heartbeat state and backlog per poll) --------------------------

const history = new Map<string, Sample[]>();
let version = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function useAgentHistory(agents: StationRow[] | undefined, at: number, views: StationView[]): Map<string, Sample[]> {
  useEffect(() => {
    if (!agents || !at) return;
    let changed = false;
    for (const v of views) {
      if (!v.agent || !v.agentState) continue;
      const before = history.get(v.code) ?? [];
      const after = appendSample(before, { at, state: v.agentState, pending: v.agent.pending_bytes });
      if (after !== before) {
        history.set(v.code, after);
        changed = true;
      }
    }
    if (changed) {
      version++;
      for (const l of listeners) l();
    }
    // `at` (the poll time) is the trigger; views are derived from the same poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, at]);
  useSyncExternalStore(subscribe, () => version);
  return history;
}

/** Everything known about stations, joined: registry, health, QC and agents. */
export function useStationViews() {
  const status = useStationStatus();
  const health = useHealth();
  const net = useNetwork();
  const qc = useQc();
  const now = useNow();
  const views = useMemo(
    () => stationViews(net.data, status.data?.stations ?? [], health.data, now, qc.data),
    [net.data, status.data, health.data, now, qc.data],
  );
  const agentHistory = useAgentHistory(status.data?.stations, status.dataUpdatedAt, views);
  const pending = status.isPending && health.isPending && net.isPending;
  return { views, now, pending, agentHistory, status };
}
