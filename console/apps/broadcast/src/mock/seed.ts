import type { Audience, Cap, ChannelKind, Priority, Variant } from "../api/schemas";
import { dayStart } from "../model/time";
import type { Db, StoredBroadcast, StoredChannel, StoredContact, StoredTemplate } from "./db";
import { launch } from "./db";
import { GROUPS, ORGS, PEOPLE, TEMPLATES } from "./seedData";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/^(ibu|dr\.|akp|iptu|bripka)\s+/, "")
    .normalize("NFD")
    .replace(/[^a-z\s]/g, "")
    .trim()
    .split(/\s+/)
    .join(".");

export function seed(now: number): Db {
  const at = (ms: number) => new Date(now - ms).toISOString();
  const organisations = ORGS.map(([id, display_name, type, region], i) => ({
    id,
    display_name,
    type,
    region,
    phone: `+6227400000${String(10 + i).padStart(2, "0")}`,
    email: `info@${id.replace(/^org-/, "")}.example.org`,
    website: "",
    notes: "",
    created_at: at(200 * DAY),
    updated_at: at((30 + i) * DAY),
  }));
  const groups = [
    ...GROUPS.map(([id, display_name, colour, description]) => ({ id, display_name, colour, description, kind: "static" as const, rules: null, created_at: at(180 * DAY), updated_at: at(40 * DAY) })),
    {
      id: "g-krb3",
      display_name: "Hazard zone III villages",
      colour: "pink" as const,
      description: "Everyone living or working in the four villages closest to the summit.",
      kind: "dynamic" as const,
      rules: { regions: ["Village 1", "Village 6", "Village 3", "Village 7"], org_types: [], organisations: [], languages: [], groups: [], has_channel: [] },
      created_at: at(90 * DAY),
      updated_at: at(10 * DAY),
    },
    {
      id: "g-agencies-wa",
      display_name: "Agencies on WhatsApp",
      colour: "green" as const,
      description: "Government agency staff with a WhatsApp number.",
      kind: "dynamic" as const,
      rules: { regions: [], org_types: ["disaster_management" as const, "local_government" as const, "police" as const, "health" as const], organisations: [], languages: [], groups: [], has_channel: ["whatsapp" as const] },
      created_at: at(60 * DAY),
      updated_at: at(60 * DAY),
    },
    {
      id: "g-english",
      display_name: "English speakers",
      colour: "slate" as const,
      description: "Contacts who prefer messages in English.",
      kind: "dynamic" as const,
      rules: { regions: [], org_types: [], organisations: [], languages: ["en" as const], groups: [], has_channel: [] },
      created_at: at(60 * DAY),
      updated_at: at(60 * DAY),
    },
  ];
  const seen = new Map<string, number>();
  const contacts: StoredContact[] = PEOPLE.map((p, i) => {
    const org = organisations.find((o) => o.id === p.org)!;
    const n = String(1001 + i);
    // The deliberate duplicates share a number or an address with the first record.
    const key = slug(p.name);
    const first = seen.get(key);
    seen.set(key, first ?? i);
    const phoneNo = `+628120000${first !== undefined && p.name.startsWith("Ibu") ? String(1001 + first) : n}`;
    const emailUser = first !== undefined && !p.name.startsWith("Ibu") ? key : i === first || first === undefined ? key : `${key}${i}`;
    const consent: StoredContact["consent"] = {};
    for (const [ch, [s, source]] of Object.entries(p.consent ?? {}) as [ChannelKind, ["in" | "out", never]][]) {
      consent[ch] = { status: s === "in" ? "opted_in" : "opted_out", at: at((20 + ((i * 7) % 120)) * DAY), source };
    }
    return {
      id: `c-${n}`,
      display_name: p.name,
      organisation_id: org.id,
      role: p.role,
      region: p.region ?? org.region,
      language: p.lang ?? "id",
      phones: [{ label: "mobile", number: phoneNo }, ...(i % 5 === 0 ? [{ label: "work" as const, number: `+6227400001${n.slice(1)}` }] : [])],
      emails: p.email === false ? [] : [{ label: "work", address: `${emailUser}@${org.id.replace(/^org-/, "")}.example.org` }],
      whatsapp: p.wa === false ? "" : phoneNo,
      telegram: p.tg ?? "",
      notes: p.notes ?? "",
      groups: p.groups,
      consent,
      created_at: at((150 - i) * DAY),
      updated_at: at(((i * 3) % 40) * DAY + HOUR),
      updated_by: "ops.officer@example.org",
    };
  });

  const channels: StoredChannel[] = [
    channel("whatsapp", "connected", { phone_number: "+6281200000999", display_name: "Sample Observatory", phone_number_id: "109200000000001", business_account_id: "209200000000001" }, ["access_token"], 1000, 40, 420, true, at(3 * DAY), now),
    channel("email", "connected", { from_name: "Sample Volcano Observatory", from_address: "warnings@observatory.example.org", reply_to: "desk@observatory.example.org", smtp_host: "smtp.example.org", smtp_port: "587", smtp_username: "warnings" }, ["smtp_password"], 2000, 120, 0, false, at(20 * DAY), now),
    channel("sms", "connected", { provider: "Example SMS Gateway", sender_id: "KALDERA" }, ["api_key"], 150, 30, 350, false, at(12 * DAY), now, 72),
    channel("telegram", "not_configured", {}, [], 1000, 60, 0, false, null, now),
  ];

  const templates: StoredTemplate[] = TEMPLATES.map((t, i) => {
    const variants: Variant[] = t.variants.map((v) => ({
      language: v.language,
      email_subject: v.subject,
      email_body: v.email,
      whatsapp_body: v.wa,
      whatsapp_approval: v.wa_status,
      whatsapp_reason: v.wa_reason ?? "",
      sms_body: v.sms,
      telegram_body: v.tg,
    }));
    const version = 1 + (i % 3);
    return {
      id: t.id,
      display_name: t.name,
      purpose: t.purpose,
      priority: t.priority,
      status: t.status,
      version,
      variants: variants.map((v) => (v.whatsapp_approval === "pending" ? { ...v, wa_submitted_at: now + 10 * DAY } : v)),
      review: t.status === "approved" ? { by: "duty.reviewer@example.org", at: at((30 + i) * DAY), comment: "", decision: "approved" } : null,
      versions: Array.from({ length: version }, (_, k) => ({ version: k + 1, at: at((90 - k * 25 - i) * DAY), by: k % 2 ? "duty.reviewer@example.org" : "ops.officer@example.org", note: k === 0 ? "first version" : "wording" })),
      updated_at: at((30 + i) * DAY),
      updated_by: "ops.officer@example.org",
    };
  });

  const db: Db = {
    contacts,
    organisations,
    groups,
    channels,
    templates,
    broadcasts: [],
    replies: [],
    history: contacts.map((c) => ({ id: `h-created-${c.id}`, contact_id: c.id, at: c.created_at, kind: "created", actor: "ops.officer@example.org", fields: [], channel: null, status: "", source: "", broadcast_id: "", broadcast_title: "", text: "" })),
    dismissed: [],
    suppressions: [
      { name: "", id: "sup-1", channel: "email", address: "old.desk@kabar-town1.example.org", reason: "hard_bounce", note: "550 5.1.1 user unknown", created_at: at(40 * DAY), created_by: "system" },
      { name: "", id: "sup-2", channel: "sms", address: "+6281200009871", reason: "invalid_number", note: "", created_at: at(25 * DAY), created_by: "system" },
      { name: "", id: "sup-3", channel: "whatsapp", address: "+6281200001040", reason: "complaint", note: "Asked by phone not to be messaged on WhatsApp.", created_at: at(9 * DAY), created_by: "ops.officer@example.org" },
    ],
    settings: {
      quiet_hours: { enabled: true, start: "21:00", end: "06:00", timezone: "Asia/Jakarta" },
      approval_priorities: ["advisory", "warning", "emergency"],
      default_timezone: "Asia/Jakarta",
      retention_days: 365,
      stop_keywords: ["STOP", "BERHENTI", "UNSUBSCRIBE"],
      ack_keywords: ["1", "OK", "YA", "DITERIMA", "RECEIVED"],
    },
  };

  const tpl = (id: string) => db.templates.find((t) => t.id === id)!;
  const fill = (id: string, langs?: ("id" | "en")[]) => tpl(id).variants.filter((v) => !langs || langs.includes(v.language)).map(({ wa_submitted_at: _w, ...v }) => v as Variant);
  const levelVars = { volcano: "Gunung Contoh", level: "Level III (Siaga)", date: "25 Nov", time: "14.00 WIB", distance_km: "5" };
  const cap = (event: string, area: string, severity: Cap["severity"], expiresIn: number): Cap => ({ event, severity, urgency: "expected", certainty: "observed", area, expires: new Date(now + expiresIn).toISOString(), instruction: "" });

  const b = (x: {
    id: string;
    title: string;
    priority: Priority;
    channels: ChannelKind[];
    audience: Partial<Audience>;
    template: string | null;
    content: Variant[];
    variables?: Record<string, string>;
    ack?: boolean;
    cap?: Cap | null;
    fallback?: boolean;
    created: number;
  }): StoredBroadcast => ({
    id: x.id,
    title: x.title,
    priority: x.priority,
    cap: x.cap ?? null,
    audience: { groups: [], organisations: [], contacts: [], exclude: [], ...x.audience },
    channels: x.channels,
    fallback_sms: x.fallback ?? false,
    template_id: x.template,
    template_version: x.template ? tpl(x.template).version : null,
    language_mode: "auto",
    content: x.content,
    variables: x.variables ?? {},
    request_ack: x.ack ?? false,
    scheduled_at: null,
    timezone: "Asia/Jakarta",
    created_at: at(x.created),
    created_by: "ops.officer@example.org",
    updated_at: at(x.created),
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
  });
  const approve = (x: StoredBroadcast, ago: number) => {
    x.phase = "approved";
    x.submitted_at = at(ago + 20 * MIN);
    x.submitted_by = "ops.officer@example.org";
    x.review = { by: "duty.reviewer@example.org", at: at(ago + 5 * MIN), comment: "", decision: "approved" };
  };
  const send = (x: StoredBroadcast, ago: number) => {
    // Seeded history went out before the telegram bot was removed and before today's quiet hours applied.
    const quiet = db.settings.quiet_hours.enabled;
    db.settings.quiet_hours.enabled = false;
    launch(db, x, now - ago, now - ago, "ops.officer@example.org");
    db.settings.quiet_hours.enabled = quiet;
  };

  const level = b({ id: "bc-level3", title: "Gunung Contoh raised to Level III (Siaga)", priority: "warning", channels: ["whatsapp", "sms", "email"], audience: { groups: ["g-village-heads", "g-responders", "g-health", "g-schools", "g-leadership"] }, template: "tpl-level", content: fill("tpl-level"), variables: levelVars, ack: true, fallback: true, cap: cap("Volcanic activity", "Within 5 km of the summit: Village 1, Village 6, Village 3, Village 7", "severe", 30 * DAY), created: 6 * DAY + HOUR });
  approve(level, 6 * DAY);
  send(level, 6 * DAY);

  const meeting = b({ id: "bc-meeting", title: "Preparedness coordination meeting", priority: "routine", channels: ["email"], audience: { groups: ["g-leadership", "g-responders"] }, template: "tpl-meeting", content: fill("tpl-meeting"), variables: { volcano: "Gunung Contoh", date: "Thursday 21 Nov", time: "09.00 WIB", venue: "Regency hall, Town 1" }, created: 9 * DAY + HOUR });
  send(meeting, 9 * DAY);

  const ash = b({ id: "bc-ash-west", title: "Ash fall advisory, western slope", priority: "advisory", channels: ["whatsapp", "email"], audience: { groups: ["g-krb3", "g-media"] }, template: "tpl-ash", content: fill("tpl-ash", ["id"]), variables: { area: "Village 1 and Village 3", date: "29 Nov" }, created: 2 * DAY + HOUR });
  ash.language_mode = "id";
  approve(ash, 2 * DAY);
  send(ash, 2 * DAY);

  const tg = b({ id: "bc-telegram", title: "Daily activity update (Telegram)", priority: "routine", channels: ["telegram"], audience: { groups: ["g-staff", "g-media"] }, template: null, content: [{ ...fill("tpl-level", ["id"])[0]!, telegram_body: "Pembaruan harian: aktivitas Gunung Contoh masih tinggi. Status tetap Level III (Siaga)." }], created: 12 * DAY + HOUR });
  tg.language_mode = "id";
  send(tg, 12 * DAY);
  for (const e of tg.entries) (e as { forced?: string }).forced = "provider_auth";

  const drill = b({ id: "bc-drill-live", title: "Evacuation drill reminder", priority: "routine", channels: ["whatsapp", "sms", "email"], audience: { groups: ["g-krb3", "g-schools"] }, template: "tpl-drill", content: fill("tpl-drill").map((v) => ({ ...v, whatsapp_body: "" })), variables: { area: "Village 1", date: "Saturday 7 Dec", time: "08.00 WIB", venue: "Village 1 village field" }, created: HOUR });
  drill.channels = ["sms", "email"];
  send(drill, 25_000);

  const scheduled = b({ id: "bc-drill-sat", title: "Drill day: sirens will sound", priority: "routine", channels: ["sms", "email"], audience: { groups: ["g-krb3"] }, template: "tpl-drill", content: fill("tpl-drill"), variables: { area: "Village 1", date: "Saturday 7 Dec", time: "08.00 WIB", venue: "Village 1 village field" }, created: 3 * HOUR });
  scheduled.scheduled_at = new Date(dayStart(now + 2 * DAY) + 7 * HOUR + 30 * MIN).toISOString();
  {
    const quiet = db.settings.quiet_hours.enabled;
    db.settings.quiet_hours.enabled = false;
    launch(db, scheduled, Date.parse(scheduled.scheduled_at), now - 2 * HOUR, "ops.officer@example.org");
    db.settings.quiet_hours.enabled = quiet;
  }

  const cancelled = b({ id: "bc-moved", title: "Meeting moved to Friday", priority: "routine", channels: ["email"], audience: { groups: ["g-leadership"] }, template: null, content: [{ ...fill("tpl-meeting", ["id"])[0]!, email_subject: "Rapat dipindah ke Jumat", email_body: "Yth. {{name}},\n\nRapat koordinasi dipindah ke hari Jumat pada jam yang sama." }], created: 5 * DAY });
  cancelled.language_mode = "id";
  cancelled.scheduled_at = new Date(now - 4 * DAY).toISOString();
  launch(db, cancelled, now - 4 * DAY, now - 5 * DAY, "ops.officer@example.org");
  cancelled.cancelled_at = new Date(now - 4 * DAY - 3 * HOUR).toISOString();
  cancelled.cancelled_by = "ops.officer@example.org";

  const pending = b({ id: "bc-ash-update", title: "Ash fall advisory update, Village 6", priority: "advisory", channels: ["whatsapp", "sms"], audience: { groups: ["g-krb3", "g-volunteers"], exclude: [] }, template: "tpl-ash", content: fill("tpl-ash", ["id"]), variables: { area: "Village 6", date: "today" }, created: 40 * MIN });
  pending.language_mode = "id";
  pending.phase = "pending_approval";
  pending.submitted_at = at(30 * MIN);
  pending.submitted_by = "ops.officer@example.org";

  const draft = b({ id: "bc-monthly", title: "November activity summary", priority: "routine", channels: ["email"], audience: { groups: ["g-leadership", "g-media"] }, template: "tpl-monthly", content: fill("tpl-monthly"), variables: { volcano: "Gunung Contoh", date: "November" }, created: 2 * HOUR });
  draft.language_mode = "auto";

  db.broadcasts = [drill, pending, draft, scheduled, ash, level, cancelled, meeting, tg];
  return db;
}

function channel(
  id: ChannelKind,
  status: StoredChannel["status"],
  config: Record<string, string>,
  secrets: string[],
  daily_quota: number,
  rate_per_minute: number,
  cost: number,
  requires_opt_in: boolean,
  tested: string | null,
  now: number,
  baseUsed = 0,
): StoredChannel {
  return {
    id,
    status,
    status_detail: "",
    config,
    secrets: Object.fromEntries(secrets.map((s) => [s, "stored"])),
    secrets_set: secrets,
    daily_quota,
    rate_per_minute,
    cost_per_message: cost,
    currency: "IDR",
    requires_opt_in,
    last_test: tested ? { at: tested, to: id === "email" ? "desk@observatory.example.org" : "+6281200001006", ok: true, detail: "" } : null,
    updated_at: tested ?? new Date(now - 100 * 86_400_000).toISOString(),
    base_used: baseUsed,
    base_day: dayStart(now),
  };
}
