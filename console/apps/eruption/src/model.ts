/** The page's rules, free of React: which stations count, what needs someone, and what happened. */
import { formatNumber } from "@openkaldera/app-sdk";
import type { NetworkDocument, Site } from "@openkaldera/registry";
import { hasGeo } from "@openkaldera/registry";
import { ALERT_LEVELS } from "@openkaldera/registry/volcanoes";
import { toChannel, type StationState, type StreamInfo } from "@openkaldera/sdk";
import type { Alarm, AviationState, Broadcast, Entry, Eruption, Eruptions, Level, Levels, Note, Notice, Observation, Rota } from "./api";
import type { MsgKey, T } from "./messages";

export const HOUR = 3_600_000;
export const WINDOW = 6 * HOUR;

// Times

export function clock(iso: string | number, tz: string, now: number, format: (d: string | number, o: Intl.DateTimeFormatOptions) => string): string {
  const time = format(iso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz });
  const day = (t: string | number) => format(t, { year: "numeric", month: "2-digit", day: "2-digit", timeZone: tz });
  return day(iso) === day(now) ? time : `${format(iso, { day: "numeric", month: "short", timeZone: tz })} ${time}`;
}

const parts = new Map<string, Intl.DateTimeFormat>();
function wall(ms: number, tz: string): number {
  let f = parts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    parts.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second);
}

/** A moment as a datetime-local value in the volcano's zone, and back. */
export const toInput = (iso: string, tz: string): string => new Date(wall(Date.parse(iso), tz)).toISOString().slice(0, 16);
export function fromInput(v: string, tz: string): string | null {
  const want = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) ? Date.parse(`${v}:00Z`) : NaN;
  if (Number.isNaN(want)) return null;
  let t = want;
  for (let i = 0; i < 2; i++) t += want - wall(t, tz);
  return new Date(t).toISOString();
}

// Stations

export type Station = { site: Site; key: string; code: string; km: number | null; state: StationState | null };

function km(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** The volcano's stations in use, nearest to the summit first. */
export function stationsOf(doc: NetworkDocument | undefined, volcano: string, states: Map<string, StationState> | null): Station[] {
  if (!doc) return [];
  const at = doc.volcanoes.find((v) => v.id === volcano)?.placement;
  return doc.sites
    .filter((s) => s.kind === "station" && !s.planned_only && !s.retired_at && s.monitors.includes(volcano))
    .map((site) => ({
      site,
      key: `${site.network_code}.${site.code}`,
      code: site.code,
      km: at && hasGeo(at) && hasGeo(site.placement) ? km(at, site.placement) : null,
      state: states?.get(`${site.network_code}.${site.code}`) ?? null,
    }))
    .sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity) || a.key.localeCompare(b.key));
}

export const sending = (s: Station) => s.state?.status === "ok" || s.state?.status === "late";

/**
 * The nearest stations worth drawing: those sending come first, so a dead one near the summit gives its place to the
 * next. When health cannot be read, the nearest are tried as they are.
 */
export function pick<S extends StreamInfo>(stations: Station[], streams: S[], match: (s: S) => boolean, healthKnown: boolean, count: number): { station: Station; stream: S }[] {
  const by = new Map<string, S>();
  for (const s of streams) {
    const k = `${s.network}.${s.station}`;
    if (match(s) && (!by.has(k) || (by.get(k)!.sample_rate ?? 0) < (s.sample_rate ?? 0))) by.set(k, s);
  }
  return stations
    .filter((s) => by.has(s.key) && (!healthKnown || sending(s)))
    .slice(0, count)
    .map((station) => ({ station, stream: by.get(station.key)! }));
}

export const isVertical = (s: StreamInfo) => {
  const c = toChannel(s);
  return c.group === "seismic" && c.component === "Z";
};
export const isRsam = (s: StreamInfo) => s.location === "RS" && s.channel === "UXZ";

/** Whether an alarm concerns this volcano: its own, its stations', or the platform's. Another volcano's is left out. */
export function concerns(a: Alarm, volcano: string, doc: NetworkDocument | undefined): boolean {
  const { kind, id } = a.subject;
  if (kind === "volcano") return id === volcano;
  if (kind === "station" || kind === "stream") {
    const site = doc?.sites.find((s) => s.kind === "station" && !!s.code && (id === s.id || id === s.code || id === `${s.network_code}.${s.code}` || id.startsWith(`FDSN:${s.network_code}_${s.code}_`)));
    return !site || site.monitors.length === 0 || site.monitors.includes(volcano);
  }
  return true;
}

// People

export function namesFrom(rota: Rota | undefined): (email: string) => string {
  const names = new Map((rota?.teams ?? []).flatMap((t) => t.members.map((m) => [m.email.toLowerCase(), m.display_name] as const)));
  return (email) => names.get(email.toLowerCase()) || email.split("@")[0] || email;
}

// Plume

export type Plume = { at: string; height: number; direction: string };

/** Heights above the summit, oldest first, from aviation observations and the logbook. One above sea level needs the summit's elevation. */
export function plumes(observations: Observation[], entries: Entry[], summitM: number | null): Plume[] {
  const out: Plume[] = [];
  for (const o of observations) {
    const height = o.height_m === null ? null : o.height_ref === "abv_source" ? o.height_m : summitM === null ? null : o.height_m - summitM;
    if (height !== null && height > 0) out.push({ at: o.observed_at, height: Math.round(height), direction: o.direction });
  }
  for (const e of entries) if (e.plume?.observed && e.plume.height_m) out.push({ at: e.observed_at, height: Math.round(e.plume.height_m), direction: e.plume.drift });
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const directionKey = (d: string): MsgKey | null => (DIRECTIONS.includes(d) ? (`dir_${d}` as MsgKey) : null);

const COLOURS = ["unassigned", "green", "yellow", "orange", "red"];
export const colourText = (t: T, c: string) => (COLOURS.includes(c) ? t(`colour_${c}` as MsgKey) : c);

// RSAM

/** The last ten minutes against the half hour before them; a tenth either way is a change. */
export function trend(points: { t: number; v: number }[]): "rising" | "falling" | "steady" {
  const end = points.at(-1)?.t ?? 0;
  const mean = (from: number, to: number) => {
    const xs = points.filter((p) => p.t > end - from && p.t <= end - to);
    return xs.length ? xs.reduce((a, p) => a + p.v, 0) / xs.length : null;
  };
  const now = mean(HOUR / 6, 0);
  const before = mean((HOUR * 2) / 3, HOUR / 6);
  if (now === null || !before) return "steady";
  return now > before * 1.1 ? "rising" : now < before * 0.9 ? "falling" : "steady";
}

// What needs someone now

export type Need =
  | { kind: "alarm"; id: string; alarm: Alarm }
  | { kind: "notice"; id: string; why: "overdue" | "soon" | "none"; at: string | null; open: string | null }
  | { kind: "level"; id: string };

const SEVERITY = ["critical", "high", "medium", "low"];
export const ALARMS_SHOWN = 3;

export function needs(i: { alarms: Alarm[]; aviation: AviationState | undefined; current: Eruption | null; lastReview: string | null | undefined }): { items: Need[]; moreAlarms: number } {
  const waiting = i.alarms
    .filter((a) => a.state === "raised" && !a.shelved)
    .sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity) || a.raised_at.localeCompare(b.raised_at));
  const items: Need[] = waiting.slice(0, ALARMS_SHOWN).map((alarm) => ({ kind: "alarm", id: alarm.id, alarm }));
  const began = i.current ? Date.parse(i.current.began_at) : null;
  if (i.aviation) {
    const { due, last_notice, open } = i.aviation;
    const none = began !== null && (!last_notice || Date.parse(last_notice.sent_at) < began);
    if (none || due.state === "overdue" || due.state === "soon")
      items.push({ kind: "notice", id: "notice", why: none ? "none" : due.state === "overdue" ? "overdue" : "soon", at: due.due_at, open: open?.id ?? null });
  }
  // lastReview is undefined while it is not known: then the page does not claim that nobody reviewed the level.
  if (began !== null && i.lastReview !== undefined && (i.lastReview === null || Date.parse(i.lastReview) < began)) items.push({ kind: "level", id: "level" });
  return { items, moreAlarms: Math.max(0, waiting.length - ALARMS_SHOWN) };
}

// What happened

export type Kind = "seen" | "alarm" | "sent" | "decision" | "detected";
export type Happening = { id: string; at: string; kind: Kind; text: string; who: string };

export type HappeningInput = {
  record?: Eruptions;
  notes?: Note[];
  levels?: Levels;
  alarms?: Alarm[];
  notices?: Notice[];
  observations?: Observation[];
  broadcasts?: Broadcast[];
  entries?: Entry[];
};

/** Alarms from the instruments' own analysis are detections; the rest are about the platform. */
const DETECTORS = new Set(["events", "criteria", "similarity", "gas", "twin", "lahar", "signal"]);

const levelName = (l: Level) => `${ALERT_LEVELS[l].numeral} ${ALERT_LEVELS[l].name}`;

export function happenings(t: T, i: HappeningInput, since: number, nameOf: (email: string) => string, summitM: number | null): Happening[] {
  const out: Happening[] = [];
  const add = (id: string, at: string | null | undefined, kind: Kind, text: string, who = "") => {
    if (at && Date.parse(at) >= since) out.push({ id, at, kind, text, who });
  };
  for (const e of i.record?.eruptions ?? []) {
    const taken = e.status === "withdrawn";
    if (!taken) {
      add(`${e.id}/began`, e.began_at, "decision", e.transitions[0]?.comment ? t("evBeganNote", { note: e.transitions[0].comment }) : t("evBegan"), nameOf(e.began_by));
      add(`${e.id}/ended`, e.ended_at, "decision", t("evEnded"), nameOf(e.ended_by));
    }
    e.transitions.forEach((s, n) => {
      const id = `${e.id}/${n}`;
      if (s.transition === "declare" && taken) add(id, s.at, "decision", t("evDeclaredWrong"), nameOf(s.actor));
      if (s.transition === "correct") add(id, s.at, "decision", t("evCorrected"), nameOf(s.actor));
      if (s.transition === "resume") add(id, s.at, "decision", t("evResumed"), nameOf(s.actor));
      if (s.transition === "withdraw") add(id, s.at, "decision", t("evWithdrawn", { reason: s.comment }), nameOf(s.actor));
    });
  }
  for (const n of i.notes ?? []) add(n.id, n.at, n.kind === "seen" ? "seen" : "decision", n.text, nameOf(n.author));
  for (const l of i.levels?.history ?? []) {
    const to = levelName(l.level);
    const text = !l.previous ? t("evLevelSet", { to }) : t(ALERT_LEVELS[l.level].rank > ALERT_LEVELS[l.previous].rank ? "evLevelUp" : "evLevelDown", { from: levelName(l.previous), to });
    add(`level/${l.id}`, l.at, "decision", text, nameOf(l.by));
  }
  for (const a of i.alarms ?? []) {
    const state = a.state === "raised" ? t("alarmRaised") : a.state === "acknowledged" ? t("alarmAcknowledged", { who: nameOf(a.acknowledged_by) }) : t("alarmClosed");
    add(a.id, a.raised_at, DETECTORS.has(a.source) ? "detected" : "alarm", a.title, state);
  }
  // A notice also goes out through Broadcast: that copy is the same event.
  const copies = new Set((i.notices ?? []).map((n) => n.broadcast_id).filter(Boolean));
  for (const n of i.notices ?? []) add(n.id, n.sent_at, "sent", t("evNotice", { number: n.number, colour: colourText(t, n.current_code) }), nameOf(n.sent_by));
  for (const b of i.broadcasts ?? []) if (!copies.has(b.id)) add(b.id, b.sent_at, "sent", t("evBroadcast", { title: b.title, count: b.recipient_count }), nameOf(b.sent_by));

  const plumeText = (m: number, direction: string) => {
    const d = directionKey(direction);
    const height = formatNumber(m);
    return d ? t("evPlumeDrift", { height, direction: t(d) }) : t("evPlume", { height });
  };
  for (const o of i.observations ?? []) {
    const p = plumes([o], [], summitM)[0];
    add(o.id, o.observed_at, "seen", p ? plumeText(p.height, p.direction) : t("evPlumeSeen"), nameOf(o.created_by));
  }
  for (const e of i.entries ?? []) {
    const words: string[] = [];
    if (e.plume?.observed) words.push(e.plume.height_m ? plumeText(Math.round(e.plume.height_m), e.plume.drift) : t("evPlumeSeen"));
    for (const a of e.activity) {
      const d = directionKey(a.direction);
      if (d && ["avalanche", "rockfall", "pyroclastic_flow"].includes(a.kind)) words.push(t(`act_${a.kind}` as MsgKey, { direction: t(d) }));
    }
    for (const s of e.sounds) if (["rumble", "booming", "explosion", "roar"].includes(s)) words.push(t(`snd_${s}` as MsgKey));
    if (e.notes) words.push(e.notes);
    add(e.id, e.observed_at, "seen", words.join(". ") || t("evObservation"), nameOf(e.created_by));
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
}

/** From when the list starts: a day back, or a little before the eruption began, to the nearest ten minutes so that the address of each request stays the same. */
export function listStart(now: number, current: Eruption | null): number {
  const day = now - 24 * HOUR;
  const began = current ? Date.parse(current.began_at) - WINDOW : day;
  const step = HOUR / 6;
  return Math.floor(Math.max(now - 14 * 24 * HOUR, Math.min(day, began)) / step) * step;
}
