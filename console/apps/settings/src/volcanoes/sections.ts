/** The topics of a volcano's settings: which part of the document each edits, so its changes and errors can be marked. */
import type { VolcanoDoc } from "../api/volcanoSettings";
import type { settingsMessages } from "../messages";

type Key = keyof (typeof settingsMessages)["en"];

export const SECTIONS = {
  // A document of its own, so no part of the volcano's.
  hazards: { label: "hzTitle", owns: [] },
  place: { label: "secPlace", owns: ["display_name", "timezone", "stations", "waveforms", "location.summit"] },
  velocity: { label: "velocityTitle", owns: ["location.model", "location.radius_km", "location.max_depth_km", "location.vp_km_s", "location.vp_vs"] },
  detection: { label: "detectionTitle", owns: ["detector", "mlpicker"] },
  picks: { label: "pkTitle", owns: ["picks", "location.max_automatic_origins"] },
  magnitude: { label: "magnitudeTitle", owns: ["classification", "magnitude"] },
  repeating: { label: "simTitle", owns: ["similarity"] },
  moment: { label: "mtTitle", owns: ["moment_tensor"] },
  spectra: { label: "spectralTitle", owns: ["rsam", "spectral"] },
  tremor: { label: "secTremor", owns: ["asl"] },
  noise: { label: "nzTitle", owns: ["noise"] },
  alerts: { label: "alertRules", owns: ["alerts"] },
} as const satisfies Record<string, { label: Key; owns: string[] }>;
export type SectionId = keyof typeof SECTIONS;

export const GROUPS: { label: Key; items: SectionId[] }[] = [
  { label: "groupVolcano", items: ["place", "hazards", "velocity"] },
  { label: "groupEvents", items: ["detection", "picks", "magnitude", "repeating", "moment"] },
  { label: "groupSignals", items: ["spectra", "tremor", "noise"] },
  { label: "groupAlerts", items: ["alerts"] },
];

const at = (d: VolcanoDoc, path: string): unknown => path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], d);

export function countChanges(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a && b && typeof a === "object" && typeof b === "object") {
    let n = 0;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) n += countChanges((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
    return n;
  }
  return 1;
}

export const changed = (id: SectionId, saved: VolcanoDoc, d: VolcanoDoc) => (SECTIONS[id].owns as readonly string[]).some((p) => countChanges(at(saved, p), at(d, p)) > 0);
export const broken = (id: SectionId, invalid: string[]) => invalid.some((f) => (SECTIONS[id].owns as readonly string[]).some((p) => f === p || f.startsWith(`${p}.`)));

/** Whether every application of the topic is switched off. Undefined for a topic that has no switch. */
export function off(id: SectionId, d: VolcanoDoc): boolean | undefined {
  const on = (...keys: string[]) => !keys.some((k) => at(d, `${k}.enabled`));
  switch (id) {
    case "detection": return on("detector", "mlpicker");
    case "spectra": return on("rsam", "spectral");
    case "repeating": return on("similarity");
    case "moment": return on("moment_tensor");
    case "tremor": return on("asl", "asl.dr");
    case "noise": return on("noise");
    default: return undefined;
  }
}
