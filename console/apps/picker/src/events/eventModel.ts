/** The event's origins, magnitudes and moment tensors as the views read them: kinds, the preferred ones, staleness. */
import { originKind, type CatalogEvent, type MomentTensor, type Origin } from "../api";

export const ORIGIN_KINDS = ["manual", "relocated", "absolute", "homogeneous", "other"] as const;
export type OriginKindName = (typeof ORIGIN_KINDS)[number];

/** The origin's kind as the catalogue records it, else read from its method. */
export function kindOf(o: Pick<Origin, "kind" | "method" | "evaluation_mode" | "earth_model">): OriginKindName {
  if ((ORIGIN_KINDS as readonly string[]).includes(o.kind)) return o.kind as OriginKindName;
  const k = originKind(o);
  return k === "layered" ? "absolute" : k;
}

export function preferredOriginId(e: CatalogEvent): string {
  return e.preferred_origin_id || e.origin?.id || e.origins.find((o) => o.preferred)?.id || "";
}

/** Every origin, the preferred first, then the newest first. */
export function originHistory(e: CatalogEvent): Origin[] {
  const pref = preferredOriginId(e);
  return [...e.origins].sort((a, b) => Number(b.id === pref) - Number(a.id === pref) || Date.parse(b.created_at ?? "") - Date.parse(a.created_at ?? "") || 0);
}

/** Short names for origins in figures and tables: O1 the oldest. */
export function originNames(origins: Origin[]): Map<string, string> {
  const byAge = [...origins].sort((a, b) => Date.parse(a.created_at ?? "") - Date.parse(b.created_at ?? ""));
  return new Map(byAge.map((o, i) => [o.id, `O${i + 1}`]));
}

export type MagnitudeBasis = {
  /** The analyst's magnitudes' origin, "" when they have none or it is not recorded. */
  analystOrigin: string;
  /** The analyst's magnitudes were measured on an origin that is no longer preferred. */
  analystStale: boolean;
  /** The event's preferred magnitude comes from an origin other than the preferred one. */
  preferredStale: boolean;
};

export function magnitudeBasis(e: CatalogEvent): MagnitudeBasis {
  const pref = preferredOriginId(e);
  const manual = e.magnitudes.filter((m) => m.evaluation_mode === "manual");
  const onPref = manual.some((m) => m.origin_id === pref);
  const analystOrigin = onPref ? pref : (manual.find((m) => m.origin_id)?.origin_id ?? "");
  return {
    analystOrigin,
    analystStale: !!pref && manual.length > 0 && !onPref && !!analystOrigin,
    preferredStale: !!pref && !!e.magnitude_origin_id && e.magnitude_origin_id !== pref,
  };
}

/** Moment tensors, the preferred first, then the newest. */
export function momentTensors(e: CatalogEvent): MomentTensor[] {
  const pref = e.preferred_moment_tensor_id || e.moment_tensor?.id || "";
  const list = e.moment_tensors.length ? e.moment_tensors : e.moment_tensor ? [e.moment_tensor] : [];
  return [...list].sort((a, b) => Number(b.id === pref) - Number(a.id === pref) || Date.parse(b.created_at) - Date.parse(a.created_at) || 0);
}

export function preferredMomentTensor(e: CatalogEvent): MomentTensor | null {
  return momentTensors(e)[0] ?? null;
}
