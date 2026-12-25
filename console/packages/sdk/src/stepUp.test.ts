import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError, apiFetch, getToken, requestStepUp, setStepUpHandler, setToken } from "./api";

const mfaRequired = () =>
  new Response(JSON.stringify({ error: "confirm it is you", code: "mfa_required", max_age: 600 }), {
    status: 403,
    headers: { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer error="insufficient_user_authentication", max_age=600' },
  });
const ok = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
const auths = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => new Headers((c[1] as RequestInit).headers).get("Authorization"));

describe("step-up", () => {
  beforeEach(() => setToken("old"));
  afterEach(() => {
    setStepUpHandler(null);
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("opens the step-up once on mfa_required and repeats the request with the new token", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(mfaRequired()).mockResolvedValueOnce(ok({ sent: true }));
    vi.stubGlobal("fetch", fetch);
    const handler = vi.fn(async () => {
      setToken("fresh");
      return true;
    });
    setStepUpHandler(handler);
    const got = await apiFetch("/api/aviation/v1/notices/n1/send", z.object({ sent: z.boolean() }), { method: "POST", body: "{}" });
    expect(got).toEqual({ sent: true });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(auths(fetch)).toEqual(["Bearer old", "Bearer fresh"]);
    expect((fetch.mock.calls[1]![1] as RequestInit).body).toBe("{}");
  });

  it("retries only once: a second mfa_required is the caller's error", async () => {
    const fetch = vi.fn(async () => mfaRequired());
    vi.stubGlobal("fetch", fetch);
    const handler = vi.fn(async () => true);
    setStepUpHandler(handler);
    const err = await apiFetch("/x", z.unknown()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("mfa_required");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a closed dialog leaves the request refused", async () => {
    const fetch = vi.fn(async () => mfaRequired());
    vi.stubGlobal("fetch", fetch);
    setStepUpHandler(async () => false);
    await expect(apiFetch("/x", z.unknown())).rejects.toMatchObject({ status: 403, code: "mfa_required" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getToken()).toBe("old");
  });

  it("a 403 that is not mfa_required stays a plain 403", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "not allowed" }), { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    const handler = vi.fn(async () => true);
    setStepUpHandler(handler);
    await expect(apiFetch("/x", z.unknown())).rejects.toMatchObject({ status: 403, code: "", message: "not allowed" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("a 401 is not a step-up", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "token expired" }), { status: 401 })));
    const handler = vi.fn(async () => true);
    setStepUpHandler(handler);
    await expect(apiFetch("/x", z.unknown())).rejects.toMatchObject({ status: 401 });
    expect(handler).not.toHaveBeenCalled();
  });

  it("without a handler the error passes through", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => mfaRequired()));
    await expect(apiFetch("/x", z.unknown())).rejects.toMatchObject({ status: 403, code: "mfa_required" });
  });

  it("requests refused together share one dialog", async () => {
    let release: (v: boolean) => void = () => {};
    const handler = vi.fn(() => new Promise<boolean>((r) => (release = r)));
    setStepUpHandler(handler);
    const a = requestStepUp();
    const b = requestStepUp();
    release(true);
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(handler).toHaveBeenCalledTimes(1);
    const c = requestStepUp();
    release(false);
    expect(await c).toBe(false);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("keeps Retry-After on a 429", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "slow down" }), { status: 429, headers: { "Retry-After": "30" } })));
    await expect(apiFetch("/x", z.unknown())).rejects.toMatchObject({ status: 429, retryAfter: 30 });
  });
});
