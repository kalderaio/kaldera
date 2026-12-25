import { afterEach, describe, expect, it, vi } from "vitest";
import { applyActivityAlert, type ActivityAlert } from "./activityAlerts";
import { _catalogueListeners, catalogueStreamUrl, subscribeCatalogue, type CatalogueMessage } from "./catalogueStream";

/** A fetch whose responses are event streams the test writes to. */
function fakeServer() {
  const streams: { push: (s: string) => void; end: () => void; signal: AbortSignal | undefined }[] = [];
  const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
    streams.push({ push: (s) => ctrl.enqueue(new TextEncoder().encode(s)), end: () => ctrl.close(), signal: init?.signal ?? undefined });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls: fetchImpl, streams };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.useRealTimers());

describe("the tab's catalogue stream", () => {
  it("opens one connection per catalogue, naming it in the URL unless it is main", async () => {
    const s = fakeServer();
    const offMain = subscribeCatalogue(() => {}, s.fetchImpl);
    const offA = subscribeCatalogue(() => {}, s.fetchImpl, "interns-2026");
    const offB = subscribeCatalogue(() => {}, s.fetchImpl, "interns-2026");
    await tick();
    expect(s.calls.mock.calls.map((c) => String(c[0]))).toEqual(["/api/events/v1/events/stream", "/api/events/v1/events/stream?catalogue=interns-2026"]);
    expect(catalogueStreamUrl("main")).toBe("/api/events/v1/events/stream");
    offMain();
    offA();
    offB();
    expect(_catalogueListeners()).toBe(0);
  });

  it("is one connection for every listener, opened with the first and closed with the last", async () => {
    const s = fakeServer();
    const a: CatalogueMessage[] = [];
    const b: CatalogueMessage[] = [];
    const offA = subscribeCatalogue((m) => a.push(m), s.fetchImpl);
    const offB = subscribeCatalogue((m) => b.push(m), s.fetchImpl);
    await tick();
    expect(s.calls).toHaveBeenCalledTimes(1);
    s.streams[0]!.push('event: alert\ndata: {"id":"x"}\n\n: ping\n\nevent: update\ndata: {"id":"e1"}\n\n');
    await tick();
    await tick();
    expect(a).toEqual([
      { event: "alert", data: { id: "x" } },
      { event: "update", data: { id: "e1" } },
    ]);
    expect(b).toEqual(a);
    offA();
    expect(s.streams[0]!.signal?.aborted).toBe(false);
    offB();
    expect(_catalogueListeners()).toBe(0);
    expect(s.streams[0]!.signal?.aborted).toBe(true);
  });

  it("reconnects after the stream ends and tells listeners to refetch", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const s = fakeServer();
    const got: string[] = [];
    const off = subscribeCatalogue((m) => got.push(m.event), s.fetchImpl);
    await vi.advanceTimersByTimeAsync(0);
    s.streams[0]!.end();
    await vi.advanceTimersByTimeAsync(1500);
    expect(s.calls).toHaveBeenCalledTimes(2);
    expect(got).toEqual(["reconnect"]);
    off();
  });
});

describe("firing alerts", () => {
  const a = (id: string, state: string, started: string): ActivityAlert =>
    ({ id, state, started_at: started }) as ActivityAlert;
  it("a firing alert is added or replaced, newest first; a resolved one leaves", () => {
    let list = applyActivityAlert([], a("1", "firing", "2026-11-28T01:00:00Z"));
    list = applyActivityAlert(list, a("2", "firing", "2026-11-28T02:00:00Z"));
    expect(list.map((x) => x.id)).toEqual(["2", "1"]);
    list = applyActivityAlert(list, a("1", "resolved", "2026-11-28T01:00:00Z"));
    expect(list.map((x) => x.id)).toEqual(["2"]);
  });
});
