import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { enrolResultSchema, mfaChallengeSchema, mfaVerify, myMfaSchema, totpDigits } from "./mfa";
import { mfaErrorText } from "./MfaParts";
import { loginResponseSchema } from "./schemas";
import { PasskeyCancelled } from "./webauthn";
import { setLocale } from "@openkaldera/i18n";

const grant = { token: "t", expires_at: "2026-12-20T10:00:00Z", subject: "ana@obs", principal: "user:ana@obs" };

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("login response", () => {
  it("is a session when no second step is needed", () => {
    const r = loginResponseSchema.parse({ ...grant, amr: ["pwd"], auth_time: "2026-12-20T02:00:00Z" });
    expect("mfa" in r).toBe(false);
    expect(r).toMatchObject({ token: "t", amr: ["pwd"] });
  });

  it("is a verify step with the enrolled methods", () => {
    const r = loginResponseSchema.parse({ mfa: "verify", ticket: "tk", ticket_expires_at: "2026-12-20T02:10:00Z", methods: ["webauthn", "totp", "recovery"] });
    expect(r).toEqual({ mfa: "verify", ticket: "tk", ticket_expires_at: "2026-12-20T02:10:00Z", methods: ["webauthn", "totp", "recovery"] });
  });

  it("is an enrol step when MFA is required and nothing is set up", () => {
    const r = loginResponseSchema.parse({ mfa: "enrol", ticket: "tk", ticket_expires_at: "x", methods: null });
    expect(r).toMatchObject({ mfa: "enrol", methods: [] });
  });

  it("refuses an unknown step", () => {
    expect(loginResponseSchema.safeParse({ mfa: "sms", ticket: "tk", ticket_expires_at: "x" }).success).toBe(false);
  });

  it("an older grant without amr still parses", () => {
    expect(loginResponseSchema.parse(grant)).toMatchObject({ amr: [], auth_time: "" });
  });
});

describe("MFA documents", () => {
  it("fills the defaults of the person's MFA state", () => {
    const m = myMfaSchema.parse({ enrolled: false, required: true, policy: "", passkeys: null, totp: null });
    expect(m).toEqual({ enrolled: false, required: true, policy: "optional", recent: false, passkeys_available: false, passkeys: [], totp: null, recovery_codes_remaining: 0 });
  });

  it("reads passkeys and the authenticator app", () => {
    const m = myMfaSchema.parse({
      enrolled: true,
      required: false,
      policy: "required",
      recent: true,
      passkeys_available: true,
      passkeys: [{ id: "pk-12", name: "YubiKey 5", created_at: "2026-12-01T00:00:00Z", last_used_at: null, synced: false }],
      totp: { created_at: "2026-12-02T00:00:00Z" },
      recovery_codes_remaining: 8,
    });
    expect(m.policy).toBe("required");
    expect(m.passkeys[0]).toEqual({ id: "pk-12", name: "YubiKey 5", created_at: "2026-12-01T00:00:00Z", last_used_at: null, synced: false });
    expect(m.totp).toEqual({ created_at: "2026-12-02T00:00:00Z", last_used_at: null });
  });

  it("an enrolment returns codes and a session only when they apply", () => {
    expect(enrolResultSchema.parse({})).toEqual({ recovery_codes: [], grant: null });
    expect(enrolResultSchema.parse({ recovery_codes: ["abcd-efgh-ijkl"], grant })).toMatchObject({ recovery_codes: ["abcd-efgh-ijkl"], grant: { token: "t" } });
  });

  it("a challenge without passkeys has no webauthn options", () => {
    expect(mfaChallengeSchema.parse({ challenge_id: "c", methods: ["totp"] }).webauthn).toBeNull();
  });

  it("keeps only the digits of a typed code", () => {
    expect(totpDigits(" 123 456 ")).toBe("123456");
    expect(totpDigits("1234567")).toBe("123456");
  });
});

describe("verify", () => {
  it("sends a TOTP code with the ticket", async () => {
    const fetch = vi.fn(async () => Response.json({ ...grant, amr: ["pwd", "mfa", "otp"] }));
    vi.stubGlobal("fetch", fetch);
    const g = await mfaVerify({ method: "totp", code: "123456" }, "tk");
    expect(g.amr).toEqual(["pwd", "mfa", "otp"]);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/iam/v1/auth/mfa/verify");
    expect(JSON.parse(String(init.body))).toEqual({ ticket: "tk", method: "totp", code: "123456" });
  });

  it("signs the challenge with a passkey, without a ticket for a step-up", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ challenge_id: "ch1", methods: ["webauthn"], webauthn: { publicKey: { challenge: "AQID", rpId: "console.obs" } } }))
      .mockResolvedValueOnce(Response.json(grant));
    vi.stubGlobal("fetch", fetch);
    const assertion = { id: "k1", type: "public-key", response: { signature: "c2ln" } };
    const get = vi.fn(async () => ({ toJSON: () => assertion }));
    vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
    vi.stubGlobal("navigator", { ...navigator, credentials: { get, create: vi.fn() } });
    await mfaVerify({ method: "webauthn" });
    expect(JSON.parse(String((fetch.mock.calls[0]![1] as RequestInit).body))).toEqual({});
    const opts = (get.mock.calls[0] as unknown as [CredentialRequestOptions])[0].publicKey!;
    expect([...new Uint8Array(opts.challenge as ArrayBuffer)]).toEqual([1, 2, 3]);
    expect(JSON.parse(String((fetch.mock.calls[1]![1] as RequestInit).body))).toEqual({ method: "webauthn", challenge_id: "ch1", credential: assertion });
  });
});

describe("error text", () => {
  it("names each second-factor failure", () => {
    setLocale("en");
    expect(mfaErrorText(new ApiError(401, "x", "mfa_invalid"))).toMatch(/not accepted/);
    expect(mfaErrorText(new ApiError(401, "x", "ticket_expired"))).toMatch(/password again/);
    expect(mfaErrorText(new ApiError(409, "x", "mfa_last_factor"))).toMatch(/last second factor/);
    expect(mfaErrorText(new ApiError(429, "x", "", 30))).toMatch(/30 seconds/);
    expect(mfaErrorText(new ApiError(429, "x"))).toMatch(/Wait a little/);
    expect(mfaErrorText(new PasskeyCancelled())).toMatch(/prompt was closed/);
    expect(mfaErrorText(new ApiError(500, "boom"))).toBe("boom");
  });
});
