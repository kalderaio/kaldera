/** Origin methods: what kind of location an origin is, and which one each view draws. */
import type { Volcano } from "./types";

/** manual: an analyst's; relocated: relative relocation; layered: absolute in a layered model; homogeneous: a uniform half-space. */
export type OriginKind = "manual" | "relocated" | "layered" | "homogeneous" | "other";

export type OriginView = "preferred" | "absolute" | "relocated" | "compare";

export const ORIGIN_VIEWS: OriginView[] = ["preferred", "absolute", "relocated", "compare"];

export function originView(v: string | null): OriginView {
  return (ORIGIN_VIEWS as string[]).includes(v ?? "") ? (v as OriginView) : "preferred";
}

type MethodOf = { method: string; evaluation_mode?: string; earth_model?: string };

const RELOCATORS = /^(growclust|hypodd|tomodd)\b/i;
const LAYERED = /^(nonlinloc|nll|hypoinverse|hypo71|hypocenter)\b/i;

export function originKind(o: MethodOf): OriginKind {
  if (o.evaluation_mode === "manual") return "manual";
  if (RELOCATORS.test(o.method)) return "relocated";
  if (LAYERED.test(o.method)) return "layered";
  if (/homogeneous|half-?space/i.test(o.method)) return "homogeneous";
  return "other";
}

export function isRelocated(o: MethodOf): boolean {
  return originKind(o) === "relocated";
}

/** The velocity model's name: the origin's own, else the middle of a `<program>-<model>-v<n>` method. */
export function originModel(o: MethodOf): string {
  if (o.earth_model) return o.earth_model;
  const m = /^(?:nonlinloc|nll|growclust|hypodd|tomodd)-(.+)-v\d+$/i.exec(o.method);
  return m?.[1] ?? "";
}

export const DEFAULT_PREFERENCE = ["manual", "relocated", "absolute", "homogeneous"];

const PREFERENCE_KIND: Record<string, OriginKind> = { manual: "manual", relocated: "relocated", absolute: "layered", layered: "layered", nonlinloc: "layered", homogeneous: "homogeneous", grid: "homogeneous" };

export function preferenceOf(v: Volcano | null | undefined): string[] {
  const p = v?.location?.preference;
  return p?.length ? p : DEFAULT_PREFERENCE;
}

/** Rank of a kind under a preference order; an analyst's origin always comes first, unlisted kinds last. */
function rank(kind: OriginKind, preference: string[]): number {
  if (kind === "manual") return -1;
  const i = preference.findIndex((p) => PREFERENCE_KIND[p.toLowerCase()] === kind);
  return i < 0 ? preference.length : i;
}

type Ranked = MethodOf & { created_at?: string | null; preferred?: boolean | null };

/** Best first: by the preference order, then the newest. */
export function rankOrigins<T extends Ranked>(origins: T[], preference: string[] = DEFAULT_PREFERENCE): T[] {
  return [...origins].sort((a, b) => rank(originKind(a), preference) - rank(originKind(b), preference) || Date.parse(b.created_at ?? "") - Date.parse(a.created_at ?? "") || 0);
}

/** The origin a view draws for one event, or null when the event has none of that kind. */
export function chooseOrigin<T extends Ranked>(origins: T[], view: Exclude<OriginView, "compare">, preference: string[] = DEFAULT_PREFERENCE): T | null {
  if (view === "preferred") return origins.find((o) => o.preferred === true) ?? rankOrigins(origins, preference)[0] ?? null;
  const pool = origins.filter((o) => isRelocated(o) === (view === "relocated"));
  return rankOrigins(pool, preference)[0] ?? null;
}

function byEvent<T extends { id: string }>(rows: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const list = m.get(r.id);
    if (list) list.push(r);
    else m.set(r.id, [r]);
  }
  return m;
}

/** One row per event for a view, from rows that may hold several origins of each event. */
export function selectOrigins<T extends Ranked & { id: string }>(rows: T[], view: Exclude<OriginView, "compare">, preference: string[] = DEFAULT_PREFERENCE): T[] {
  const out: T[] = [];
  for (const list of byEvent(rows).values()) {
    const o = chooseOrigin(list, view, preference);
    if (o) out.push(o);
  }
  return out;
}

export type OriginPair<T> = { id: string; absolute: T; relocated: T | null };

/** Each event's best absolute origin with its relocated one, if it has been relocated. */
export function pairOrigins<T extends Ranked & { id: string }>(rows: T[], preference: string[] = DEFAULT_PREFERENCE): OriginPair<T>[] {
  const out: OriginPair<T>[] = [];
  for (const [id, list] of byEvent(rows)) {
    const absolute = chooseOrigin(list, "absolute", preference);
    if (absolute) out.push({ id, absolute, relocated: chooseOrigin(list, "relocated", preference) });
  }
  return out;
}

/** The middle value, or null for none. */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
