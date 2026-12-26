import { wallTime } from "@openkaldera/i18n";
/**
 * The work log of a place: records of work done there (maintenance, visits, notes), told apart from
 * the system's change history. Entries are never edited; a mistake is corrected by a newer record or withdrawn,
 * and the original is kept and shown as replaced.
 */
import type { Attachment } from "../gallery/media";
import type { NetworkDocument } from "../schema";

export type Entry = NetworkDocument["events"][number];
export const WORK_KINDS = ["maintenance", "visit", "note"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
export const isWork = (e: Entry) => (WORK_KINDS as readonly string[]).includes(e.kind);

export type Concern = { id: string; label: string; group: "instrument" | "asset" | "room" };

/** What a work record at a place can be about: its instruments, its rooms, and equipment there or in its rooms. */
export function concernOptions(doc: NetworkDocument, siteId: string): Concern[] {
  const rooms = doc.sites.filter((s) => s.kind === "room" && s.parent_id === siteId);
  const within = new Set([siteId, ...rooms.map((r) => r.id)]);
  return [
    ...doc.instruments.filter((i) => i.site_id === siteId).map((i): Concern => ({ id: i.id, label: `${i.model} · ${i.serial}`, group: "instrument" })),
    ...doc.assets.filter((a) => a.site_id && within.has(a.site_id)).map((a): Concern => ({ id: a.id, label: `${a.asset_tag} · ${a.model}`, group: "asset" })),
    ...rooms.map((r): Concern => ({ id: r.id, label: r.display_name, group: "room" })),
  ];
}

export type WorkRecord = {
  entry: Entry;
  /** When the work was done: performed_at, or when it was written. */
  when: string;
  /** The newer record that corrects this one, if any. */
  correctedBy: Entry | null;
  /** The withdrawal of this record, if it was a mistake. */
  withdrawnBy: Entry | null;
  /** The record this one corrects, if any. */
  corrects: Entry | null;
  /** What the work was on, when not the object whose log this is. */
  concern: Concern | null;
  /** Where the work was done, in an asset's log (id "" when the asset was at no place); null in a place's log. */
  place: { id: string; label: string } | null;
  files: Attachment[];
};

/** A place and its rooms. */
function withinPlace(doc: NetworkDocument, siteId: string): Set<string> {
  return new Set([siteId, ...doc.sites.filter((s) => s.kind === "room" && s.parent_id === siteId).map((r) => r.id)]);
}

/** "Server room · Kantor Utama" for a room, the name otherwise. */
function placeLabel(doc: NetworkDocument, id: string): string {
  const s = doc.sites.find((x) => x.id === id);
  if (!s) return id;
  if (s.kind === "room") {
    const p = doc.sites.find((x) => x.id === s.parent_id);
    return p ? `${s.display_name} · ${p.display_name}` : s.display_name;
  }
  return s.kind === "station" && s.code ? `${s.code} · ${s.display_name}` : s.display_name;
}

/**
 * The work log of a place or an asset, newest work first. The same records appear on both:
 * - a place's log has its own records, and records written on equipment while it was there or in its rooms;
 * - an asset's log has its own records, and records at any place that name it, each with where it was done.
 * Each record carries its correction, withdrawal, subject and files.
 */
export function workRecords(doc: NetworkDocument, objectType: string, objectId: string): WorkRecord[] {
  const within = objectType === "site" ? withinPlace(doc, objectId) : new Set<string>();
  const mine = doc.events.filter((e) =>
    objectType === "site"
      ? (e.object_type === "site" && e.object_id === objectId) || (e.object_type === "asset" && !!e.site_id && within.has(e.site_id))
      : (e.object_type === objectType && e.object_id === objectId) || (objectType === "asset" && e.object_type === "site" && e.concerns === objectId),
  );
  const byId = new Map(doc.events.map((e) => [e.id, e]));
  const replacing = new Map<string, Entry>();
  for (const e of doc.events) if (e.corrects) replacing.set(e.corrects, e);
  const concerns = new Map(concernOptions(doc, objectId).map((c) => [c.id, c]));
  const assets = new Map(doc.assets.map((a) => [a.id, a]));
  const files = new Map(doc.attachments.map((a) => [a.id, a]));
  const concernOf = (e: Entry): Concern | null => {
    if (objectType === "site" && e.object_type === "asset") {
      const a = assets.get(e.object_id);
      return { id: e.object_id, label: a ? `${a.asset_tag} · ${a.model}` : e.object_id, group: "asset" };
    }
    if (objectType === "site" && e.concerns) return concerns.get(e.concerns) ?? { id: e.concerns, label: e.concerns, group: "asset" };
    return null;
  };
  const placeOf = (e: Entry) => {
    if (objectType !== "asset") return null;
    const id = e.object_type === "site" ? e.object_id : e.site_id;
    // An empty id: the work was done while the asset was at no place (in stock, at a supplier).
    return id ? { id, label: placeLabel(doc, id) } : { id: "", label: "" };
  };
  return mine
    .filter(isWork)
    .map((e) => {
      const next = replacing.get(e.id) ?? null;
      return {
        entry: e,
        when: e.performed_at || e.at,
        correctedBy: next && next.kind !== "withdrawn" ? next : null,
        withdrawnBy: next && next.kind === "withdrawn" ? next : null,
        corrects: e.corrects ? byId.get(e.corrects) ?? null : null,
        concern: concernOf(e),
        place: placeOf(e),
        files: e.attachment_ids.map((id) => files.get(id)).filter((a): a is Attachment => a !== undefined),
      };
    })
    .sort((a, b) => b.when.localeCompare(a.when) || b.entry.at.localeCompare(a.entry.at));
}

/** A change of an asset's state, shown on its timeline between work records. */
export type Milestone = { id: string; when: string; to: string; place: { id: string; label: string } | null; note: string };

/** An asset's state changes, newest first: "→ installed" at a place, "→ in_repair" and so on. */
export function assetMilestones(doc: NetworkDocument, assetId: string): Milestone[] {
  return doc.events
    .filter((e) => e.object_type === "asset" && e.object_id === assetId && (e.kind === "transition" || e.kind === "created"))
    .map((e) => ({
      id: e.id,
      when: e.at,
      to: e.kind === "created" ? "created" : /→\s*(\S+)\s*$/.exec(e.summary)?.[1] ?? "",
      place: e.site_id ? { id: e.site_id, label: placeLabel(doc, e.site_id) } : null,
      note: e.kind === "created" ? e.summary : e.detail,
    }))
    .reverse();
}

const dayOf = (iso: string) => wallTime(Date.parse(iso)).slice(0, 10);

/** Records and milestones on one timeline, grouped by day (in the display time zone), newest first. */
export type TimelineItem = { type: "record"; r: WorkRecord } | { type: "milestone"; m: Milestone };
export function timeline(records: WorkRecord[], milestones: Milestone[]): { day: string; items: TimelineItem[] }[] {
  const items: TimelineItem[] = [
    ...records.map((r): TimelineItem => ({ type: "record", r })),
    ...milestones.map((m): TimelineItem => ({ type: "milestone", m })),
  ];
  const when = (i: TimelineItem) => (i.type === "record" ? i.r.when : i.m.when);
  items.sort((a, b) => when(b).localeCompare(when(a)));
  const out: { day: string; items: TimelineItem[] }[] = [];
  for (const i of items) {
    const day = dayOf(when(i));
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(i);
    else out.push({ day, items: [i] });
  }
  return out;
}

/** Whether a record still stands: not corrected and not withdrawn. */
export const isCurrent = (r: WorkRecord) => !r.correctedBy && !r.withdrawnBy;

export type WorkFilter = { kind: "" | WorkKind; concern: string; showReplaced: boolean };

export function filterRecords(records: WorkRecord[], f: WorkFilter): WorkRecord[] {
  return records.filter(
    (r) =>
      (f.showReplaced || isCurrent(r)) &&
      (!f.kind || r.entry.kind === f.kind) &&
      (!f.concern || (f.concern === "place" ? !r.entry.concerns : r.entry.concerns === f.concern)),
  );
}

/** Records grouped by the day the work was done, in the display time zone, in order. */
export function byDay(records: WorkRecord[]): { day: string; records: WorkRecord[] }[] {
  const out: { day: string; records: WorkRecord[] }[] = [];
  for (const r of records) {
    const day = dayOf(r.when);
    const last = out[out.length - 1];
    if (last && last.day === day) last.records.push(r);
    else out.push({ day, records: [r] });
  }
  return out;
}

/** The system's changes to an object (created, updated, files, lifecycle) and withdrawals, newest first. */
export function changeHistory(doc: NetworkDocument, objectType: string, objectId: string): Entry[] {
  return doc.events.filter((e) => e.object_type === objectType && e.object_id === objectId && !isWork(e)).slice().reverse();
}

/**
 * Every version of a record, oldest first: the record it corrects, and so on back to the first, then the records
 * that corrected it since. A withdrawal ends the chain and is not a version.
 */
export function versionsOf(records: WorkRecord[], id: string): WorkRecord[] {
  const byId = new Map(records.map((r) => [r.entry.id, r]));
  let first = byId.get(id);
  if (!first) return [];
  while (first.corrects && byId.has(first.corrects.id)) first = byId.get(first.corrects.id)!;
  const out: WorkRecord[] = [];
  for (let r: WorkRecord | undefined = first; r && !out.includes(r); r = r.correctedBy ? byId.get(r.correctedBy.id) : undefined) out.push(r);
  return out;
}
