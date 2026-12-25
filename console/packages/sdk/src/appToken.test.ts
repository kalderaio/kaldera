import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiFetch, forgetAppTokens, registerAppToken, setToken } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
  forgetAppTokens();
});

describe("app-exchanged tokens", () => {
  it("sends the app's exchanged token to its service, exchanges once, and again after a 401", async () => {
    setToken("session");
    registerAppToken("/api/only-app/", "only-app");
    let n = 0;
    let refuse = false;
    const seen: { url: string; auth: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const auth = new Headers(init.headers).get("Authorization");
        seen.push({ url, auth });
        if (url === "/api/iam/v1/tokens:exchange") return new Response(JSON.stringify({ token: `app-${++n}`, expires_at: new Date(Date.now() + 900_000).toISOString() }));
        if (refuse) {
          refuse = false;
          return new Response(JSON.stringify({ error: "expired" }), { status: 401 });
        }
        return new Response("{}");
      }),
    );
    await apiFetch("/api/only-app/v1/x", z.unknown());
    await apiFetch("/api/only-app/v1/y", z.unknown());
    await apiFetch("/api/other/v1/z", z.unknown());
    refuse = true;
    await apiFetch("/api/only-app/v1/w", z.unknown());
    expect(seen.map((s) => `${s.url} ${s.auth}`)).toEqual([
      "/api/iam/v1/tokens:exchange Bearer session",
      "/api/only-app/v1/x Bearer app-1",
      "/api/only-app/v1/y Bearer app-1",
      "/api/other/v1/z Bearer session",
      "/api/only-app/v1/w Bearer app-1",
      "/api/iam/v1/tokens:exchange Bearer session",
      "/api/only-app/v1/w Bearer app-2",
    ]);
  });
});
