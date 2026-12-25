import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, setToken } from "@openkaldera/sdk";
import { QueryClient } from "@tanstack/react-query";
import { keys } from "./api";
import { apply, ask, forget, type LiveTurn } from "./live";
import { parseTurnEvent, streamTurn, type TurnEvent } from "./stream";
import { sse } from "./test/fixtures";

afterEach(() => vi.unstubAllGlobals());

describe("parseTurnEvent", () => {
  it("reads each contract event and ignores unknown or malformed ones", () => {
    expect(parseTurnEvent("turn.started", '{"type":"turn.started","turn":"t1"}')).toEqual({ type: "turn.started", turn: "t1" });
    expect(parseTurnEvent("tool.finished", '{"call":"c","ok":false,"ms":12}')).toEqual({ type: "tool.finished", call: "c", ok: false, ms: 12 });
    expect(parseTurnEvent("turn.finished", "{}")).toEqual({ type: "turn.finished", stop: "end_turn" });
    expect(parseTurnEvent("block", '{"block":{"kind":"poster","id":"x"}}')).toBeNull();
    expect(parseTurnEvent("whatever", "{}")).toBeNull();
    expect(parseTurnEvent("text.delta", "not json")).toBeNull();
  });

  it("carries a view block's rows, and ignores rows that do not fit the contract", () => {
    const block = { kind: "table", id: "b1", title: "T", columns: [{ key: "a", label: "A" }], data: { query: { op: "x.y", params: [] } } };
    const rows = { data: [{ a: 1 }], total: 5, truncated: true };
    expect(parseTurnEvent("block", JSON.stringify({ block, rows }))).toEqual({ type: "block", block, rows });
    expect(parseTurnEvent("block", JSON.stringify({ block, rows: { data: null, layers: [[{ lat: 1, lon: 2 }]], total: 1, truncated: false } }))).toEqual({
      type: "block",
      block,
      rows: { data: [], layers: [[{ lat: 1, lon: 2 }]], total: 1, truncated: false },
    });
    expect(parseTurnEvent("block", JSON.stringify({ block, rows: { data: "x" } }))).toEqual({ type: "block", block });
  });
});

describe("streamTurn", () => {
  it("posts with the session token and delivers events split across chunks", async () => {
    setToken("tok");
    const res = sse([["turn.started", { turn: "t1" }], ["text.delta", { text: "Gunung — " }], ["text.delta", { text: "ok" }], ["turn.finished", { stop: "end_turn" }]], 7);
    const f = vi.fn(async () => res);
    const got: TurnEvent[] = [];
    await streamTurn("c1", { text: "hi" }, (e) => got.push(e), new AbortController().signal, f as unknown as typeof fetch);
    expect(got.map((e) => e.type)).toEqual(["turn.started", "text.delta", "text.delta", "turn.finished"]);
    expect((got[1] as { text: string }).text).toBe("Gunung — ");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/assistant/v1/conversations/c1/turns");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok");
  });

  it("throws the refusal with its status and code, and never asks for a step-up", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ error: "recent second factor required", code: "mfa_required" }), { status: 403 }));
    const err = await streamTurn("c1", { text: "hi" }, () => {}, new AbortController().signal, f as unknown as typeof fetch).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(403);
    expect((err as ApiError).code).toBe("mfa_required");
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("apply", () => {
  const start: LiveTurn = { id: null, question: "q", segments: [], tools: [], status: "sending" };
  const run = (events: TurnEvent[]) => events.reduce(apply, start);

  it("grows the live text, settles it before a block, and keeps blocks in order", () => {
    const t = run([
      { type: "turn.started", turn: "t1" },
      { type: "text.delta", text: "a" },
      { type: "text.delta", text: "b" },
      { type: "block", block: { kind: "map", id: "m", title: "Stations", layers: [] } as never },
      { type: "text.delta", text: "c" },
      { type: "turn.finished", stop: "end_turn" },
    ]);
    expect(t.id).toBe("t1");
    expect(t.status).toBe("finished");
    expect(t.segments.map((s) => (s.kind === "text" ? s.text : s.block.kind))).toEqual(["ab", "map", "c"]);
    expect(t.segments.every((s) => s.kind !== "text" || !s.live)).toBe(true);
  });

  it("keeps the streamed rows with their block", () => {
    const rows = { data: [{ a: 1 }], total: 1, truncated: false };
    const t = run([{ type: "block", block: { kind: "table", id: "b", title: "T", columns: [], data: { query: { op: "x.y", params: [] } } }, rows }]);
    expect(t.segments[0]).toMatchObject({ kind: "block", rows });
  });

  it("lets a text block replace the streamed text it stands for", () => {
    const t = run([{ type: "text.delta", text: "draft" }, { type: "block", block: { kind: "text", id: "b", text: "final" } }]);
    expect(t.segments).toEqual([{ kind: "block", block: { kind: "text", id: "b", text: "final" } }]);
  });

  it("tracks tools and marks a cancelled turn", () => {
    const t = run([
      { type: "tool.started", call: "1", tool: "events_list", label: "Reading events" },
      { type: "tool.finished", call: "1", ok: true, ms: 30 },
      { type: "tool.started", call: "2", tool: "x", label: "" },
      { type: "turn.finished", stop: "cancelled" },
    ]);
    expect(t.status).toBe("cancelled");
    expect(t.tools.map((x) => [x.call, x.done, x.ok])).toEqual([["1", true, true], ["2", true, undefined]]);
  });
});

describe("ask", () => {
  it("seeds the block's data query with the streamed rows, so the stored answer does not read them again", async () => {
    setToken("tok");
    const qc = new QueryClient();
    const rows = { data: [{ a: 1 }], total: 1, truncated: false };
    const block = { kind: "table", id: "b1", title: "T", columns: [], data: { query: { op: "x.y", params: [] } }, hash: "h1" };
    const res = sse([["turn.started", { turn: "t1" }], ["block", { block, rows }], ["turn.finished", { stop: "end_turn" }]]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    await ask({ qc, conversation: "c-seed", text: "q", fetchImpl: (async () => res) as unknown as typeof fetch });
    expect(qc.getQueryData(keys.blockData("c-seed", "b1"))).toEqual({ ...rows, hash: "h1", changed_since: null });
    forget("c-seed");
  });
});
