import { describe, expect, it, vi } from "vitest";
import { createBridgeHost, type MessageSource } from "./host";
import type { BridgeContext } from "./protocol";

type L = (e: { data: unknown; source: unknown }) => void;

function setup(fail = false) {
  const listeners = new Set<L>();
  const listen: MessageSource = { addEventListener: (_t, fn) => listeners.add(fn), removeEventListener: (_t, fn) => listeners.delete(fn) };
  const posted: unknown[] = [];
  const frame = { postMessage: (m: unknown) => posted.push(m) };
  const ctx: BridgeContext = { app: { id: "x", version: "1.0.0" }, project: { id: "p", name: "P" }, region: { id: "r", name: "R" }, user: { subject: "a@b" }, theme: "light", locale: "en" };
  const tokenProvider = vi.fn(async (_: { appId: string }) => {
    if (fail) throw new Error("forbidden");
    return { token: "t", expiresAt: "2026-01-01T00:00:00Z" };
  });
  const navigate = vi.fn();
  const notify = vi.fn();
  let t = 0;
  const host = createBridgeHost({
    target: () => frame,
    manifest: { id: "x" },
    getContext: () => ctx,
    tokenProvider,
    navigate,
    notify,
    listen,
    now: () => t,
  });
  const send = (data: unknown, source: unknown = frame) => listeners.forEach((fn) => fn({ data, source }));
  const req = (id: string, method: string, params?: unknown) => send({ kal: 1, kind: "request", id, method, params });
  return { host, frame, posted, req, send, tokenProvider, navigate, notify, listeners, advance: (ms: number) => (t += ms) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("bridge host", () => {
  it("answers context requests from its own frame only", () => {
    const s = setup();
    s.req("1", "context.get");
    s.send({ kal: 1, kind: "request", id: "2", method: "context.get" }, { postMessage() {} });
    expect(s.posted).toHaveLength(1);
    expect(s.posted[0]).toMatchObject({ id: "1", ok: true, result: { app: { id: "x" } } });
  });

  it("issues a token for the app itself", async () => {
    const s = setup();
    s.req("1", "token.get");
    await flush();
    expect(s.tokenProvider).toHaveBeenCalledWith({ appId: "x" });
    expect(s.posted[0]).toMatchObject({ id: "1", ok: true, result: { token: "t" } });
  });

  it("passes on a refused token", async () => {
    const s = setup(true);
    s.req("1", "token.get");
    await flush();
    expect(s.posted[0]).toMatchObject({ ok: false, error: "forbidden" });
  });

  it("navigates only to console paths", () => {
    const s = setup();
    s.req("1", "navigate", { path: "/stations/ST01" });
    s.req("2", "navigate", { path: "//evil.example" });
    s.req("3", "navigate", { path: "https://evil.example" });
    expect(s.navigate).toHaveBeenCalledTimes(1);
    expect(s.navigate).toHaveBeenCalledWith("/stations/ST01");
    expect(s.posted.filter((m) => (m as { ok: boolean }).ok === false)).toHaveLength(2);
  });

  it("rate-limits notifications", () => {
    const s = setup();
    for (let i = 0; i < 7; i++) s.req(String(i), "notify", { type: "info", header: "hello" });
    expect(s.notify).toHaveBeenCalledTimes(5);
    s.advance(11_000);
    s.req("8", "notify", { type: "info", header: "again" });
    expect(s.notify).toHaveBeenCalledTimes(6);
  });

  it("ignores malformed messages and stops after dispose", () => {
    const s = setup();
    s.send("hello");
    s.send({ kal: 1, kind: "request", id: "1", method: "eval" });
    expect(s.posted).toHaveLength(0);
    s.host.dispose();
    expect(s.listeners.size).toBe(0);
  });
});
