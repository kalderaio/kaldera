import { useT } from "@openkaldera/app-sdk";
import { Field, Input, PointPicker, type LonLat } from "@openkaldera/ui";
import { settingsMessages } from "../messages";
import { parseNumber, type PositionProblem } from "./model";

export type Position = { lat: string; lon: string; elevation: string };

/** A place on the map and its exact coordinates: either sets the other. */
export function PositionFields({ value, onChange, problems, mapLabel, near }: {
  value: Position;
  onChange: (p: Partial<Position>) => void;
  problems: Partial<Record<keyof Position, PositionProblem>>;
  mapLabel: string;
  near?: LonLat & { name: string };
}) {
  const t = useT(settingsMessages);
  const lat = parseNumber(value.lat);
  const lon = parseNumber(value.lon);
  const error = (k: keyof Position) => (value[k] && problems[k] ? t(problems[k]) : null);
  return (
    <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
      <PointPicker label={mapLabel} near={near} value={!problems.lat && !problems.lon ? { lat, lon } : null} onChange={(p) => onChange({ lat: String(p.lat), lon: String(p.lon) })} />
      <div className="flex flex-col gap-4">
        <Field label={t("setupLat")} hint={t("setupLatHint")} error={error("lat")}>
          <Input inputMode="decimal" value={value.lat} invalid={!!error("lat")} onChange={(e) => onChange({ lat: e.target.value })} />
        </Field>
        <Field label={t("setupLon")} hint={t("setupLonHint")} error={error("lon")}>
          <Input inputMode="decimal" value={value.lon} invalid={!!error("lon")} onChange={(e) => onChange({ lon: e.target.value })} />
        </Field>
        <Field label={t("setupElevation")} hint={t("setupElevationHint")} error={error("elevation")}>
          <Input inputMode="decimal" value={value.elevation} invalid={!!error("elevation")} onChange={(e) => onChange({ elevation: e.target.value })} />
        </Field>
      </div>
    </div>
  );
}
