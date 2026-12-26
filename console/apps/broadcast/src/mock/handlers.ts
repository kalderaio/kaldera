import { MockApi, MockError, mockId, registerMockApi, reply, resourceName } from "@openkaldera/sdk";
import type {
  Audience,
  BroadcastInput,
  ChannelKind,
  ChannelUpdate,
  ContactInput,
  GroupInput,
  OrganisationInput,
  Settings,
  TemplateInput,
  VariantInput,
} from "../api/schemas";
import { CHANNEL_KINDS, CONSENT_SOURCES, GROUP_COLOURS, LANGUAGES, ORG_TYPES, PRIORITIES, PURPOSES, SUPPRESSION_REASONS, TIMEZONES } from "../api/schemas";
import { CHANNEL_FIELDS, fieldProblem, isEmail, isTelegram, missingFields, normalisePhone, validAddress } from "../model/address";
import { previewAudience, rulesEmpty } from "../model/audience";
import { blocking, needsApproval, sendChecks } from "../model/checks";
import { emailsOf, findDuplicates, pairKey, phonesOf } from "../model/duplicates";
import { WHATSAPP_LIMIT } from "../model/template";
import {
  allChannels,
  allContacts,
  allGroups,
  allOrganisations,
  compute,
  currentActor,
  iso,
  launch,
  outBroadcast,
  outContact,
  outGroup,
  outOrganisation,
  outReply,
  outTemplate,
  store,
  tick,
  type Db,
  type History,
  type StoredBroadcast,
  type StoredContact,
  type StoredTemplate,
} from "./db";

export const BROADCAST_API = "/api/broadcast/v1";

const bad = (msg: string): never => {
  throw new MockError(400, msg);
};
const conflict = (msg: string): never => {
  throw new MockError(409, msg);
};
const notFound = (what: string): never => {
  throw new MockError(404, `${what} not found`);
};

/** Runs a change against the stored state and saves it. */
function change<T>(fn: (db: Db, now: number) => T): T {
  const db = store.get();
  const now = Date.now();
  tick(db, now);
  const out = fn(db, now);
  store.set(db);
  return out;
}
function read<T>(fn: (db: Db, now: number) => T): T {
  const db = store.get();
  const now = Date.now();
  if (tick(db, now)) store.set(db);
  return fn(db, now);
}

const obj = (body: unknown): Record<string, unknown> => (body && typeof body === "object" ? (body as Record<string, unknown>) : bad("a JSON object is required"));
const text = (v: unknown, field: string, max = 2000): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") bad(`${field} must be text`);
  if ((v as string).length > max) bad(`${field} is longer than ${max} characters`);
  return (v as string).trim();
};
const list = (v: unknown, field: string): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) bad(`${field} must be a list of text`);
  return v as string[];
};
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], field: string): T => (allowed.includes(v as T) ? (v as T) : bad(`${field} must be one of ${allowed.join(", ")}`));

const history = (db: Db, contactId: string, at: number, kind: History["kind"], extra: Partial<History> = {}) =>
  db.history.push({ id: mockId("h"), contact_id: contactId, at: iso(at), kind, actor: currentActor(), fields: [], channel: null, status: "", source: "", broadcast_id: "", broadcast_title: "", text: "", ...extra });

// Contacts

function contactFields(db: Db, body: unknown): Omit<ContactInput, "consent"> {
  const b = obj(body);
  const display_name = text(b.display_name, "display_name", 200);
  if (!display_name) bad("display_name is required");
  const organisation_id = b.organisation_id ? text(b.organisation_id, "organisation_id") : null;
  if (organisation_id && !db.organisations.some((o) => o.id === organisation_id)) bad(`organisation ${organisation_id} does not exist`);
  const phones = (Array.isArray(b.phones) ? b.phones : []).map((p: { label?: unknown; number?: unknown }, i: number) => {
    const n = normalisePhone(text(p?.number, `phones[${i}].number`));
    if (!n) bad(`phones[${i}].number is not a phone number`);
    return { label: oneOf(p.label ?? "mobile", ["mobile", "work", "home", "other"] as const, `phones[${i}].label`), number: n! };
  });
  const emails = (Array.isArray(b.emails) ? b.emails : []).map((e: { label?: unknown; address?: unknown }, i: number) => {
    const a = text(e?.address, `emails[${i}].address`).toLowerCase();
    if (!isEmail(a)) bad(`emails[${i}].address is not an email address`);
    return { label: oneOf(e.label ?? "work", ["work", "personal", "other"] as const, `emails[${i}].label`), address: a };
  });
  const waRaw = text(b.whatsapp, "whatsapp");
  const whatsapp = waRaw ? (normalisePhone(waRaw) ?? bad("whatsapp is not a phone number")) : "";
  const telegram = text(b.telegram, "telegram");
  if (telegram && !isTelegram(telegram)) bad("telegram must be an @username or a numeric chat id");
  const groups = list(b.groups, "groups");
  for (const g of groups) {
    const grp = db.groups.find((x) => x.id === g);
    if (!grp) bad(`group ${g} does not exist`);
    if (grp!.kind !== "static") bad(`group ${g} is a segment: its members follow its rules`);
  }
  return {
    display_name,
    organisation_id,
    role: text(b.role, "role", 200),
    region: text(b.region, "region", 200),
    language: oneOf(b.language ?? "id", LANGUAGES, "language"),
    phones,
    emails,
    whatsapp,
    telegram,
    notes: text(b.notes, "notes", 4000),
    groups: [...new Set(groups)],
  };
}

function consentInput(v: unknown, now: number): StoredContact["consent"] {
  const out: StoredContact["consent"] = {};
  if (!v || typeof v !== "object") return out;
  for (const [ch, c] of Object.entries(v as Record<string, { status?: unknown; source?: unknown }>)) {
    const kind = oneOf(ch, CHANNEL_KINDS, "consent channel");
    out[kind] = { status: oneOf(c?.status, ["opted_in", "opted_out"] as const, `consent.${ch}.status`), source: oneOf(c?.source ?? "form", CONSENT_SOURCES, `consent.${ch}.source`), at: iso(now) };
  }
  return out;
}

const findContact = (db: Db, id: string) => db.contacts.find((c) => c.id === id) ?? notFound(`contact ${id}`);

function removeContacts(db: Db, ids: string[]) {
  const set = new Set(ids);
  db.contacts = db.contacts.filter((c) => !set.has(c.id));
  db.history = db.history.filter((h) => !set.has(h.contact_id));
  db.dismissed = db.dismissed.filter((k) => !k.split("|").some((x) => set.has(x)));
}

type ImportRow = Omit<ContactInput, "organisation_id" | "groups" | "consent"> & { row?: number; organisation_name?: string; group_names?: string[] };

function importContacts(db: Db, now: number, body: unknown) {
  const b = obj(body);
  const rows = Array.isArray(b.contacts) ? (b.contacts as ImportRow[]) : bad("contacts must be a list");
  if (rows.length > 5000) bad("import at most 5000 contacts at a time");
  const mode = oneOf(b.on_duplicate ?? "skip", ["skip", "update", "create"] as const, "on_duplicate");
  const consentChannels = list((b.consent as { channels?: unknown })?.channels, "consent.channels").map((c) => oneOf(c, CHANNEL_KINDS, "consent.channels"));
  const consentSource = oneOf((b.consent as { source?: unknown })?.source ?? "import", CONSENT_SOURCES, "consent.source");
  const result = { created: 0, updated: 0, skipped: 0, errors: [] as { row: number; error: string }[] };
  rows.forEach((r, i) => {
    const rowNo = typeof r.row === "number" ? r.row : i + 1;
    try {
      let orgId: string | null = null;
      const orgName = (r.organisation_name ?? "").trim();
      if (orgName) {
        const org = db.organisations.find((o) => o.display_name.toLowerCase() === orgName.toLowerCase());
        if (org) orgId = org.id;
        else {
          orgId = mockId("org");
          db.organisations.push({ id: orgId, display_name: orgName, type: "other", region: r.region ?? "", phone: "", email: "", website: "", notes: "", created_at: iso(now), updated_at: iso(now) });
        }
      }
      const groupIds = (r.group_names ?? []).map((gn) => {
        const name = gn.trim();
        const g = db.groups.find((x) => x.display_name.toLowerCase() === name.toLowerCase());
        if (g && g.kind === "static") return g.id;
        if (g) bad(`group ${name} is a segment`);
        const id = mockId("g");
        db.groups.push({ id, display_name: name, description: "", colour: GROUP_COLOURS[db.groups.length % GROUP_COLOURS.length]!, kind: "static", rules: null, created_at: iso(now), updated_at: iso(now) });
        return id;
      });
      const fields = contactFields(db, { ...r, organisation_id: orgId, groups: groupIds });
      const phones = new Set(phonesOf(fields));
      const emails = new Set(emailsOf(fields));
      const existing = db.contacts.find((c) => phonesOf(c).some((p) => phones.has(p)) || emailsOf(c).some((e) => emails.has(e)));
      const consent = Object.fromEntries(consentChannels.map((ch) => [ch, { status: "opted_in" as const, at: iso(now), source: consentSource }]));
      if (existing && mode === "skip") {
        result.skipped += 1;
        return;
      }
      if (existing && mode === "update") {
        const changed: string[] = [];
        const merged = {
          ...existing,
          organisation_id: fields.organisation_id ?? existing.organisation_id,
          role: fields.role || existing.role,
          region: fields.region || existing.region,
          phones: [...existing.phones, ...fields.phones.filter((p) => !phonesOf(existing).includes(p.number))],
          emails: [...existing.emails, ...fields.emails.filter((e) => !emailsOf(existing).includes(e.address))],
          whatsapp: existing.whatsapp || fields.whatsapp,
          telegram: existing.telegram || fields.telegram,
          groups: [...new Set([...existing.groups, ...fields.groups])],
          consent: { ...consent, ...existing.consent },
          updated_at: iso(now),
          updated_by: currentActor(),
        };
        for (const k of ["organisation_id", "role", "region", "phones", "emails", "whatsapp", "telegram", "groups"] as const) if (JSON.stringify(merged[k]) !== JSON.stringify(existing[k])) changed.push(k);
        Object.assign(existing, merged);
        history(db, existing.id, now, "updated", { fields: changed, source: "import" });
        result.updated += 1;
        return;
      }
      const id = mockId("c");
      db.contacts.push({ id, ...fields, consent, created_at: iso(now), updated_at: iso(now), updated_by: currentActor() });
      history(db, id, now, "created", { source: "import" });
      result.created += 1;
    } catch (e) {
      result.errors.push({ row: rowNo, error: e instanceof Error ? e.message : String(e) });
    }
  });
  return result;
}

function merge(db: Db, now: number, body: unknown) {
  const b = obj(body);
  const primary = findContact(db, text(b.primary, "primary"));
  const others = list(b.others, "others").filter((id) => id !== primary.id).map((id) => findContact(db, id));
  if (others.length === 0) bad("others must name at least one other contact");
  for (const o of others) {
    for (const p of o.phones) if (!phonesOf(primary).includes(p.number)) primary.phones.push(p);
    for (const e of o.emails) if (!emailsOf(primary).includes(e.address)) primary.emails.push(e);
    primary.whatsapp ||= o.whatsapp;
    primary.telegram ||= o.telegram;
    primary.organisation_id ??= o.organisation_id;
    primary.role ||= o.role;
    primary.region ||= o.region;
    primary.groups = [...new Set([...primary.groups, ...o.groups])];
    if (o.notes) primary.notes = [primary.notes, o.notes].filter(Boolean).join("\n");
    // The most recent decision on each channel wins: an opt-out on either record is kept if it is newer.
    for (const ch of CHANNEL_KINDS) {
      const a = primary.consent[ch];
      const c = o.consent[ch];
      if (c && (!a || Date.parse(c.at) > Date.parse(a.at))) primary.consent[ch] = c;
    }
    for (const h of db.history) if (h.contact_id === o.id) h.contact_id = primary.id;
  }
  primary.updated_at = iso(now);
  primary.updated_by = currentActor();
  history(db, primary.id, now, "merged", { text: others.map((o) => o.display_name).join(", ") });
  removeContacts(db, others.map((o) => o.id));
  return outContact(db, primary);
}

function activity(db: Db, now: number, id: string) {
  findContact(db, id);
  const items = db.history.filter((h) => h.contact_id === id).map(({ contact_id: _c, ...h }) => h);
  for (const b of db.broadcasts) {
    if (b.phase !== "launched") continue;
    for (const r of compute(b, now).recipients.filter((x) => x.contact_id === id)) {
      const first = r.events[0];
      if (!first) continue;
      items.push({ id: `msg-${b.id}-${r.id}`, at: first.at, kind: "message", actor: b.sent_by, fields: [], channel: r.channel, status: r.status, source: r.reason, broadcast_id: b.id, broadcast_title: b.title, text: "" });
    }
  }
  for (const r of db.replies.filter((x) => x.contact_id === id)) {
    items.push({ id: `reply-${r.id}`, at: r.received_at, kind: "reply", actor: "", fields: [], channel: r.channel, status: r.kind, source: "", broadcast_id: r.broadcast_id, broadcast_title: db.broadcasts.find((b) => b.id === r.broadcast_id)?.title ?? "", text: r.text });
  }
  return { activity: items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) };
}

// Organisations and groups

function orgInput(body: unknown): OrganisationInput {
  const b = obj(body);
  const display_name = text(b.display_name, "display_name", 200);
  if (!display_name) bad("display_name is required");
  const email = text(b.email, "email");
  if (email && !isEmail(email)) bad("email is not an email address");
  const phoneRaw = text(b.phone, "phone");
  const phone = phoneRaw ? (normalisePhone(phoneRaw) ?? bad("phone is not a phone number")) : "";
  return { display_name, type: oneOf(b.type ?? "other", ORG_TYPES, "type"), region: text(b.region, "region"), phone, email, website: text(b.website, "website"), notes: text(b.notes, "notes", 4000) };
}

function groupInput(db: Db, body: unknown, self?: string): GroupInput {
  const b = obj(body);
  const display_name = text(b.display_name, "display_name", 100);
  if (!display_name) bad("display_name is required");
  if (db.groups.some((g) => g.id !== self && g.display_name.toLowerCase() === display_name.toLowerCase())) conflict(`a group named ${display_name} already exists`);
  const kind = oneOf(b.kind ?? "static", ["static", "dynamic"] as const, "kind");
  let rules: GroupInput["rules"] = null;
  if (kind === "dynamic") {
    const r = obj(b.rules ?? {});
    rules = {
      regions: list(r.regions, "rules.regions"),
      org_types: list(r.org_types, "rules.org_types").map((x) => oneOf(x, ORG_TYPES, "rules.org_types")),
      organisations: list(r.organisations, "rules.organisations"),
      languages: list(r.languages, "rules.languages").map((x) => oneOf(x, LANGUAGES, "rules.languages")),
      groups: list(r.groups, "rules.groups"),
      has_channel: list(r.has_channel, "rules.has_channel").map((x) => oneOf(x, CHANNEL_KINDS, "rules.has_channel")),
    };
    if (rulesEmpty(rules)) bad("a segment needs at least one rule");
    for (const g of rules.groups) if (!db.groups.some((x) => x.id === g && x.kind === "static")) bad(`rules.groups: ${g} is not a group`);
  }
  return { display_name, description: text(b.description, "description", 500), colour: oneOf(b.colour ?? "slate", GROUP_COLOURS, "colour"), kind, rules };
}

// Templates

function variantsInput(v: unknown): VariantInput[] {
  if (!Array.isArray(v) || v.length === 0) bad("variants must hold at least one language");
  const out = (v as Record<string, unknown>[]).map((x, i) => ({
    language: oneOf(x.language, LANGUAGES, `variants[${i}].language`),
    email_subject: text(x.email_subject, `variants[${i}].email_subject`, 200),
    email_body: text(x.email_body, `variants[${i}].email_body`, 20000),
    whatsapp_body: text(x.whatsapp_body, `variants[${i}].whatsapp_body`, WHATSAPP_LIMIT),
    sms_body: text(x.sms_body, `variants[${i}].sms_body`, 918),
    telegram_body: text(x.telegram_body, `variants[${i}].telegram_body`, 4096),
  }));
  if (new Set(out.map((x) => x.language)).size !== out.length) bad("each language may appear once");
  for (const [i, x] of out.entries()) {
    if (!x.email_body && !x.whatsapp_body && !x.sms_body && !x.telegram_body) bad(`variants[${i}] has no message for any channel`);
    if (!!x.email_subject !== !!x.email_body) bad(`variants[${i}]: an email needs both a subject and a body`);
  }
  return out;
}

function templateInput(body: unknown): TemplateInput {
  const b = obj(body);
  const display_name = text(b.display_name, "display_name", 120);
  if (!display_name) bad("display_name is required");
  return { display_name, purpose: oneOf(b.purpose ?? "general", PURPOSES, "purpose"), priority: oneOf(b.priority ?? "routine", PRIORITIES, "priority"), variants: variantsInput(b.variants), note: text(b.note, "note", 200) };
}

const findTemplate = (db: Db, id: string) => db.templates.find((t) => t.id === id) ?? notFound(`template ${id}`);

// Broadcasts

function broadcastInput(db: Db, body: unknown): BroadcastInput {
  const b = obj(body);
  const title = text(b.title, "title", 200);
  if (!title) bad("title is required");
  const a = obj(b.audience ?? {});
  const audience: Audience = { groups: list(a.groups, "audience.groups"), organisations: list(a.organisations, "audience.organisations"), contacts: list(a.contacts, "audience.contacts"), exclude: list(a.exclude, "audience.exclude") };
  for (const g of audience.groups) if (!db.groups.some((x) => x.id === g)) bad(`audience.groups: ${g} does not exist`);
  for (const o of audience.organisations) if (!db.organisations.some((x) => x.id === o)) bad(`audience.organisations: ${o} does not exist`);
  const channels = [...new Set(list(b.channels, "channels").map((c) => oneOf(c, CHANNEL_KINDS, "channels")))];
  const template_id = b.template_id ? text(b.template_id, "template_id") : null;
  if (template_id) findTemplate(db, template_id);
  const content = Array.isArray(b.content) && b.content.length ? variantsInput(b.content) : [];
  const vars = (b.variables && typeof b.variables === "object" ? b.variables : {}) as Record<string, unknown>;
  const variables = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, text(v, `variables.${k}`, 500)]));
  const capIn = b.cap && typeof b.cap === "object" ? (b.cap as Record<string, unknown>) : null;
  const cap = capIn
    ? {
        event: text(capIn.event, "cap.event", 200),
        severity: oneOf(capIn.severity ?? "unknown", ["extreme", "severe", "moderate", "minor", "unknown"] as const, "cap.severity"),
        urgency: oneOf(capIn.urgency ?? "unknown", ["immediate", "expected", "future", "past", "unknown"] as const, "cap.urgency"),
        certainty: oneOf(capIn.certainty ?? "unknown", ["observed", "likely", "possible", "unlikely", "unknown"] as const, "cap.certainty"),
        area: text(capIn.area, "cap.area", 500),
        expires: capIn.expires ? (Number.isNaN(Date.parse(String(capIn.expires))) ? bad("cap.expires is not a time") : String(capIn.expires)) : null,
        instruction: text(capIn.instruction, "cap.instruction", 1000),
      }
    : null;
  const scheduled_at = b.scheduled_at ? (Number.isNaN(Date.parse(String(b.scheduled_at))) ? bad("scheduled_at is not a time") : new Date(String(b.scheduled_at)).toISOString()) : null;
  return {
    title,
    priority: oneOf(b.priority ?? "routine", PRIORITIES, "priority"),
    cap,
    audience,
    channels,
    fallback_sms: b.fallback_sms === true,
    template_id,
    language_mode: oneOf(b.language_mode ?? "auto", ["auto", "id", "en"] as const, "language_mode"),
    content: content.map((v) => ({ ...v, whatsapp_approval: "not_submitted", whatsapp_reason: "" })),
    variables,
    request_ack: b.request_ack === true,
    scheduled_at,
    timezone: oneOf(b.timezone ?? "Asia/Jakarta", TIMEZONES, "timezone"),
  };
}

const findBroadcast = (db: Db, id: string) => db.broadcasts.find((b) => b.id === id) ?? notFound(`broadcast ${id}`);

function preview(db: Db, now: number, input: Pick<BroadcastInput, "audience" | "channels" | "content" | "language_mode">) {
  return previewAudience({
    audience: input.audience,
    channels: input.channels,
    content: input.content,
    languageMode: input.language_mode,
    contacts: allContacts(db),
    groups: allGroups(db),
    organisations: allOrganisations(db),
    channelInfo: allChannels(db, now),
    suppressions: db.suppressions,
  });
}

function checksFor(db: Db, now: number, b: StoredBroadcast) {
  const t = b.template_id ? db.templates.find((x) => x.id === b.template_id) : undefined;
  return sendChecks(b, { preview: preview(db, now, b), channels: allChannels(db, now), template: t ? outTemplate(t, now) : null, settings: db.settings, now });
}

function requireSendable(db: Db, now: number, b: StoredBroadcast, skip: string[] = []) {
  const errors = blocking(checksFor(db, now, b)).filter((c) => !skip.includes(c.code));
  if (errors.length) throw new MockError(409, `cannot send: ${errors.map((e) => e.code + (e.channel ? `(${e.channel}${e.language ? "/" + e.language : ""})` : e.values?.variable ? `(${e.values.variable})` : "")).join(", ")}`);
}

function settingsInput(body: unknown): Settings {
  const b = obj(body);
  const q = obj(b.quiet_hours ?? {});
  const hhmm = (v: unknown, f: string) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : bad(`${f} must be HH:MM`));
  const days = Number(b.retention_days);
  if (!Number.isInteger(days) || days < 30 || days > 3650) bad("retention_days must be between 30 and 3650");
  const words = (v: unknown, f: string) => list(v, f).map((w) => w.trim().toUpperCase()).filter(Boolean);
  const stop = words(b.stop_keywords, "stop_keywords");
  if (stop.length === 0) bad("stop_keywords needs at least one word: people must always be able to opt out");
  return {
    quiet_hours: { enabled: q.enabled === true, start: hhmm(q.start, "quiet_hours.start"), end: hhmm(q.end, "quiet_hours.end"), timezone: oneOf(q.timezone ?? "Asia/Jakarta", TIMEZONES, "quiet_hours.timezone") },
    approval_priorities: list(b.approval_priorities, "approval_priorities").map((p) => oneOf(p, PRIORITIES, "approval_priorities")),
    default_timezone: oneOf(b.default_timezone ?? "Asia/Jakarta", TIMEZONES, "default_timezone"),
    retention_days: days,
    stop_keywords: stop,
    ack_keywords: words(b.ack_keywords, "ack_keywords"),
  };
}

export function buildBroadcastMock(): MockApi {
  const api = new MockApi(BROADCAST_API);

  api.get("/summary", () =>
    read((db, now) => {
      const contacts = allContacts(db);
      const launched = db.broadcasts.filter((b) => b.phase === "launched" && b.start_ms !== null && b.start_ms <= now && b.start_ms > now - 30 * 86_400_000);
      let delivered = 0;
      let total = 0;
      const days = new Map<string, { sent: number; failed: number }>();
      for (let i = 13; i >= 0; i--) days.set(new Date(now - i * 86_400_000).toISOString().slice(0, 10), { sent: 0, failed: 0 });
      for (const b of launched) {
        const c = compute(b, now);
        delivered += c.totals.delivered;
        total += c.totals.total - c.totals.cancelled;
        for (const r of c.recipients) {
          const sent = r.events.find((e) => e.status === "sent");
          const d = sent && days.get(sent.at.slice(0, 10));
          if (d) {
            d.sent += 1;
            if (r.status === "failed") d.failed += 1;
          }
        }
      }
      const kinds = CHANNEL_KINDS;
      return {
        contacts: contacts.length,
        organisations: db.organisations.length,
        missing_consent: contacts.filter((c) => kinds.some((k) => !c.consent[k] && validAddress(k, k === "email" ? (c.emails[0]?.address ?? "") : k === "telegram" ? c.telegram : k === "whatsapp" ? c.whatsapp : (c.phones[0]?.number ?? "")))).length,
        missing_address: contacts.filter((c) => !c.whatsapp && !c.emails.length && !c.phones.length && !c.telegram).length,
        opted_out: contacts.filter((c) => kinds.some((k) => c.consent[k]?.status === "opted_out")).length,
        pending_approval: db.broadcasts.filter((b) => b.phase === "pending_approval").length,
        unhandled_replies: db.replies.filter((r) => !r.handled).length,
        broadcasts_30d: launched.length,
        delivery_rate_30d: total ? delivered / total : 0,
        daily: [...days.entries()].map(([day, v]) => ({ day, ...v })),
      };
    }),
  );

  // Contacts
  api.get("/contacts", () => read((db) => ({ contacts: allContacts(db) })));
  api.get("/contacts/duplicates", () =>
    read((db) => ({ duplicates: findDuplicates(allContacts(db), new Set(db.dismissed)) })),
  );
  api.post("/contacts/duplicates/dismiss", ({ body }) =>
    change((db) => {
      const ids = list(obj(body).contacts, "contacts");
      if (ids.length < 2) bad("contacts must name at least two contacts");
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) db.dismissed.push(pairKey(ids[i]!, ids[j]!));
      return reply(204);
    }),
  );
  api.post("/contacts/import", ({ body }) => change((db, now) => importContacts(db, now, body)));
  api.post("/contacts/batch-update", ({ body }) =>
    change((db, now) => {
      const b = obj(body);
      const ids = list(b.ids, "ids");
      const add = list(b.add_groups, "add_groups");
      const remove = list(b.remove_groups, "remove_groups");
      for (const g of [...add, ...remove]) if (!db.groups.some((x) => x.id === g && x.kind === "static")) bad(`group ${g} is not a group contacts can be added to`);
      let updated = 0;
      for (const id of ids) {
        const c = findContact(db, id);
        const next = [...new Set([...c.groups.filter((g) => !remove.includes(g)), ...add])];
        if (next.join() !== c.groups.join()) {
          c.groups = next;
          c.updated_at = iso(now);
          c.updated_by = currentActor();
          history(db, c.id, now, "updated", { fields: ["groups"] });
          updated += 1;
        }
      }
      return { updated };
    }),
  );
  api.post("/contacts/batch-delete", ({ body }) =>
    change((db) => {
      const ids = list(obj(body).ids, "ids");
      for (const id of ids) findContact(db, id);
      removeContacts(db, ids);
      return { deleted: ids.length };
    }),
  );
  api.post("/contacts/merge", ({ body }) => change((db, now) => merge(db, now, body)));
  api.post("/contacts", ({ body }) =>
    change((db, now) => {
      const fields = contactFields(db, body);
      const id = mockId("c");
      const c: StoredContact = { id, ...fields, consent: consentInput(obj(body).consent, now), created_at: iso(now), updated_at: iso(now), updated_by: currentActor() };
      db.contacts.unshift(c);
      history(db, id, now, "created");
      for (const [ch, v] of Object.entries(c.consent)) history(db, id, now, "consent", { channel: ch as ChannelKind, status: v!.status, source: v!.source });
      return reply(201, outContact(db, c));
    }),
  );
  api.get("/contacts/{id}", ({ params }) => read((db) => outContact(db, findContact(db, params.id!))));
  api.get("/contacts/{id}/activity", ({ params }) => read((db, now) => activity(db, now, params.id!)));
  api.put("/contacts/{id}", ({ params, body }) =>
    change((db, now) => {
      const c = findContact(db, params.id!);
      const fields = contactFields(db, body);
      const changed = (Object.keys(fields) as (keyof typeof fields)[]).filter((k) => JSON.stringify(fields[k]) !== JSON.stringify(c[k]));
      Object.assign(c, fields, { updated_at: iso(now), updated_by: currentActor() });
      if (changed.length) history(db, c.id, now, "updated", { fields: changed });
      return outContact(db, c);
    }),
  );
  api.put("/contacts/{id}/consent/{channel}", ({ params, body }) =>
    change((db, now) => {
      const c = findContact(db, params.id!);
      const ch = oneOf(params.channel, CHANNEL_KINDS, "channel");
      const b = obj(body);
      const status = oneOf(b.status, ["opted_in", "opted_out"] as const, "status");
      const source = oneOf(b.source ?? "manual", CONSENT_SOURCES, "source");
      c.consent = { ...c.consent, [ch]: { status, source, at: iso(now) } };
      c.updated_at = iso(now);
      history(db, c.id, now, "consent", { channel: ch, status, source, text: text(b.note, "note", 500) });
      return outContact(db, c);
    }),
  );
  api.delete("/contacts/{id}", ({ params }) =>
    change((db) => {
      findContact(db, params.id!);
      removeContacts(db, [params.id!]);
      return reply(204);
    }),
  );

  // Organisations
  api.get("/organisations", () => read((db) => ({ organisations: allOrganisations(db) })));
  api.post("/organisations", ({ body }) =>
    change((db, now) => {
      const input = orgInput(body);
      if (db.organisations.some((o) => o.display_name.toLowerCase() === input.display_name.toLowerCase())) conflict(`an organisation named ${input.display_name} already exists`);
      const o = { id: mockId("org"), ...input, created_at: iso(now), updated_at: iso(now) };
      db.organisations.push(o);
      return reply(201, outOrganisation(db, o));
    }),
  );
  api.get("/organisations/{id}", ({ params }) => read((db) => outOrganisation(db, db.organisations.find((o) => o.id === params.id) ?? notFound(`organisation ${params.id}`))));
  api.put("/organisations/{id}", ({ params, body }) =>
    change((db, now) => {
      const o = db.organisations.find((x) => x.id === params.id) ?? notFound(`organisation ${params.id}`);
      const input = orgInput(body);
      if (db.organisations.some((x) => x.id !== o.id && x.display_name.toLowerCase() === input.display_name.toLowerCase())) conflict(`an organisation named ${input.display_name} already exists`);
      Object.assign(o, input, { updated_at: iso(now) });
      return outOrganisation(db, o);
    }),
  );
  api.delete("/organisations/{id}", ({ params }) =>
    change((db) => {
      if (!db.organisations.some((o) => o.id === params.id)) notFound(`organisation ${params.id}`);
      db.organisations = db.organisations.filter((o) => o.id !== params.id);
      for (const c of db.contacts) if (c.organisation_id === params.id) c.organisation_id = null;
      return reply(204);
    }),
  );

  // Groups and segments
  api.get("/groups", () => read((db) => ({ groups: allGroups(db) })));
  api.post("/groups", ({ body }) =>
    change((db, now) => {
      const g = { id: mockId("g"), ...groupInput(db, body), created_at: iso(now), updated_at: iso(now) };
      db.groups.push(g);
      return reply(201, outGroup(db, g));
    }),
  );
  api.get("/groups/{id}", ({ params }) => read((db) => outGroup(db, db.groups.find((g) => g.id === params.id) ?? notFound(`group ${params.id}`))));
  api.put("/groups/{id}", ({ params, body }) =>
    change((db, now) => {
      const g = db.groups.find((x) => x.id === params.id) ?? notFound(`group ${params.id}`);
      const input = groupInput(db, body, g.id);
      if (g.kind !== input.kind) bad("a group cannot change between a list and a segment");
      Object.assign(g, input, { updated_at: iso(now) });
      return outGroup(db, g);
    }),
  );
  api.delete("/groups/{id}", ({ params }) =>
    change((db) => {
      if (!db.groups.some((g) => g.id === params.id)) notFound(`group ${params.id}`);
      if (db.groups.some((g) => g.rules?.groups.includes(params.id!))) conflict("a segment's rules use this group: change the segment first");
      db.groups = db.groups.filter((g) => g.id !== params.id);
      for (const c of db.contacts) c.groups = c.groups.filter((g) => g !== params.id);
      return reply(204);
    }),
  );

  // Suppression list
  api.get("/suppressions", () => read((db) => ({ suppressions: db.suppressions.map((s) => ({ ...s, name: resourceName("suppression", s.id) ?? "" })) })));
  api.post("/suppressions", ({ body }) =>
    change((db, now) => {
      const b = obj(body);
      const channel = oneOf(b.channel, CHANNEL_KINDS, "channel");
      const address = text(b.address, "address");
      if (!validAddress(channel, address)) bad(`address is not a valid ${channel} address`);
      const norm = channel === "email" ? address.toLowerCase() : channel === "telegram" ? address : normalisePhone(address)!;
      if (db.suppressions.some((s) => s.channel === channel && s.address === norm)) conflict("this address is already suppressed");
      const s = { name: "", id: mockId("sup"), channel, address: norm, reason: oneOf(b.reason ?? "manual", SUPPRESSION_REASONS, "reason"), note: text(b.note, "note", 500), created_at: iso(now), created_by: currentActor() };
      db.suppressions.unshift(s);
      return reply(201, { ...s, name: resourceName("suppression", s.id) ?? "" });
    }),
  );
  api.delete("/suppressions/{id}", ({ params }) =>
    change((db) => {
      if (!db.suppressions.some((s) => s.id === params.id)) notFound(`suppression ${params.id}`);
      db.suppressions = db.suppressions.filter((s) => s.id !== params.id);
      return reply(204);
    }),
  );

  // Channels and settings
  api.get("/channels", () => read((db, now) => ({ channels: allChannels(db, now) })));
  api.put("/channels/{id}", ({ params, body }) =>
    change((db, now) => {
      const ch = db.channels.find((c) => c.id === params.id) ?? notFound(`channel ${params.id}`);
      const b = obj(body) as Partial<ChannelUpdate>;
      const config: Record<string, string> = {};
      const secrets = { ...ch.secrets };
      for (const f of CHANNEL_FIELDS[ch.id]) {
        if (f.secret) {
          const v = text(b.secrets?.[f.key], `secrets.${f.key}`, 4000);
          if (v) secrets[f.key] = v;
        } else {
          const v = text(b.config?.[f.key], `config.${f.key}`, 500);
          const p = fieldProblem(f.kind, v);
          if (p) bad(`config.${f.key} is not a valid ${p}`);
          if (v) config[f.key] = f.kind === "phone" ? normalisePhone(v)! : v;
        }
      }
      const quota = Number(b.daily_quota);
      if (!Number.isInteger(quota) || quota < 0 || quota > 1_000_000) bad("daily_quota must be a whole number from 0 to 1000000");
      const rate = Number(b.rate_per_minute);
      if (!Number.isInteger(rate) || rate < 1 || rate > 6000) bad("rate_per_minute must be from 1 to 6000");
      if (ch.id === "whatsapp" && b.requires_opt_in === false) bad("WhatsApp always requires an opt-in");
      ch.config = config;
      ch.secrets = secrets;
      ch.secrets_set = Object.keys(secrets);
      ch.daily_quota = quota;
      ch.rate_per_minute = rate;
      ch.requires_opt_in = ch.id === "whatsapp" ? true : b.requires_opt_in === true;
      const missing = missingFields(ch.id, config, ch.secrets_set);
      ch.status = missing.length ? "not_configured" : "connected";
      ch.status_detail = missing.length ? `missing: ${missing.join(", ")}` : "";
      ch.updated_at = iso(now);
      return allChannels(db, now).find((c) => c.id === ch.id)!;
    }),
  );
  api.post("/channels/{id}/test", ({ params, body }) =>
    change((db, now) => {
      const ch = db.channels.find((c) => c.id === params.id) ?? notFound(`channel ${params.id}`);
      const to = text(obj(body).to, "to");
      if (!validAddress(ch.id, to)) bad(`to is not a valid ${ch.id} address`);
      if (ch.status !== "connected") conflict(`the ${ch.id} channel is not connected`);
      const result = { ok: true, detail: "", at: iso(now) };
      ch.last_test = { at: result.at, to, ok: true, detail: "" };
      return result;
    }),
  );
  api.get("/settings", () => read((db) => db.settings));
  api.put("/settings", ({ body }) =>
    change((db) => {
      db.settings = settingsInput(body);
      return db.settings;
    }),
  );

  // Templates
  api.get("/templates", () => read((db, now) => ({ templates: db.templates.map((t) => outTemplate(t, now)) })));
  api.post("/templates", ({ body }) =>
    change((db, now) => {
      const input = templateInput(body);
      const t: StoredTemplate = {
        id: mockId("tpl"),
        display_name: input.display_name,
        purpose: input.purpose,
        priority: input.priority,
        status: "draft",
        version: 1,
        variants: input.variants.map((v) => ({ ...v, whatsapp_approval: "not_submitted", whatsapp_reason: "" })),
        review: null,
        versions: [{ version: 1, at: iso(now), by: currentActor(), note: input.note ?? "" }],
        updated_at: iso(now),
        updated_by: currentActor(),
      };
      db.templates.unshift(t);
      return reply(201, outTemplate(t, now));
    }),
  );
  api.get("/templates/{id}", ({ params }) => read((db, now) => outTemplate(findTemplate(db, params.id!), now)));
  api.put("/templates/{id}", ({ params, body }) =>
    change((db, now) => {
      const t = findTemplate(db, params.id!);
      const input = templateInput(body);
      if (t.status === "in_review") conflict("the template is in review: wait for the decision before changing it");
      const before = new Map(t.variants.map((v) => [v.language, outTemplate(t, now).variants.find((x) => x.language === v.language)!]));
      t.variants = input.variants.map((v) => {
        const old = before.get(v.language);
        const keep = old && old.whatsapp_body === v.whatsapp_body;
        const prev = t.variants.find((x) => x.language === v.language);
        return { ...v, whatsapp_approval: keep ? old.whatsapp_approval : "not_submitted", whatsapp_reason: keep ? old.whatsapp_reason : "", ...(keep && prev?.wa_submitted_at !== undefined ? { wa_submitted_at: prev.wa_submitted_at } : {}) };
      });
      t.display_name = input.display_name;
      t.purpose = input.purpose;
      t.priority = input.priority;
      t.version += 1;
      t.status = "draft";
      t.review = null;
      t.versions.push({ version: t.version, at: iso(now), by: currentActor(), note: input.note ?? "" });
      t.updated_at = iso(now);
      t.updated_by = currentActor();
      return outTemplate(t, now);
    }),
  );
  api.delete("/templates/{id}", ({ params }) =>
    change((db) => {
      findTemplate(db, params.id!);
      if (db.broadcasts.some((b) => b.template_id === params.id && b.phase !== "launched")) conflict("an unsent broadcast uses this template");
      db.templates = db.templates.filter((t) => t.id !== params.id);
      return reply(204);
    }),
  );
  api.post("/templates/{id}/submit", ({ params }) =>
    change((db, now) => {
      const t = findTemplate(db, params.id!);
      if (t.status !== "draft" && t.status !== "rejected") conflict(`a ${t.status} template cannot be sent for review`);
      t.status = "in_review";
      t.updated_at = iso(now);
      return outTemplate(t, now);
    }),
  );
  const decideTemplate = (decision: "approved" | "rejected") => ({ params, body }: { params: Record<string, string>; body: unknown }) =>
    change((db, now) => {
      const t = findTemplate(db, params.id!);
      if (t.status !== "in_review") conflict("only a template in review can be decided");
      if (t.updated_by === currentActor()) throw new MockError(403, "two-person rule: someone other than the last editor must review the template");
      const comment = text(obj(body ?? {}).comment, "comment", 1000);
      if (decision === "rejected" && !comment) bad("say why the template is rejected");
      t.status = decision;
      t.review = { by: currentActor(), at: iso(now), comment, decision };
      return outTemplate(t, now);
    });
  api.post("/templates/{id}/approve", decideTemplate("approved"));
  api.post("/templates/{id}/reject", decideTemplate("rejected"));
  api.post("/templates/{id}/whatsapp-submit", ({ params, body }) =>
    change((db, now) => {
      const t = findTemplate(db, params.id!);
      const lang = oneOf(obj(body).language, LANGUAGES, "language");
      const v = t.variants.find((x) => x.language === lang) ?? notFound(`${lang} variant`);
      const state = outTemplate(t, now).variants.find((x) => x.language === lang)!;
      if (!v.whatsapp_body) bad("this language has no WhatsApp message");
      if (state.whatsapp_approval === "pending" || state.whatsapp_approval === "approved") conflict(`the WhatsApp template is already ${state.whatsapp_approval}`);
      v.whatsapp_approval = "pending";
      v.whatsapp_reason = "";
      v.wa_submitted_at = now;
      return outTemplate(t, now);
    }),
  );

  // Audience
  api.post("/audience/preview", ({ body }) =>
    read((db, now) => {
      const b = obj(body);
      // A message still being written is previewed with what it has.
      const blank = (v: unknown) => typeof v !== "string" || !v.trim();
      const content = Array.isArray(b.content)
        ? (b.content as Record<string, unknown>[])
            .map((v) => (blank(v.email_subject) !== blank(v.email_body) ? { ...v, email_subject: "", email_body: "" } : v))
            .filter((v) => !(blank(v.email_body) && blank(v.whatsapp_body) && blank(v.sms_body) && blank(v.telegram_body)))
        : b.content;
      const input = broadcastInput(db, { title: "preview", ...b, content });
      return preview(db, now, input);
    }),
  );

  // Broadcasts
  api.get("/broadcasts", () => read((db, now) => ({ broadcasts: db.broadcasts.map((b) => outBroadcast(db, b, now)) })));
  api.post("/broadcasts", ({ body }) =>
    change((db, now) => {
      const input = broadcastInput(db, body);
      const t = input.template_id ? findTemplate(db, input.template_id) : null;
      const b: StoredBroadcast = {
        id: mockId("bc"),
        ...input,
        template_version: t?.version ?? null,
        created_at: iso(now),
        created_by: currentActor(),
        updated_at: iso(now),
        submitted_at: null,
        submitted_by: "",
        review: null,
        sent_at: null,
        sent_by: "",
        cancelled_at: null,
        cancelled_by: "",
        phase: "draft",
        start_ms: null,
        entries: [],
        excluded: [],
        rates: {},
      };
      db.broadcasts.unshift(b);
      return reply(201, outBroadcast(db, b, now));
    }),
  );
  api.get("/broadcasts/{id}", ({ params }) => read((db, now) => outBroadcast(db, findBroadcast(db, params.id!), now)));
  api.get("/broadcasts/{id}/recipients", ({ params }) =>
    read((db, now) => {
      const b = findBroadcast(db, params.id!);
      return { recipients: compute(b, now).recipients, excluded: b.excluded };
    }),
  );
  api.put("/broadcasts/{id}", ({ params, body }) =>
    change((db, now) => {
      const b = findBroadcast(db, params.id!);
      if (b.phase === "launched") conflict("a broadcast that has been sent or scheduled cannot be changed");
      const input = broadcastInput(db, body);
      Object.assign(b, input, { template_version: input.template_id ? findTemplate(db, input.template_id).version : null, updated_at: iso(now) });
      // Any change after submission needs a fresh review.
      if (b.phase !== "draft") {
        b.phase = "draft";
        b.review = null;
        b.submitted_at = null;
        b.submitted_by = "";
      }
      return outBroadcast(db, b, now);
    }),
  );
  api.delete("/broadcasts/{id}", ({ params }) =>
    change((db) => {
      const b = findBroadcast(db, params.id!);
      if (b.phase === "launched") conflict("a sent or scheduled broadcast is kept: cancel it instead");
      db.broadcasts = db.broadcasts.filter((x) => x.id !== b.id);
      return reply(204);
    }),
  );
  api.post("/broadcasts/{id}/submit", ({ params }) =>
    change((db, now) => {
      const b = findBroadcast(db, params.id!);
      if (b.phase !== "draft") conflict(`a ${b.phase.replace("_", " ")} broadcast cannot be submitted`);
      if (!needsApproval(b.priority, db.settings)) conflict(`${b.priority} broadcasts do not need approval: send it`);
      requireSendable(db, now, b, ["over_quota"]);
      b.phase = "pending_approval";
      b.submitted_at = iso(now);
      b.submitted_by = currentActor();
      b.review = null;
      return outBroadcast(db, b, now);
    }),
  );
  const decide = (decision: "approved" | "rejected") => ({ params, body }: { params: Record<string, string>; body: unknown }) =>
    change((db, now) => {
      const b = findBroadcast(db, params.id!);
      if (b.phase !== "pending_approval") conflict("only a broadcast awaiting approval can be decided");
      if (b.submitted_by === currentActor()) throw new MockError(403, "two-person rule: someone other than the submitter must approve");
      const comment = text(obj(body ?? {}).comment, "comment", 1000);
      if (decision === "rejected" && !comment) bad("say why the broadcast is rejected");
      b.review = { by: currentActor(), at: iso(now), comment, decision };
      b.phase = decision === "approved" ? "approved" : "draft";
      return outBroadcast(db, b, now);
    });
  api.post("/broadcasts/{id}/approve", decide("approved"));
  api.post("/broadcasts/{id}/reject", decide("rejected"));
  api.post("/broadcasts/{id}/send", ({ params }) =>
    change((db, now) => {
      const b = findBroadcast(db, params.id!);
      if (b.phase === "launched") conflict("the broadcast has already been sent or scheduled");
      if (b.phase === "pending_approval") conflict("the broadcast is waiting for approval");
      if (needsApproval(b.priority, db.settings) && b.phase !== "approved") conflict(`${b.priority} broadcasts must be approved before sending`);
      requireSendable(db, now, b);
      launch(db, b, b.scheduled_at ? Date.parse(b.scheduled_at) : now, now, currentActor());
      return outBroadcast(db, b, now);
    }),
  );
  api.post("/broadcasts/{id}/test", ({ params, body }) =>
    change((db, now) => {
      const b = findBroadcast(db, params.id!);
      const x = obj(body);
      const channel = oneOf(x.channel, CHANNEL_KINDS, "channel");
      const to = text(x.to, "to");
      if (!b.channels.includes(channel)) bad(`the broadcast does not use ${channel}`);
      if (!validAddress(channel, to)) bad(`to is not a valid ${channel} address`);
      const ch = db.channels.find((c) => c.id === channel)!;
      if (ch.status !== "connected") conflict(`the ${channel} channel is not connected`);
      return { ok: true, detail: "", at: iso(now) };
    }),
  );
  api.post("/broadcasts/{id}/cancel", ({ params }) =>
    change((db, now) => {
      const b = findBroadcast(db, params.id!);
      const status = compute(b, now).status;
      if (status !== "scheduled" && status !== "sending") conflict(`a ${status} broadcast cannot be cancelled`);
      b.cancelled_at = iso(now);
      b.cancelled_by = currentActor();
      b.entries = b.entries.filter((e) => !e.fallback_of || e.attempts[0]!.start <= now);
      return outBroadcast(db, b, now);
    }),
  );
  api.post("/broadcasts/{id}/retry", ({ params }) =>
    change((db, now) => {
      const b = findBroadcast(db, params.id!);
      if (b.phase !== "launched") conflict("only a sent broadcast can be retried");
      const c = compute(b, now);
      const failed = c.recipients.filter((r) => r.status === "failed" && r.retryable);
      if (failed.length === 0) conflict("no failed message can be retried");
      const channels = new Set(failed.map((r) => r.channel));
      const info = allChannels(db, now);
      for (const ch of channels) if (info.find((x) => x.id === ch)?.status !== "connected") conflict(`the ${ch} channel is not connected`);
      for (const r of failed) {
        const e = b.entries.find((x) => x.id === r.id)!;
        e.attempts.push({ start: now, n: e.attempts.length + 1 });
      }
      b.cancelled_at = null;
      return { retried: failed.length, broadcast: outBroadcast(db, b, now) };
    }),
  );

  // Replies
  api.get("/replies", () => read((db) => ({ replies: [...db.replies].sort((a, b) => Date.parse(b.received_at) - Date.parse(a.received_at)).map((r) => outReply(db, r)) })));
  api.put("/replies/{id}", ({ params, body }) =>
    change((db, now) => {
      const r = db.replies.find((x) => x.id === params.id) ?? notFound(`reply ${params.id}`);
      const handled = obj(body).handled === true;
      r.handled = handled;
      r.handled_by = handled ? currentActor() : "";
      r.handled_at = handled ? iso(now) : null;
      return outReply(db, r);
    }),
  );

  return api;
}

export function resetBroadcastMock() {
  store.reset();
}

registerMockApi(buildBroadcastMock());
