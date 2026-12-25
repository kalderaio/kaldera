import type { ReactNode } from "react";
import { VolcanoMissing } from "@openkaldera/registry";
import { ApiError } from "@openkaldera/sdk";
import { useStations, useVolcanoId } from "../api/client";
import { useDT } from "./frame";

/** The page, or a plain notice when the service has no geodetic network for the chosen volcano. */
export function HasNetwork({ children }: { children: ReactNode }) {
  const t = useDT();
  const volcano = useVolcanoId();
  const { error } = useStations();
  if (volcano && error instanceof ApiError && error.status === 404) return <VolcanoMissing volcano={volcano} app={t("appName")} headingLevel={1} />;
  return children;
}
