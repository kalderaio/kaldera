/** The console's time zone choices as the picker's status bar offers them, for the volcano it shows. */
import { zoneLabel, zoneOf, ZONE_CHOICES, type ZoneChoice } from "@openkaldera/app-sdk";

export type ZoneOption = { choice: ZoneChoice; zone: string; label: string };

export const zoneOptions = (volcanoZone: string | null): ZoneOption[] =>
  ZONE_CHOICES.map((choice) => {
    const zone = zoneOf(choice, volcanoZone);
    return { choice, zone, label: zoneLabel(zone) };
  });
