import { describe, expect, it } from "vitest";
import { ApiError, type AuthGrant, type LoginResponse } from "@openkaldera/sdk";
import { initialSignIn, signInReducer, ticketGone, type SignInEvent, type SignInState } from "./signInFlow";

const grant = (token: string): AuthGrant => ({ token, expires_at: "x", subject: "ana@obs", principal: "user:ana@obs", amr: ["pwd", "mfa", "hwk"], auth_time: "x" });
const login = (result: LoginResponse): SignInEvent => ({ type: "login", result });
const run = (...events: SignInEvent[]): SignInState => events.reduce(signInReducer, initialSignIn);

describe("sign-in steps", () => {
  it("a password alone is enough when no second factor is needed", () => {
    expect(run(login(grant("t1")))).toEqual({ step: "done", token: "t1" });
  });

  it("verify: the second factor gives the session", () => {
    const s = run(login({ mfa: "verify", ticket: "tk", ticket_expires_at: "x", methods: ["webauthn", "totp", "recovery"] }));
    expect(s).toEqual({ step: "verify", ticket: "tk", methods: ["webauthn", "totp", "recovery"] });
    expect(signInReducer(s, { type: "verified", grant: grant("t2") })).toEqual({ step: "done", token: "t2" });
  });

  it("enrol: choose, enrol, see the codes once, then the session", () => {
    let s = run(login({ mfa: "enrol", ticket: "tk", ticket_expires_at: "x", methods: ["webauthn", "totp"] }));
    expect(s).toMatchObject({ step: "enrol", method: null });
    s = signInReducer(s, { type: "choose", method: "totp" });
    expect(s).toMatchObject({ step: "enrol", method: "totp", ticket: "tk" });
    s = signInReducer(s, { type: "choose", method: null });
    expect(s).toMatchObject({ method: null });
    s = signInReducer(s, { type: "choose", method: "webauthn" });
    s = signInReducer(s, { type: "enrolled", result: { recovery_codes: ["a", "b"], grant: grant("t3") } });
    expect(s).toEqual({ step: "codes", codes: ["a", "b"], token: "t3" });
    expect(signInReducer(s, { type: "verified", grant: grant("other") })).toBe(s);
    expect(signInReducer(s, { type: "codesSaved" })).toEqual({ step: "done", token: "t3" });
  });

  it("an enrolment without codes goes straight on", () => {
    const s = run(login({ mfa: "enrol", ticket: "tk", ticket_expires_at: "x", methods: ["totp"] }), { type: "enrolled", result: { recovery_codes: [], grant: grant("t4") } });
    expect(s).toEqual({ step: "done", token: "t4" });
  });

  it("an enrolment without a session starts over", () => {
    const s = run(login({ mfa: "enrol", ticket: "tk", ticket_expires_at: "x", methods: ["totp"] }), { type: "enrolled", result: { recovery_codes: ["a"], grant: null } });
    expect(s).toEqual({ step: "password", expired: true });
  });

  it("restart returns to the password, saying why when the ticket ran out", () => {
    const s = run(login({ mfa: "verify", ticket: "tk", ticket_expires_at: "x", methods: ["totp"] }));
    expect(signInReducer(s, { type: "restart", expired: true })).toEqual({ step: "password", expired: true });
    expect(signInReducer(s, { type: "restart" })).toEqual({ step: "password", expired: undefined });
  });

  it("a temporary password is replaced first, then the sign-in goes on", () => {
    const s = run(login({ mfa: "password", ticket: "tk", ticket_expires_at: "x", methods: [] }));
    expect(s).toEqual({ step: "newPassword", ticket: "tk" });
    expect(signInReducer(s, login(grant("t5")))).toEqual({ step: "done", token: "t5" });
    expect(signInReducer(s, login({ mfa: "verify", ticket: "t2", ticket_expires_at: "x", methods: ["totp"] }))).toEqual({ step: "verify", ticket: "t2", methods: ["totp"] });
  });

  it("ignores events out of place", () => {
    expect(run({ type: "verified", grant: grant("x") })).toBe(initialSignIn);
    expect(run({ type: "codesSaved" })).toBe(initialSignIn);
    const s = run(login({ mfa: "verify", ticket: "tk", ticket_expires_at: "x", methods: ["totp"] }));
    expect(signInReducer(s, login(grant("again")))).toBe(s);
  });
});

describe("ticketGone", () => {
  it("is a 401 other than a wrong code", () => {
    expect(ticketGone(new ApiError(401, "x", "ticket_expired"))).toBe(true);
    expect(ticketGone(new ApiError(401, "too many"))).toBe(true);
    expect(ticketGone(new ApiError(401, "x", "mfa_invalid"))).toBe(false);
    expect(ticketGone(new ApiError(429, "x"))).toBe(false);
    expect(ticketGone(new Error("x"))).toBe(false);
  });
});
