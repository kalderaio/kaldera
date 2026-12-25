import { afterEach, describe, expect, it, vi } from "vitest";
import { AppTokenRefused, iamTokenExchange } from "./tokenProvider";

afterEach(() => vi.unstubAllGlobals());

describe("iamTokenExchange", () => {
  it("posts the app as the audience with ttl_seconds, and returns the grant", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ token: "app-token", expires_at: "2026-11-28T01:00:00Z", audience: "tilt-viewer" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const grant = await iamTokenExchange({ appId: "tilt-viewer" });
    expect(grant).toEqual({ token: "app-token", expiresAt: "2026-11-28T01:00:00Z" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/iam/v1/tokens:exchange");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ audience: "tilt-viewer", ttl_seconds: 900 });
  });

  it("refuses on 403 without falling back to the user's token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "you do not have access to this app" }), { status: 403, headers: { "Content-Type": "application/json" } })));
    const got = iamTokenExchange({ appId: "x" });
    await expect(got).rejects.toBeInstanceOf(AppTokenRefused);
    await expect(got).rejects.toThrow(/forbidden: you do not have access to this app/);
  });
});
