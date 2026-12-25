import { useMemo } from "react";
import { useShell } from "@openkaldera/app-sdk";
import { usePlatformPermissions, useStationStatus } from "@openkaldera/sdk";
import { useNetwork } from "@openkaldera/registry";
import { useNow } from "@openkaldera/ui";
import { usePeopleQuery } from "../api/client";
import type { Person } from "../api/schemas";
import { today } from "../model/dates";
import { handleOf } from "../model/mentions";

export const PLANNER_PERMISSIONS = [
  "planner.tasks.create", "planner.tasks.update", "planner.tasks.delete", "planner.plans.create", "planner.plans.update", "planner.plans.approve",
  "planner.maintenance.update", "planner.maintenance.record", "planner.people.update", "planner.docs.update",
] as const;
export type PlannerPermission = (typeof PLANNER_PERMISSIONS)[number];

/** Used until the registry and the agents answer, and for stations they do not know. */
const FALLBACK_STATIONS: Record<string, string> = { ST01: "Summit west", ST02: "Summit east", ST03: "Southern flank", ST04: "Northern flank", ST05: "Gamma valley", ST06: "Beta valley" };

export function useMe(): string {
  return useShell().user?.subject ?? "";
}

export function useToday(): string {
  const now = useNow(60_000);
  return today(now);
}

export function usePermissionsFor() {
  const p = usePlatformPermissions(PLANNER_PERMISSIONS);
  return { can: (x: PlannerPermission) => p.can(x), reason: (x: PlannerPermission) => p.reason(x), pending: p.pending };
}

/** The people directory, with lookups by email. */
export function usePeople() {
  const q = usePeopleQuery();
  return useMemo(() => {
    const list = q.data ?? [];
    const byEmail = new Map<string, Person>(list.map((p) => [p.email, p]));
    const nameOf = (email: string) => byEmail.get(email)?.display_name || handleOf(email);
    return { query: q, list, emails: list.map((p) => p.email), byEmail, nameOf };
  }, [q]);
}

/** Station codes with names: the registry's station sites and the agents, else the sample names. */
export function useStations() {
  const status = useStationStatus();
  const net = useNetwork();
  return useMemo(() => {
    const names = new Map<string, string>(Object.entries(FALLBACK_STATIONS));
    for (const s of net.data?.sites ?? []) if (s.kind === "station" && s.code && !s.planned_only) names.set(s.code, s.display_name);
    for (const a of status.data?.stations ?? []) if (!names.has(a.station_id)) names.set(a.station_id, a.station_id);
    const codes = [...names.keys()].sort();
    const label = (code: string) => {
      const n = names.get(code);
      return n && n !== code ? `${code} · ${n}` : code;
    };
    return { codes, label, nameOf: (code: string) => names.get(code) ?? code };
  }, [status.data, net.data]);
}
