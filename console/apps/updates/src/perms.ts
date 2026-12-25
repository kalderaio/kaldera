import { resourceName, usePermissions } from "@openkaldera/sdk";
import { NO_VOLCANO } from "@openkaldera/registry";

/** Fleet stations carry no volcano; a station's authorization object does not depend on it. */
export const fleetStation = (id: string) => resourceName("station", NO_VOLCANO, id);

/** Whether the caller may change which programs each station runs, asked in one batch. */
export function useAssignable(ids: readonly string[]): { can: (id: string) => boolean; any: boolean; reason: string | undefined } {
  const perms = usePermissions(ids.map(fleetStation), ["fleet.assignments.update"]);
  const can = (id: string) => perms.can("fleet.assignments.update", fleetStation(id) ?? "");
  const any = ids.some(can);
  return { can, any, reason: any ? undefined : perms.reason("fleet.assignments.update") };
}
