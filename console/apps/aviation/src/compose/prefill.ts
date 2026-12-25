/** A new notice's first draft, from the registry, the settings and what the volcano's last notice said. */
import type { RegistryVolcano } from "../api/platform";
import type { Observation, Settings, VolcanoState } from "../api/schemas";
import { emptyFields, type HeightUnit, type Movement, type NoticeFields } from "../model/vona";

/** The registry's identity of the volcano: name, number, position, area and summit. */
export function fromRegistry(f: NoticeFields, v: RegistryVolcano): NoticeFields {
  return {
    ...f,
    volcano: v.id,
    volcano_name: v.display_name.toUpperCase().slice(0, 19),
    volcano_number: /^\d{6}$/.test(v.gvp_number) ? v.gvp_number : "",
    lat: v.lat,
    lon: v.lon,
    area: (v.country || "").toUpperCase(),
    source_elev_m: v.elevation_m,
  };
}

export function prefill(v: RegistryVolcano | undefined, settings: Settings | undefined, state: VolcanoState | null): NoticeFields {
  let f = emptyFields(v?.id ?? "");
  if (v) f = fromRegistry(f, v);
  if (settings) f = { ...f, svo: settings.svo, contacts: settings.contacts, cloud_unit: settings.cloud_unit, source_elev_unit: settings.elev_unit };
  if (state?.colour_code && state.colour_code !== "unassigned") f.current_code = state.colour_code;
  return f;
}

const OBS_SOURCE_TEXT: Record<Observation["source"], string> = { visual: "GND OBSERVER", camera: "WEBCAM", pilot: "AIREP", satellite: "SATELLITE", radar: "RADAR", other: "OTHER" };

/** An observation's height, direction and source written into the cloud elements. */
export function fromObservation(f: NoticeFields, o: Observation, unit: HeightUnit): NoticeFields {
  if (o.height_m === null) return f;
  const mov: Movement = o.direction === "vertical" ? "vertical" : o.direction === "unknown" ? "unknown" : o.direction;
  return { ...f, cloud_kind: "height", cloud_height_m: o.height_m, cloud_ref: o.height_ref, cloud_above: o.top_obscured, cloud_unit: unit, height_source: OBS_SOURCE_TEXT[o.source], movement: o.top_obscured && mov === "unknown" ? "obscd" : mov };
}
