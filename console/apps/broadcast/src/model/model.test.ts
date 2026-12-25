import { describe, expect, it } from "vitest";
import type { Contact, Settings } from "../api/schemas";
import { addressFor, formatPhone, isTelegram, missingFields, normalisePhone } from "./address";
import { exclusionFor, matchesRules, suppressedSet } from "./audience";
import { capXml, capTime } from "./cap";
import { sendChecks } from "./checks";
import { guessMapping, parseCsv, toCsv } from "./csv";
import { entryState, outcome, type Entry } from "./delivery";
import { findDuplicates } from "./duplicates";
import { broadcastVariables, pickVariant, render, smsCount, variablesIn } from "./template";
import { dayStart, releaseTime, zonedToEpoch } from "./time";

const contact = (over: Partial<Contact> = {}): Contact => ({
  name: "",
  id: "c1",
  display_name: "Sri Wahyuni",
  organisation_id: "o1",
  organisation_name: "Village",
  role: "Head",
  region: "Village 1",
  language: "id",
  phones: [{ label: "mobile", number: "+6281200001001" }],
  emails: [],
  whatsapp: "+6281200001001",
  telegram: "",
  notes: "",
  groups: [],
  consent: {},
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  updated_by: "",
  ...over,
});

describe("addresses", () => {
  it("reads Indonesian phone forms as E.164 and formats them back", () => {
    expect(normalisePhone("0812-0000-1234")).toBe("+6281200001234");
    expect(normalisePhone("62 812 0000 1234")).toBe("+6281200001234");
    expect(normalisePhone("+62 (812) 0000-1234")).toBe("+6281200001234");
    expect(normalisePhone("12")).toBeNull();
    expect(formatPhone("+6281200001234")).toBe("+62 812-0000-1234");
  });
  it("knows Telegram names and chat ids", () => {
    expect(isTelegram("@rina_kusuma")).toBe(true);
    expect(isTelegram("@ab")).toBe(false);
    expect(isTelegram("123456789")).toBe(true);
  });
  it("sends SMS to the mobile number and lists missing channel settings", () => {
    expect(addressFor(contact({ phones: [{ label: "work", number: "+62274" }, { label: "mobile", number: "+6281200001" }] }), "sms")).toBe("+6281200001");
    expect(missingFields("telegram", { bot_username: "@bot" }, [])).toEqual(["bot_token"]);
  });
});

describe("templates", () => {
  it("finds variables and fills them, showing what is missing", () => {
    expect(variablesIn("Hi {{name}}, level {{ level }} {{name}}")).toEqual(["name", "level"]);
    expect(render("{{name}}: {{level}}", { name: "Sri" })).toBe("Sri: [level]");
    expect(broadcastVariables([{ language: "id", email_subject: "{{volcano}}", email_body: "{{name}}", whatsapp_body: "", sms_body: "{{level}}", telegram_body: "" }], ["sms"])).toEqual(["level"]);
  });
  it("counts SMS segments in GSM-7 and UCS-2", () => {
    expect(smsCount("a".repeat(160))).toMatchObject({ encoding: "gsm7", segments: 1 });
    expect(smsCount("a".repeat(161))).toMatchObject({ segments: 2 });
    expect(smsCount("€").units).toBe(2);
    expect(smsCount("Status naik – waspada")).toMatchObject({ encoding: "ucs2", segments: 1 });
    expect(smsCount("ş".repeat(71)).segments).toBe(2);
  });
  it("chooses the contact's language unless one is forced", () => {
    const vs = [{ language: "id" as const }, { language: "en" as const }];
    expect(pickVariant(vs, "auto", "en")!.language).toBe("en");
    expect(pickVariant(vs, "id", "en")!.language).toBe("id");
    expect(pickVariant([{ language: "id" as const }], "auto", "en")!.language).toBe("id");
  });
});

describe("audience", () => {
  it("matches segment rules: AND across rules, OR within one", () => {
    const orgs = new Map([["o1", { id: "o1", type: "village" } as never]]);
    const c = contact();
    expect(matchesRules(c, { regions: ["Village 1", "Village 3"], org_types: ["village"], organisations: [], languages: [], groups: [], has_channel: ["whatsapp"] }, orgs)).toBe(true);
    expect(matchesRules(c, { regions: ["Village 1"], org_types: ["school"], organisations: [], languages: [], groups: [], has_channel: [] }, orgs)).toBe(false);
    expect(matchesRules(c, { regions: [], org_types: [], organisations: [], languages: [], groups: [], has_channel: [] }, orgs)).toBe(false);
  });
  it("leaves people out for the right reason, opt-out first", () => {
    const wa = { id: "whatsapp" as const, requires_opt_in: true };
    expect(exclusionFor(contact(), wa, new Set())).toBe("no_opt_in");
    expect(exclusionFor(contact({ consent: { whatsapp: { status: "opted_out", at: "", source: "manual" } } }), wa, new Set())).toBe("opted_out");
    expect(exclusionFor(contact({ consent: { whatsapp: { status: "opted_in", at: "", source: "manual" } } }), wa, suppressedSet([{ channel: "whatsapp", address: "0812-0000-1001" }]))).toBe("suppressed");
    expect(exclusionFor(contact({ whatsapp: "" }), wa, new Set())).toBe("no_address");
    expect(exclusionFor(contact(), { id: "sms", requires_opt_in: false }, new Set())).toBeNull();
  });
});

describe("csv", () => {
  it("parses quotes, semicolons and round-trips", () => {
    expect(parseCsv('name;note\r\n"Sri; W";"said ""ok"""\r\n')).toEqual([
      ["name", "note"],
      ["Sri; W", 'said "ok"'],
    ]);
    const rows = [["a", 'b,"c"'], ["1", "x\ny"]];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
  it("guesses columns in English and Indonesian", () => {
    expect(guessMapping(["Nama", "Instansi", "No HP", "Surel", "WA", "Grup", "Unknown"])).toEqual(["display_name", "organisation", "phone", "email", "whatsapp", "groups", ""]);
  });
});

describe("duplicates", () => {
  it("clusters records sharing a phone or an email, and skips dismissed pairs", () => {
    const a = contact({ id: "a" });
    const b = contact({ id: "b", display_name: "Ibu Sri Wahyuni" });
    const c = contact({ id: "c", display_name: "Other", phones: [], whatsapp: "", emails: [{ label: "work", address: "x@example.org" }] });
    const d = contact({ id: "d", display_name: "Another", phones: [], whatsapp: "", emails: [{ label: "work", address: "X@example.org" }] });
    const found = findDuplicates([a, b, c, d]);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ contacts: ["a", "b"] });
    expect(found[0]!.reasons).toContain("same_phone");
    expect(found[0]!.reasons).toContain("similar_name");
    expect(findDuplicates([a, b], new Set(["a|b"]))).toHaveLength(0);
  });
});

describe("delivery", () => {
  const e: Entry = { id: "x", contact_id: "c9", display_name: "", organisation_name: "", channel: "whatsapp", address: "", language: "id", index: 3, attempts: [{ start: 1_000_000, n: 1 }], fallback_of: null, ack_expected: true };
  it("is deterministic and advances with time", () => {
    const o = outcome("b1", e, e.attempts[0]!, 40, true);
    expect(outcome("b1", e, e.attempts[0]!, 40, true)).toEqual(o);
    expect(o.sendAt).toBeGreaterThanOrEqual(1_000_000 + 4500);
    expect(entryState("b1", e, 40, true, null, 1_000_000).status).toBe("queued");
    const late = entryState("b1", e, 40, true, null, 1_000_000 + 86_400_000);
    expect(["delivered", "read", "failed"]).toContain(late.status);
    expect(late.settledAt).not.toBeNull();
  });
  it("fails some messages with channel reasons across many recipients", () => {
    const states = Array.from({ length: 400 }, (_, i) => entryState("b2", { ...e, contact_id: `c${i}`, index: i }, 6000, false, null, 1e13));
    const failed = states.filter((s) => s.status === "failed");
    expect(failed.length).toBeGreaterThan(10);
    expect(failed.length).toBeLessThan(80);
    expect(new Set(failed.map((s) => s.reason)).size).toBeGreaterThan(1);
  });
  it("cancels what had not left when cancelled", () => {
    const s = entryState("b1", { ...e, index: 1000 }, 40, false, 1_000_500, 2_000_000_000);
    expect(s.status).toBe("cancelled");
  });
});

describe("time", () => {
  const q: Settings["quiet_hours"] = { enabled: true, start: "21:00", end: "06:00", timezone: "Asia/Jakarta" };
  it("holds routine messages in quiet hours until they end, never warnings", () => {
    const at = zonedToEpoch("2026-12-01", "23:30", "Asia/Jakarta");
    expect(releaseTime(at, q, "routine")).toBe(zonedToEpoch("2026-12-02", "06:00", "Asia/Jakarta"));
    expect(releaseTime(at, q, "warning")).toBe(at);
    expect(releaseTime(zonedToEpoch("2026-12-01", "12:00", "Asia/Jakarta"), q, "routine")).toBe(zonedToEpoch("2026-12-01", "12:00", "Asia/Jakarta"));
    expect(dayStart(zonedToEpoch("2026-12-01", "23:59", "Asia/Jakarta"))).toBe(zonedToEpoch("2026-12-01", "00:00", "Asia/Jakarta"));
  });
});

describe("send checks and CAP", () => {
  const settings: Settings = { quiet_hours: { enabled: false, start: "21:00", end: "06:00", timezone: "UTC" }, approval_priorities: ["warning"], default_timezone: "UTC", retention_days: 365, stop_keywords: ["STOP"], ack_keywords: [] };
  const draft = {
    title: "T",
    priority: "warning" as const,
    cap: null,
    audience: { groups: [], organisations: [], contacts: [], exclude: [] },
    channels: ["whatsapp" as const],
    fallback_sms: false,
    template_id: null,
    language_mode: "auto" as const,
    content: [{ language: "id" as const, email_subject: "", email_body: "", whatsapp_body: "{{level}}", whatsapp_approval: "approved" as const, whatsapp_reason: "", sms_body: "", telegram_body: "" }],
    variables: {},
    request_ack: false,
    scheduled_at: null,
    timezone: "UTC",
  };
  it("lists what blocks sending", () => {
    const codes = sendChecks(draft, { preview: null, channels: [], template: null, settings, now: Date.now() }).map((c) => c.code);
    expect(codes).toEqual(expect.arrayContaining(["channel_not_connected", "whatsapp_needs_template", "missing_variable", "cap_incomplete", "needs_approval"]));
  });
  it("writes a CAP 1.2 alert", () => {
    const xml = capXml(
      { ...draft, name: "//broadcast.openkaldera.org/broadcasts/b1", id: "b1", status: "sent", cap: { event: "Volcanic activity", severity: "severe", urgency: "expected", certainty: "observed", area: "5 km", expires: "2026-12-02T00:00:00.000Z", instruction: "" }, template_version: null, held_until: null, created_at: "", created_by: "", updated_at: "2026-12-01T00:00:00Z", submitted_at: null, submitted_by: "", review: null, sent_at: "2026-12-01T01:00:00.000Z", sent_by: "", cancelled_at: null, cancelled_by: "", recipient_count: 0, stats: {}, totals: { total: 0, queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, cancelled: 0, excluded: 0 }, acknowledged: 0, replies: 0, variables: { level: "III" } },
      "warnings@example.org",
      "Observatory",
    );
    expect(xml).toContain('<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">');
    expect(xml).toContain("<severity>Severe</severity>");
    expect(xml).toContain("<sent>2026-12-01T01:00:00+00:00</sent>");
    expect(xml).toContain("<description>III</description>");
    expect(capTime("2026-12-01T01:02:03.456Z")).toBe("2026-12-01T01:02:03+00:00");
  });
});
