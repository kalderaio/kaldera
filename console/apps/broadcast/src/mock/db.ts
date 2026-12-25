import { mockStore, resourceName } from "@openkaldera/sdk";
import type {
  Activity,
  Broadcast,
  BroadcastStatus,
  Channel,
  ChannelKind,
  Contact,
  Exclusion,
  Group,
  Organisation,
  Recipient,
  Reply,
  Settings,
  Stats,
  Suppression,
  Template,
  Variant,
} from "../api/schemas";
import { CHANNEL_KINDS } from "../api/schemas";
import { addressFor, displayAddress } from "../model/address";
import { exclusionFor, membersOf, resolveAudience, suppressedSet } from "../model/audience";
import { addToStats, emptyStats, entryState, outcome, unit, type Entry } from "../model/delivery";
import { dayStart, releaseTime } from "../model/time";
import { pickVariant, templateVariables } from "../model/template";
import { seed } from "./seed";

export type StoredChannel = Omit<Channel, "name" | "used_today" | "sender" | "provider"> & { secrets: Record<string, string>; base_used: number; base_day: number };
export type StoredVariant = Variant & { wa_submitted_at?: number };
export type StoredTemplate = Omit<Template, "name" | "variables" | "variants"> & { variants: StoredVariant[] };
export type Phase = "draft" | "pending_approval" | "approved" | "launched";
export type StoredBroadcast = Omit<Broadcast, "name" | "status" | "stats" | "totals" | "recipient_count" | "acknowledged" | "replies" | "held_until"> & {
  phase: Phase;
  start_ms: number | null;
  entries: (Entry & { forced?: string })[];
  excluded: Exclusion[];
  rates: Partial<Record<ChannelKind, number>>;
};
export type StoredContact = Omit<Contact, "name" | "organisation_name">;
export type StoredOrganisation = Omit<Organisation, "name" | "contact_count">;
export type StoredGroup = Omit<Group, "name" | "member_count">;
export type StoredReply = Omit<Reply, "name" | "broadcast_title" | "display_name">;
export type History = Activity & { contact_id: string };

export type Db = {
  contacts: StoredContact[];
  organisations: StoredOrganisation[];
  groups: StoredGroup[];
  channels: StoredChannel[];
  templates: StoredTemplate[];
  broadcasts: StoredBroadcast[];
  replies: StoredReply[];
  history: History[];
  dismissed: string[];
  suppressions: Suppression[];
  settings: Settings;
};

export const store = mockStore<Db>("broadcast.v1", () => seed(Date.now()));

let actor = "admin@kaldera.local";
/** The signed-in person, as the real service reads it from the token. */
export function setMockActor(subject: string | null | undefined) {
  if (subject) actor = subject.replace(/^user:/, "");
}
export const currentActor = () => actor;

export const iso = (ms: number) => new Date(ms).toISOString();

// Output builders: the stored record with its full name and derived fields.

export function orgMap(db: Db): Map<string, StoredOrganisation> {
  return new Map(db.organisations.map((o) => [o.id, o]));
}

export function outContact(db: Db, c: StoredContact, orgs = orgMap(db)): Contact {
  return { ...c, name: resourceName("contact", c.id) ?? "", organisation_name: (c.organisation_id && orgs.get(c.organisation_id)?.display_name) || "" };
}

export const allContacts = (db: Db) => {
  const orgs = orgMap(db);
  return db.contacts.map((c) => outContact(db, c, orgs));
};

export function outOrganisation(db: Db, o: StoredOrganisation): Organisation {
  return { ...o, name: resourceName("contact_organisation", o.id) ?? "", contact_count: db.contacts.filter((c) => c.organisation_id === o.id).length };
}
export const allOrganisations = (db: Db) => db.organisations.map((o) => outOrganisation(db, o));

export function outGroup(db: Db, g: StoredGroup, contacts = allContacts(db), orgs = allOrganisations(db)): Group {
  return { ...g, name: resourceName("contact_group", g.id) ?? "", member_count: membersOf(g, contacts, orgs).length };
}
export function allGroups(db: Db): Group[] {
  const contacts = allContacts(db);
  const orgs = allOrganisations(db);
  return db.groups.map((g) => outGroup(db, g, contacts, orgs));
}

export function sendTimes(db: Db, now: number): Record<ChannelKind, number[]> {
  const out: Record<ChannelKind, number[]> = { whatsapp: [], email: [], sms: [], telegram: [] };
  for (const b of db.broadcasts) {
    if (b.phase !== "launched") continue;
    for (const e of b.entries) {
      for (const a of e.attempts) {
        const o = outcome(b.id, e, a, b.rates[e.channel] ?? 60, b.request_ack);
        const cancelled = b.cancelled_at && o.sendAt > Date.parse(b.cancelled_at);
        if (!cancelled && o.sendAt <= now) out[e.channel].push(o.sendAt);
      }
    }
  }
  return out;
}

export function outChannel(c: StoredChannel, used: number, now: number): Channel {
  const { secrets: _s, base_used, base_day, ...rest } = c;
  const base = base_day === dayStart(now) ? base_used : 0;
  return { ...rest, name: resourceName("broadcast_channel", c.id) ?? "", sender: senderLine(c), provider: "simulated", used_today: base + used };
}

function senderLine(c: StoredChannel) {
  const v = c.config;
  if (c.id === "whatsapp") return v.phone_number ? `${v.display_name ?? ""} · ${displayAddress("whatsapp", v.phone_number)}`.replace(/^ · /, "") : "";
  if (c.id === "email") return v.from_address ? `${v.from_name ? v.from_name + " " : ""}<${v.from_address}>` : "";
  if (c.id === "sms") return v.sender_id ?? "";
  return v.bot_username ?? "";
}

export function allChannels(db: Db, now: number): Channel[] {
  const times = sendTimes(db, now);
  const today = dayStart(now);
  return db.channels.map((c) => outChannel(c, times[c.id].filter((t) => t >= today).length, now));
}

export function outTemplate(t: StoredTemplate, now: number): Template {
  return { ...t, name: resourceName("message_template", t.id) ?? "", variants: t.variants.map((v) => resolveWhatsApp(v, now)), variables: templateVars(t.variants) };
}

const templateVars = (vs: Variant[]) => templateVariables(vs);

const PROMOTIONAL = /\b(promo|diskon|gratis|discount|free|sale)\b/i;

/** Meta reviews a submitted WhatsApp template in about twenty seconds here; promotional words are refused. */
export function resolveWhatsApp(v: StoredVariant, now: number): Variant {
  const { wa_submitted_at, ...rest } = v;
  if (v.whatsapp_approval !== "pending" || wa_submitted_at === undefined || now - wa_submitted_at < 20_000) return rest;
  return PROMOTIONAL.test(v.whatsapp_body)
    ? { ...rest, whatsapp_approval: "rejected", whatsapp_reason: "promotional" }
    : { ...rest, whatsapp_approval: "approved", whatsapp_reason: "" };
}

// Broadcast delivery: status, counts and recipients from the snapshot taken at launch.

type Computed = { status: BroadcastStatus; stats: Partial<Record<ChannelKind, Stats>>; totals: Stats; acknowledged: number; recipients: Recipient[] };

export function compute(b: StoredBroadcast, now: number): Computed {
  const stats: Partial<Record<ChannelKind, Stats>> = {};
  const totals = emptyStats();
  for (const k of b.channels) stats[k] = emptyStats();
  if (b.phase !== "launched") return { status: b.phase, stats, totals, acknowledged: 0, recipients: [] };
  const cancelledAt = b.cancelled_at ? Date.parse(b.cancelled_at) : null;
  const recipients: Recipient[] = [];
  let pending = false;
  let acknowledged = 0;
  let failed = 0;
  for (const e of b.entries) {
    const s = forcedOr(b, e, now, cancelledAt);
    if (s.settledAt === null || s.settledAt > now) pending = true;
    if (!s.visible) continue;
    const st = (stats[e.channel] ??= emptyStats());
    addToStats(st, s.status);
    addToStats(totals, s.status);
    if (s.status === "failed") failed += 1;
    if (s.acknowledgedAt) acknowledged += 1;
    recipients.push({
      id: e.id,
      contact_id: e.contact_id,
      display_name: e.display_name,
      organisation_name: e.organisation_name,
      channel: e.channel,
      address: e.address,
      language: e.language,
      status: s.status,
      reason: s.reason,
      retryable: s.retryable,
      attempt: s.attempt,
      fallback_of: e.fallback_of,
      acknowledged_at: s.acknowledgedAt ? iso(s.acknowledgedAt) : null,
      updated_at: s.updatedAt ? iso(s.updatedAt) : null,
      events: s.events.map((x) => ({ at: iso(x.at), status: x.status, detail: x.detail })),
    });
  }
  for (const x of b.excluded) {
    (stats[x.channel] ??= emptyStats()).excluded += 1;
    totals.excluded += 1;
  }
  let status: BroadcastStatus;
  if (b.start_ms !== null && b.start_ms > now && !(cancelledAt !== null && cancelledAt <= now)) status = "scheduled";
  else if (pending) status = "sending";
  else if (cancelledAt !== null) status = "cancelled";
  else if (totals.total > 0 && failed === totals.total) status = "failed";
  else status = "sent";
  return { status, stats, totals, acknowledged, recipients };
}

/** A forced failure (a channel that refused its credentials) fails every message of that attempt. */
function forcedOr(b: StoredBroadcast, e: Entry & { forced?: string }, now: number, cancelledAt: number | null) {
  const s = entryState(b.id, e, b.rates[e.channel] ?? 60, b.request_ack, cancelledAt, now);
  if (!e.forced || e.attempts.length > 1) return s;
  const at = e.attempts[0]!.start + 1500 + e.index * 200;
  const events = [{ at: e.attempts[0]!.start, status: "queued", detail: "" }, ...(at <= now ? [{ at, status: "failed", detail: e.forced }] : [])];
  return { ...s, status: at <= now ? ("failed" as const) : ("queued" as const), reason: at <= now ? e.forced : "", retryable: true, events, acknowledgedAt: null, settledAt: at, updatedAt: events[events.length - 1]!.at };
}

export function outBroadcast(db: Db, b: StoredBroadcast, now: number): Broadcast {
  const c = compute(b, now);
  const { phase: _p, start_ms, entries: _e, excluded: _x, rates: _r, ...rest } = b;
  const requested = b.scheduled_at ? Date.parse(b.scheduled_at) : b.sent_at ? Date.parse(b.sent_at) : null;
  return {
    ...rest,
    name: resourceName("broadcast", b.id) ?? "",
    status: c.status,
    stats: c.stats,
    totals: c.totals,
    recipient_count: c.totals.total,
    acknowledged: c.acknowledged,
    replies: db.replies.filter((r) => r.broadcast_id === b.id).length,
    held_until: start_ms !== null && requested !== null && start_ms > requested + 1000 ? iso(start_ms) : null,
  };
}

/** Takes the recipient snapshot: who gets what on which channel, who is left out and why, and SMS fallbacks. */
export function launch(db: Db, b: StoredBroadcast, requestedAt: number, now: number, by: string) {
  const contacts = allContacts(db);
  const people = resolveAudience(b.audience, contacts, allGroups(db), allOrganisations(db));
  const suppressed = suppressedSet(db.suppressions);
  const start = releaseTime(requestedAt, db.settings.quiet_hours, b.priority);
  const entries: StoredBroadcast["entries"] = [];
  const excluded: Exclusion[] = [];
  const rates: StoredBroadcast["rates"] = {};
  const orgs = orgMap(db);
  for (const kind of CHANNEL_KINDS.filter((k) => b.channels.includes(k))) {
    const ch = db.channels.find((c) => c.id === kind)!;
    rates[kind] = ch.rate_per_minute;
    let index = 0;
    for (const c of people) {
      const why = exclusionFor(c, ch, suppressed);
      if (why) {
        excluded.push({ contact_id: c.id, display_name: c.display_name, channel: kind, reason: why });
        continue;
      }
      const variant = pickVariant(b.content, b.language_mode, c.language);
      const org = c.organisation_id ? orgs.get(c.organisation_id) : undefined;
      entries.push({
        id: `${kind}-${c.id}`,
        contact_id: c.id,
        display_name: c.display_name,
        organisation_name: c.organisation_name,
        channel: kind,
        address: addressFor(c, kind),
        language: variant?.language ?? c.language,
        index: index++,
        attempts: [{ start, n: 1 }],
        fallback_of: null,
        ack_expected: !!org && org.type !== "media" && org.type !== "community",
      });
    }
  }
  const sms = db.channels.find((c) => c.id === "sms")!;
  if (b.fallback_sms && sms.status === "connected") {
    rates.sms ??= sms.rate_per_minute;
    let index = 0;
    for (const e of [...entries]) {
      if (e.channel !== "whatsapp" && e.channel !== "telegram") continue;
      const o = outcome(b.id, e, e.attempts[0]!, rates[e.channel]!, b.request_ack);
      if (!o.reason || o.failAt === null) continue;
      if (entries.some((x) => x.channel === "sms" && x.contact_id === e.contact_id)) continue;
      const c = contacts.find((x) => x.id === e.contact_id)!;
      if (exclusionFor(c, sms, suppressed)) continue;
      entries.push({ ...e, id: `sms-fb-${c.id}`, channel: "sms", address: addressFor(c, "sms"), index: index++, attempts: [{ start: o.failAt, n: 1 }], fallback_of: e.channel });
    }
  }
  b.phase = "launched";
  b.start_ms = start;
  b.entries = entries;
  b.excluded = excluded;
  b.rates = rates;
  b.sent_at = iso(now);
  b.sent_by = by;
  b.updated_at = iso(now);
}

const ACK_TEXT = { id: ["Diterima, dimengerti.", "Siap, diterima. Terima kasih.", "Ok diterima", "1"], en: ["Received and understood.", "Copy, thanks.", "Received"] };
const QUESTION_TEXT = {
  id: ["Apakah jalur evakuasi lewat jembatan masih bisa dilalui?", "Mohon info titik kumpul terdekat untuk warga dusun kami.", "Apakah sekolah besok tetap masuk?"],
  en: ["Is the road through the bridge still open?", "Could you send the map of the assembly points?"],
};

/**
 * Replies arrive as time passes: acknowledgements from agency staff when one was asked for, a few questions, and
 * now and then STOP, which opts the contact out of that channel at once.
 */
export function tick(db: Db, now: number): boolean {
  let changed = false;
  const have = new Set(db.replies.map((r) => r.id));
  for (const b of db.broadcasts) {
    if (b.phase !== "launched" || b.start_ms === null || b.start_ms > now) continue;
    const cancelledAt = b.cancelled_at ? Date.parse(b.cancelled_at) : null;
    for (const e of b.entries) {
      if ((e as { forced?: string }).forced) continue;
      const a = e.attempts[e.attempts.length - 1]!;
      const o = outcome(b.id, e, a, b.rates[e.channel] ?? 60, b.request_ack);
      if (o.deliveredAt === null || (cancelledAt !== null && o.sendAt > cancelledAt)) continue;
      const k = `${b.id}|${e.contact_id}|${e.channel}|${a.n}`;
      const add = (kind: Reply["kind"], at: number, text: string) => {
        const id = `rp-${b.id}-${e.id}-${kind}-${a.n}`;
        if (at > now || have.has(id)) return;
        have.add(id);
        changed = true;
        db.replies.push({ id, broadcast_id: b.id, contact_id: e.contact_id, channel: e.channel, text, kind, received_at: iso(at), handled: kind === "ack", handled_by: "", handled_at: null });
        if (kind === "stop") optOutByKeyword(db, e.contact_id, e.channel, at);
      };
      if (o.ackAt !== null) add("ack", o.ackAt, pickText(ACK_TEXT[e.language], k));
      if (e.channel !== "email" && unit(k + "q") < 0.05) add("question", o.deliveredAt + 60_000 + Math.floor(unit(k + "qt") * 900_000), pickText(QUESTION_TEXT[e.language], k));
      if ((e.channel === "sms" || e.channel === "whatsapp") && unit(k + "s") < 0.015) add("stop", o.deliveredAt + 120_000 + Math.floor(unit(k + "st") * 600_000), "STOP");
    }
  }
  return changed;
}

const pickText = (list: string[], k: string) => list[Math.floor(unit(k + "txt") * list.length)]!;

function optOutByKeyword(db: Db, contactId: string, channel: ChannelKind, at: number) {
  const c = db.contacts.find((x) => x.id === contactId);
  if (!c) return;
  c.consent = { ...c.consent, [channel]: { status: "opted_out", at: iso(at), source: "keyword_stop" } };
  db.history.push({ id: `h-stop-${contactId}-${channel}-${at}`, contact_id: contactId, at: iso(at), kind: "consent", actor: "", fields: [], channel, status: "opted_out", source: "keyword_stop", broadcast_id: "", broadcast_title: "", text: "" });
}

export function outReply(db: Db, r: StoredReply): Reply {
  return {
    ...r,
    name: resourceName("broadcast_reply", r.id) ?? "",
    broadcast_title: db.broadcasts.find((b) => b.id === r.broadcast_id)?.title ?? "",
    display_name: db.contacts.find((c) => c.id === r.contact_id)?.display_name ?? "",
  };
}

export { emptyStats };
