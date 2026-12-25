/** The picker's time zone choices: the volcano's zone, UTC, and the browser's own zone when it differs. */
import { zoneLabel } from "@openkaldera/wavecharts";
import type { ZoneChoice } from "../shared/util";
import { browserZone } from "./settings";

export type ZoneOption = { choice: ZoneChoice; zone: string; label: string };

/** The distinct zones to offer, in order; a choice whose zone equals an earlier one is left out. */
export function zoneOptions(volcanoZone: string | null): ZoneOption[] {
  const out: ZoneOption[] = [];
  const add = (choice: ZoneChoice, zone: string) => {
    if (!out.some((o) => sameZone(o.zone, zone))) out.push({ choice, zone, label: zoneLabel(zone) });
  };
  if (volcanoZone) add("volcano", volcanoZone);
  add("utc", "UTC");
  add("local", browserZone);
  return out;
}

/** The zone for a choice; a choice that is not offered (e.g. local equal to UTC) falls back to the first. */
export function resolveZone(choice: ZoneChoice, volcanoZone: string | null): ZoneOption {
  const opts = zoneOptions(volcanoZone);
  return opts.find((o) => o.choice === choice) ?? opts[0]!;
}

function sameZone(a: string, b: string): boolean {
  if (a === b) return true;
  // Two names for one clock (Etc/UTC and UTC, or two zones with the same offset now and in six months).
  const at = [Date.now(), Date.now() + 182 * 86_400_000];
  return at.every((t) => offset(a, t) === offset(b, t));
}

function offset(zone: string, t: number): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(t).find((p) => p.type === "timeZoneName")?.value ?? zone;
  } catch {
    return zone;
  }
}
