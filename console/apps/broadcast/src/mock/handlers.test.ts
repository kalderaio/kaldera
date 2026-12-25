import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildBroadcastMock, resetBroadcastMock } from "./handlers";
import { setMockActor } from "./db";

const api = buildBroadcastMock();
const P = "/api/broadcast/v1";

async function call(method: string, path: string, body?: unknown) {
  const res = await api.handle(P + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

const draft = (over: Record<string, unknown> = {}) => ({
  title: "Test",
  priority: "routine",
  audience: { groups: ["g-staff"], organisations: [], contacts: [], exclude: [] },
  channels: ["email"],
  fallback_sms: false,
  template_id: null,
  language_mode: "auto",
  content: [
    { language: "id", email_subject: "Halo {{name}}", email_body: "Isi {{level}}", whatsapp_body: "", sms_body: "", telegram_body: "" },
    { language: "en", email_subject: "Hello {{name}}", email_body: "Body {{level}}", whatsapp_body: "", sms_body: "", telegram_body: "" },
  ],
  variables: { level: "III" },
  request_ack: false,
  scheduled_at: null,
  timezone: "Asia/Jakarta",
  cap: null,
  ...over,
});

beforeEach(() => {
  resetBroadcastMock();
  setMockActor("admin@kaldera.local");
  vi.useRealTimers();
});

describe("contacts", () => {
  it("validates and normalises addresses", async () => {
    const bad = await call("POST", "/contacts", { display_name: "X", phones: [{ label: "mobile", number: "abc" }] });
    expect(bad.status).toBe(422);
    const ok = await call("POST", "/contacts", { display_name: "Tes", phones: [{ label: "mobile", number: "0812-0000-7777" }], whatsapp: "0812 0000 7777", consent: { whatsapp: { status: "opted_in", source: "verbal" } } });
    expect(ok.status).toBe(201);
    expect(ok.body.phones[0].number).toBe("+6281200007777");
    expect(ok.body.consent.whatsapp.status).toBe("opted_in");
    expect(ok.body.name).toMatch(/contacts\//);
  });

  it("finds the seeded duplicates and merges them, keeping the newest consent", async () => {
    const d = await call("GET", "/contacts/duplicates");
    expect(d.body.duplicates.length).toBeGreaterThanOrEqual(2);
    const [primary, other] = d.body.duplicates[0].contacts;
    const merged = await call("POST", "/contacts/merge", { primary, others: [other] });
    expect(merged.status).toBe(200);
    expect((await call("GET", `/contacts/${other}`)).status).toBe(404);
    const after = await call("GET", "/contacts/duplicates");
    expect(after.body.duplicates.length).toBe(d.body.duplicates.length - 1);
  });

  it("records consent changes in the activity timeline", async () => {
    await call("PUT", "/contacts/c-1001/consent/sms", { status: "opted_out", source: "verbal" });
    const a = await call("GET", "/contacts/c-1001/activity");
    expect(a.body.activity.some((x: { kind: string; channel: string }) => x.kind === "consent" && x.channel === "sms")).toBe(true);
    expect(a.body.activity.some((x: { kind: string }) => x.kind === "message")).toBe(true);
  });

  it("imports rows, skipping duplicates and creating organisations and groups", async () => {
    const row = (n: number, phone: string) => ({ row: n, display_name: `Import ${n}`, organisation_name: "New Org", role: "", region: "", language: "id", phones: [{ label: "mobile", number: phone }], emails: [], whatsapp: "", telegram: "", notes: "", group_names: ["New group"] });
    const r = await call("POST", "/contacts/import", { contacts: [row(1, "+6281200005551"), row(2, "+6281200001001"), { ...row(3, "nope") }], on_duplicate: "skip", consent: { channels: ["sms"], source: "import" } });
    expect(r.body).toMatchObject({ created: 1, skipped: 1 });
    expect(r.body.errors[0].row).toBe(3);
    const groups = await call("GET", "/groups");
    expect(groups.body.groups.some((g: { display_name: string; member_count: number }) => g.display_name === "New group" && g.member_count === 1)).toBe(true);
  });

  it("bulk-labels and bulk-deletes", async () => {
    const r = await call("POST", "/contacts/batch-update", { ids: ["c-1001", "c-1002"], add_groups: ["g-media"], remove_groups: [] });
    expect(r.body.updated).toBe(2);
    expect((await call("POST", "/contacts/batch-update", { ids: ["c-1001"], add_groups: ["g-krb3"], remove_groups: [] })).status).toBe(422);
    const d = await call("POST", "/contacts/batch-delete", { ids: ["c-1001", "c-1002"] });
    expect(d.body.deleted).toBe(2);
  });
});

describe("segments", () => {
  it("counts members of a dynamic segment by its rules", async () => {
    const g = await call("GET", "/groups/g-english");
    expect(g.body.member_count).toBe(2);
    const empty = await call("POST", "/groups", { display_name: "Nothing", kind: "dynamic", rules: {} });
    expect(empty.status).toBe(422);
  });
});

describe("broadcasts", () => {
  it("sends a routine broadcast, and delivery advances with time", async () => {
    // Routine broadcasts wait out quiet hours, so send at midday in the policy's time zone (UTC+7).
    const midday = new Date();
    midday.setUTCHours(5, 0, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(midday);
    const created = await call("POST", "/broadcasts", draft());
    expect(created.body.status).toBe("draft");
    const sent = await call("POST", `/broadcasts/${created.body.id}/send`);
    expect(sent.status).toBe(200);
    expect(["sending", "scheduled"]).toContain(sent.body.status);
    expect(sent.body.totals.total).toBeGreaterThan(0);
    vi.setSystemTime(midday.getTime() + 2 * 86_400_000);
    const later = await call("GET", `/broadcasts/${created.body.id}`);
    expect(["sent", "failed"]).toContain(later.body.status);
    expect(later.body.totals.delivered + later.body.totals.failed).toBe(later.body.totals.total);
  });

  it("refuses to send with a missing variable or no content", async () => {
    const b = await call("POST", "/broadcasts", draft({ variables: {} }));
    const r = await call("POST", `/broadcasts/${b.body.id}/send`);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/missing_variable/);
  });

  it("needs a pre-approved WhatsApp template", async () => {
    const b = await call("POST", "/broadcasts", draft({ channels: ["whatsapp"], content: [{ language: "id", email_subject: "", email_body: "", whatsapp_body: "Halo", sms_body: "", telegram_body: "" }], language_mode: "id" }));
    const r = await call("POST", `/broadcasts/${b.body.id}/send`);
    expect(r.body.error).toMatch(/whatsapp_needs_template/);
  });

  it("applies the two-person rule to advisories", async () => {
    const b = await call("POST", "/broadcasts", draft({ priority: "advisory" }));
    expect((await call("POST", `/broadcasts/${b.body.id}/send`)).status).toBe(409);
    expect((await call("POST", `/broadcasts/${b.body.id}/submit`)).body.status).toBe("pending_approval");
    expect((await call("POST", `/broadcasts/${b.body.id}/approve`)).status).toBe(403);
    setMockActor("duty.reviewer@example.org");
    expect((await call("POST", `/broadcasts/${b.body.id}/approve`)).body.status).toBe("approved");
    setMockActor("admin@kaldera.local");
    expect((await call("POST", `/broadcasts/${b.body.id}/send`)).status).toBe(200);
  });

  it("requires CAP details on warnings", async () => {
    const b = await call("POST", "/broadcasts", draft({ priority: "warning" }));
    const r = await call("POST", `/broadcasts/${b.body.id}/submit`);
    expect(r.body.error).toMatch(/cap_incomplete/);
  });

  it("cancels a scheduled broadcast and keeps it", async () => {
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const b = await call("POST", "/broadcasts", draft({ scheduled_at: at }));
    const s = await call("POST", `/broadcasts/${b.body.id}/send`);
    expect(s.body.status).toBe("scheduled");
    const c = await call("POST", `/broadcasts/${b.body.id}/cancel`);
    expect(c.body.status).toBe("cancelled");
    expect((await call("DELETE", `/broadcasts/${b.body.id}`)).status).toBe(409);
  });

  it("previews the audience with exclusions per channel", async () => {
    const r = await call("POST", "/audience/preview", { audience: { groups: ["g-village-heads"] }, channels: ["whatsapp", "email"], content: [], language_mode: "auto" });
    expect(r.body.contacts).toBeGreaterThan(5);
    expect(r.body.channels.whatsapp.no_opt_in + r.body.channels.whatsapp.no_address).toBeGreaterThan(0);
    expect(r.body.channels.email.no_address).toBeGreaterThan(0);
  });
});

describe("templates", () => {
  it("bumps the version on edit, resets WhatsApp approval of a changed body, and reviews by someone else", async () => {
    const t = (await call("GET", "/templates/tpl-level")).body;
    const variants = t.variants.map((v: Record<string, string>, i: number) => ({ ...v, whatsapp_body: i === 0 ? v.whatsapp_body + " Terima kasih." : v.whatsapp_body }));
    const u = await call("PUT", "/templates/tpl-level", { ...t, variants });
    expect(u.body.version).toBe(t.version + 1);
    expect(u.body.status).toBe("draft");
    expect(u.body.variants[0].whatsapp_approval).toBe("not_submitted");
    expect(u.body.variants[1].whatsapp_approval).toBe("approved");
    await call("POST", "/templates/tpl-level/submit");
    expect((await call("POST", "/templates/tpl-level/approve")).status).toBe(403);
  });
});

describe("channels", () => {
  it("connects a channel once its required settings and secrets are given, never returning secrets", async () => {
    const r = await call("PUT", "/channels/telegram", { config: { bot_username: "@sample_bot" }, secrets: { bot_token: "123:abc" }, daily_quota: 500, rate_per_minute: 30, requires_opt_in: false });
    expect(r.body.status).toBe("connected");
    expect(JSON.stringify(r.body)).not.toContain("123:abc");
    expect(r.body.secrets_set).toEqual(["bot_token"]);
    expect((await call("POST", "/channels/telegram/test", { to: "@someone_here" })).body.ok).toBe(true);
  });
});
