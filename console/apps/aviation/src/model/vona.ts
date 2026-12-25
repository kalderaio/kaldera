/**
 * The Volcano Observatory Notice for Aviation in the ICAO template (PANS-MET Table A7-1): its elements, the rules
 * between them, and the text bulletin exactly as sent. The mock service and the composer's preview both render with
 * render(), so what the duty officer reads is what leaves.
 */

export const COLOUR_CODES = ["green", "yellow", "orange", "red", "unassigned"] as const;
export type ColourCode = (typeof COLOUR_CODES)[number];
/** NIL: no aviation colour code is applied to the volcano. */
export type CodeOrNil = ColourCode | "nil";

export const ACTIVITY = ["eruption_occurred", "eruption_ongoing", "heightened_unrest", "decreased_unrest", "last_va_emission", "resuspended_va", "unknown", "nil"] as const;
export type Activity = (typeof ACTIVITY)[number];

export const DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const MOVEMENTS = [...DIRECTIONS, "vertical", "obscd", "unknown", "no_cloud"] as const;
export type Movement = (typeof MOVEMENTS)[number];

export const DURATION_KINDS = ["min", "hr", "day", "ongoing_episodic", "ongoing_cons", "unknown", "nil"] as const;
export type DurationKind = (typeof DURATION_KINDS)[number];

export const CLOUD_KINDS = ["height", "unknown", "none"] as const;
export type CloudKind = (typeof CLOUD_KINDS)[number];
export const HEIGHT_UNITS = ["M", "KM", "FT"] as const;
export type HeightUnit = (typeof HEIGHT_UNITS)[number];
export const HEIGHT_REFS = ["amsl", "abv_source"] as const;
export type HeightRef = (typeof HEIGHT_REFS)[number];

export type StatusIndicator = "" | "TEST" | "EXER";

/** The elements a person writes; the service fills the time of origin, the notice number and the previous code. */
export type NoticeFields = {
  volcano: string;
  status_indicator: StatusIndicator;
  volcano_name: string;
  volcano_number: string;
  /** null: UNKNOWN. */
  lat: number | null;
  lon: number | null;
  area: string;
  /** null: UNKNOWN. Negative: below mean sea level (submarine vents). */
  source_elev_m: number | null;
  source_elev_unit: "M" | "FT";
  current_code: CodeOrNil;
  svo: string;
  activity: Activity;
  /** For LAST VA EMISSION. */
  last_emission_at: string | null;
  onset_kind: "time" | "unknown" | "nil";
  onset_at: string | null;
  duration_kind: DurationKind;
  duration_value: number | null;
  cloud_kind: CloudKind;
  /** Metres, above the reference. */
  cloud_height_m: number | null;
  cloud_unit: HeightUnit;
  cloud_ref: HeightRef;
  /** ABV: the top is hidden by meteorological cloud, so the height is a lower bound. */
  cloud_above: boolean;
  height_source: string;
  movement: Movement;
  contacts: string;
  remarks: string;
  next_kind: "conditional" | "by";
  next_at: string | null;
};

/** What the service assigns when a notice is issued. */
export type Issue = { dtg: string; number: string; previous_code: CodeOrNil };

export const LIMITS = { volcano_name: 19, area: 32, svo: 256, height_source: 32, contacts: 128, remarks: 256 } as const;

const ERUPTIVE: Activity[] = ["eruption_occurred", "eruption_ongoing", "last_va_emission", "resuspended_va"];
export const reportsEruption = (a: Activity) => ERUPTIVE.includes(a);

export const FT_PER_M = 3.28084;
export const toFeet = (m: number) => m * FT_PER_M;
export const toMetres = (ft: number) => ft / FT_PER_M;

/** 20261205/0130Z */
export function dtg(iso: string): string {
  const d = new Date(iso);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}/${p(d.getUTCHours())}${p(d.getUTCMinutes())}Z`;
}

/** Degrees and whole minutes, rounded to the nearest minute: S0732 E10027. */
export function psn(lat: number, lon: number): string {
  const part = (v: number, degW: number, pos: string, neg: string) => {
    let total = Math.round(Math.abs(v) * 60);
    const deg = Math.floor(total / 60);
    total -= deg * 60;
    return `${v < 0 ? neg : pos}${String(deg).padStart(degW, "0")}${String(total).padStart(2, "0")}`;
  };
  return `${part(lat, 2, "N", "S")} ${part(lon, 3, "E", "W")}`;
}

export function sourceElev(m: number | null, unit: "M" | "FT"): string {
  if (m === null) return "UNKNOWN";
  const v = Math.round(Math.abs(unit === "FT" ? toFeet(m) : m));
  return `${v}${unit} ${m < 0 ? "BLW MSL" : "AMSL"}`;
}

/** The cloud height in the notice's unit: metres to 100 M, feet to 1000 FT, kilometres whole. */
export function cloudValue(m: number, unit: HeightUnit): string {
  if (unit === "KM") return `${Math.max(1, Math.round(m / 1000))}KM`;
  if (unit === "FT") {
    const ft = toFeet(m);
    return `${ft >= 1000 ? Math.round(ft / 1000) * 1000 : Math.max(100, Math.round(ft / 100) * 100)}FT`;
  }
  return `${Math.max(100, Math.round(m / 100) * 100)}M`;
}

const ACT_TEXT: Record<Activity, string> = {
  eruption_occurred: "ERUPTION OCCURRED",
  eruption_ongoing: "ERUPTION ONGOING",
  heightened_unrest: "HEIGHTENED UNREST",
  decreased_unrest: "DECREASED UNREST",
  last_va_emission: "LAST VA EMISSION",
  resuspended_va: "RE-SUSPENDED VA",
  unknown: "UNKNOWN",
  nil: "NIL",
};

const NEXT_CONDITIONAL = "A NEW VONA WILL BE ISSUED IF COND CHANGE SIGNIFICANTLY OR IF THE COLOUR CODE CHANGES";

const up = (s: string) => s.trim().replace(/\s+/g, " ").toUpperCase();
const codeText = (c: CodeOrNil) => c.toUpperCase();

export function durText(f: Pick<NoticeFields, "duration_kind" | "duration_value">): string {
  const n = f.duration_value ?? 0;
  switch (f.duration_kind) {
    case "min":
      return `${n} MIN`;
    case "hr":
      return `${n} HR`;
    case "day":
      return `${n} ${n === 1 ? "DAY" : "DAYS"}`;
    case "ongoing_episodic":
      return "ONGOING EPISODIC";
    case "ongoing_cons":
      return "ONGOING CONS";
    case "unknown":
      return "UNKNOWN";
    default:
      return "NIL";
  }
}

export function cloudText(f: NoticeFields): string {
  if (f.cloud_kind === "none") return "NO VA CLD PRODUCED";
  if (f.cloud_kind === "unknown" || f.cloud_height_m === null) return "UNKNOWN";
  return `${f.cloud_above ? "ABV " : ""}${cloudValue(f.cloud_height_m, f.cloud_unit)} ${f.cloud_ref === "amsl" ? "AMSL" : "ABV SOURCE"}`;
}

export function movText(m: Movement): string {
  if (m === "no_cloud") return "NO VA CLD PRODUCED";
  return m.toUpperCase();
}

/** One line per element, heading and colon first; the STATUS line only for a test or an exercise. */
export function elements(f: NoticeFields, issue: Issue): [string, string][] {
  const rows: [string, string][] = [];
  if (f.status_indicator) rows.push(["STATUS", f.status_indicator]);
  const name = up(f.volcano_name) || "UNKNOWN";
  const named = name !== "UNKNOWN" && name !== "UNNAMED" && f.volcano_number.trim() ? `${name} ${f.volcano_number.trim()}` : name;
  rows.push(
    ["DTG", issue.dtg],
    ["VOLCANO", named],
    ["PSN", f.lat === null || f.lon === null ? "UNKNOWN" : psn(f.lat, f.lon)],
    ["AREA", up(f.area)],
    ["SOURCE ELEV", sourceElev(f.source_elev_m, f.source_elev_unit)],
    ["NOTICE NR", issue.number],
    ["CURRENT COLOUR CODE", codeText(f.current_code)],
    ["PREVIOUS COLOUR CODE", codeText(issue.previous_code)],
    ["SVO", up(f.svo)],
    ["ACT STS", f.activity === "last_va_emission" && f.last_emission_at ? `LAST VA EMISSION ${dtg(f.last_emission_at)}` : ACT_TEXT[f.activity]],
    ["ONSET", f.onset_kind === "time" && f.onset_at ? dtg(f.onset_at) : f.onset_kind === "unknown" ? "UNKNOWN" : "NIL"],
    ["DUR", durText(f)],
    ["VA CLD HGT", cloudText(f)],
    ["HGT SOURCE", f.cloud_kind === "none" ? "NO VA CLD PRODUCED" : up(f.height_source) || "UNKNOWN"],
    ["MOV", f.cloud_kind === "none" ? "NO VA CLD PRODUCED" : movText(f.movement)],
    ["CTC", up(f.contacts)],
    ["RMK", up(f.remarks) || "NIL"],
    ["NXT NOTICE", f.next_kind === "by" && f.next_at ? `WILL BE ISSUED BY ${dtg(f.next_at)}` : NEXT_CONDITIONAL],
  );
  return rows;
}

/** The text bulletin: VONA, then each element on its own line. */
export function render(f: NoticeFields, issue: Issue): string {
  return ["VONA", ...elements(f, issue).map(([h, v]) => `${h}: ${v}`)].join("\n");
}

export function subject(f: Pick<NoticeFields, "status_indicator" | "volcano_name" | "current_code">, number: string): string {
  return [f.status_indicator, "VONA", up(f.volcano_name) || "UNKNOWN", number, codeText(f.current_code)].filter(Boolean).join(" ");
}

/** The characters the AFTN (ITA-2) carries, plus brackets used for [AT] in addresses. */
const AFTN_OK = /^[A-Z0-9 \n\-?:().,'=/+[\]]*$/;
export const aftnSafe = (text: string) => AFTN_OK.test(text);
export const aftnOffending = (text: string) => [...new Set([...text].filter((c) => !AFTN_OK.test(c)))];

export type Problem = { field: keyof NoticeFields | "notice"; code: ProblemCode; level: "error" | "warning" };
export type ProblemCode =
  | "required"
  | "tooLong"
  | "numberFormat"
  | "latRange"
  | "lonRange"
  | "cloudNeedsEruption"
  | "cloudHeightMissing"
  | "cloudHeightRange"
  | "cloudBelowSummit"
  | "onsetMissing"
  | "onsetFuture"
  | "onsetNilOnlyResuspended"
  | "durationValue"
  | "durationNilNoEruption"
  | "lastEmissionMissing"
  | "nextInPast"
  | "nextMissing"
  | "redWithoutEruption"
  | "aftnChars"
  | "nilCodeOnlyWhenUnassigned";

/** The rules between the elements. Errors block issuing; warnings ask the duty officer to look again. */
export function validate(f: NoticeFields, now: number, opts: { aftn?: boolean } = {}): Problem[] {
  const out: Problem[] = [];
  const err = (field: Problem["field"], code: ProblemCode) => out.push({ field, code, level: "error" });
  const warn = (field: Problem["field"], code: ProblemCode) => out.push({ field, code, level: "warning" });
  const eruption = reportsEruption(f.activity);

  if (!f.volcano) err("volcano", "required");
  if (!f.volcano_name.trim()) err("volcano_name", "required");
  else if (f.volcano_name.trim().length > LIMITS.volcano_name) err("volcano_name", "tooLong");
  if (f.volcano_number.trim() && !/^\d{6}$/.test(f.volcano_number.trim())) err("volcano_number", "numberFormat");
  if (f.lat !== null && (f.lat < -90 || f.lat > 90)) err("lat", "latRange");
  if (f.lon !== null && (f.lon < -180 || f.lon > 180)) err("lon", "lonRange");
  if ((f.lat === null) !== (f.lon === null)) err(f.lat === null ? "lat" : "lon", "required");
  if (!f.area.trim()) err("area", "required");
  else if (f.area.trim().length > LIMITS.area) err("area", "tooLong");
  if (!f.svo.trim()) err("svo", "required");
  else if (f.svo.trim().length > LIMITS.svo) err("svo", "tooLong");
  if (!f.contacts.trim()) err("contacts", "required");
  else if (f.contacts.trim().length > LIMITS.contacts) err("contacts", "tooLong");
  if (f.remarks.trim().length > LIMITS.remarks) err("remarks", "tooLong");

  if (f.activity === "last_va_emission" && !f.last_emission_at) err("last_emission_at", "required");

  if (f.onset_kind === "time") {
    if (!f.onset_at) err("onset_at", "onsetMissing");
    else if (Date.parse(f.onset_at) > now + 60_000) err("onset_at", "onsetFuture");
  }
  if (f.activity === "resuspended_va" && f.onset_kind !== "nil") warn("onset_kind", "onsetNilOnlyResuspended");
  if (f.activity !== "resuspended_va" && eruption && f.onset_kind === "nil") err("onset_kind", "onsetMissing");

  if (["min", "hr", "day"].includes(f.duration_kind) && !(f.duration_value !== null && Number.isInteger(f.duration_value) && f.duration_value > 0 && f.duration_value < 1000))
    err("duration_value", "durationValue");
  if (!eruption && f.duration_kind !== "nil") err("duration_kind", "durationNilNoEruption");

  if (f.cloud_kind === "height") {
    if (!eruption) err("cloud_kind", "cloudNeedsEruption");
    if (f.cloud_height_m === null || !(f.cloud_height_m > 0)) err("cloud_height_m", "cloudHeightMissing");
    else if (f.cloud_height_m > 40_000) err("cloud_height_m", "cloudHeightRange");
    else if (f.cloud_ref === "amsl" && f.source_elev_m !== null && f.cloud_height_m <= f.source_elev_m) warn("cloud_height_m", "cloudBelowSummit");
    if (!f.height_source.trim()) err("height_source", "required");
  }
  if (f.height_source.trim().length > LIMITS.height_source) err("height_source", "tooLong");
  if (f.cloud_kind !== "none" && f.movement === "no_cloud") err("movement", "required");

  if (f.next_kind === "by") {
    if (!f.next_at) err("next_at", "nextMissing");
    else if (Date.parse(f.next_at) <= now) err("next_at", "nextInPast");
  }
  if (f.current_code === "red" && !eruption) warn("current_code", "redWithoutEruption");

  if (opts.aftn) {
    const free: (keyof NoticeFields)[] = ["volcano_name", "area", "svo", "height_source", "contacts", "remarks"];
    for (const k of free) if (!aftnSafe(up(String(f[k])))) warn(k, "aftnChars");
  }
  return out;
}

export const blocking = (ps: Problem[]) => ps.some((p) => p.level === "error");

/** The notice number: year in full and the volcano's sequence that year (2026/4). */
export function nextNumber(year: number, issuedThisYear: number): string {
  return `${year}/${issuedThisYear + 1}`;
}

export function emptyFields(volcano = ""): NoticeFields {
  return {
    volcano,
    status_indicator: "",
    volcano_name: "",
    volcano_number: "",
    lat: null,
    lon: null,
    area: "",
    source_elev_m: null,
    source_elev_unit: "M",
    current_code: "green",
    svo: "",
    activity: "nil",
    last_emission_at: null,
    onset_kind: "nil",
    onset_at: null,
    duration_kind: "nil",
    duration_value: null,
    cloud_kind: "none",
    cloud_height_m: null,
    cloud_unit: "M",
    cloud_ref: "amsl",
    cloud_above: false,
    height_source: "",
    movement: "no_cloud",
    contacts: "",
    remarks: "",
    next_kind: "conditional",
    next_at: null,
  };
}

/** The coupled elements put right after the activity changes: no eruption means no cloud, onset or duration. */
export function settleActivity(f: NoticeFields): NoticeFields {
  if (reportsEruption(f.activity)) {
    const next = { ...f };
    if (f.activity === "resuspended_va") next.onset_kind = "nil";
    else if (f.onset_kind === "nil") next.onset_kind = "unknown";
    if (f.duration_kind === "nil") next.duration_kind = f.activity === "eruption_ongoing" ? "ongoing_episodic" : "unknown";
    if (f.cloud_kind === "none") {
      next.cloud_kind = "unknown";
      if (f.movement === "no_cloud") next.movement = "unknown";
    }
    return next;
  }
  return { ...f, onset_kind: "nil", onset_at: null, duration_kind: "nil", duration_value: null, cloud_kind: "none", cloud_height_m: null, cloud_above: false, movement: "no_cloud", height_source: "" };
}

export const CODE_RANK: Record<CodeOrNil, number> = { nil: 0, unassigned: 0, green: 1, yellow: 2, orange: 3, red: 4 };

/**
 * The number a notice gets when issued: one past the highest of the volcano's notices that year with the same
 * indicator (tests and exercises count apart from operational notices), or past the number carried over from an
 * earlier system.
 */
export function issueNumber(
  notices: { id: string; volcano: string; number: string | null; status: string; status_indicator: string }[],
  n: { id: string; volcano: string; status_indicator: string },
  year: number,
  carriedOver = 0,
): string {
  const same = notices.filter((x) => x.id !== n.id && x.volcano === n.volcano && x.number && x.status !== "draft" && x.status_indicator === n.status_indicator && x.number.startsWith(`${year}/`));
  const highest = Math.max(n.status_indicator ? 0 : carriedOver, ...same.map((x) => Number(x.number!.split("/")[1]) || 0));
  return `${year}/${highest + 1}`;
}

/** "2026-12-05T01:30" for an <input type="datetime-local"> showing UTC, and back. */
export function toUtcInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 16);
}
export function fromUtcInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(`${v}:00Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
