import { useLayoutEffect } from "react";
import { browserZone, setZoneContext } from "@openkaldera/i18n";
import { useVolcanoZones } from "@openkaldera/registry/volcanoes";

/** Tells the console's clock which volcano the open page is about, and the office's zone for the other pages. */
export function usePageZone(volcano: string | null, office: string | null, enabled: boolean): void {
  const zones = useVolcanoZones(enabled);
  const own = (volcano && zones?.get(volcano)) || null;
  useLayoutEffect(() => {
    setZoneContext({ volcano: own, ...(office === null ? {} : { office: office || browserZone() }) });
  }, [own, office]);
}
