import { describe, expect, it } from "vitest";
import { createSseParser, readSse, type SseEvent } from "./sse";

function collect(chunks: string[]) {
  const events: SseEvent[] = [];
  const comments: string[] = [];
  const p = createSseParser({ onEvent: (e) => events.push(e), onComment: (c) => comments.push(c) });
  for (const c of chunks) p.push(c);
  p.end();
  return { events, comments };
}

describe("createSseParser", () => {
  it("splits events on blank lines and reads event and data fields", () => {
    const { events } = collect(['event: record\ndata: {"seq":1}\n\nevent: lost\ndata: {"packets":3}\n\n']);
    expect(events).toEqual([
      { event: "record", data: '{"seq":1}', id: null },
      { event: "lost", data: '{"packets":3}', id: null },
    ]);
  });

  it("handles events and line endings split across chunks, including CRLF split between chunks", () => {
    const { events } = collect(["event: rec", "ord\r", "\ndata: a", "b\r\n\r", "\n", "data: c\r\rdata: d\n\n"]);
    expect(events).toEqual([
      { event: "record", data: "ab", id: null },
      { event: "message", data: "c", id: null },
      { event: "message", data: "d", id: null },
    ]);
  });

  it("joins multi-line data with newlines and strips only one leading space", () => {
    const { events } = collect(["data:  x\ndata:y\n\n"]);
    expect(events[0]!.data).toBe(" x\ny");
  });

  it("reports comment lines as heartbeats and dispatches nothing for them", () => {
    const { events, comments } = collect([": ping\n\n:\n\n"]);
    expect(events).toEqual([]);
    expect(comments).toEqual(["ping", ""]);
  });

  it("does not dispatch an event without data, and drops an unterminated event at the end", () => {
    const { events } = collect(["event: lost\n\nevent: record\ndata: 1"]);
    expect(events).toEqual([]);
  });

  it("keeps the last id and ignores retry and unknown fields", () => {
    const { events } = collect(["id: 7\nretry: 1000\nfoo: bar\ndata: x\n\n"]);
    expect(events).toEqual([{ event: "message", data: "x", id: "7" }]);
  });
});

describe("readSse", () => {
  it("decodes UTF-8 split across byte chunks and stops when the signal aborts", async () => {
    const bytes = new TextEncoder().encode("data: Gunung Contoh — 2026\n\n");
    const cut = bytes.indexOf(0xe2) + 1; // split inside the em dash
    let push!: (b: Uint8Array) => void;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        push = (b) => c.enqueue(b);
      },
    });
    const events: string[] = [];
    let activity = 0;
    const ac = new AbortController();
    const done = readSse(body, { onEvent: (e) => events.push(e.data), onActivity: () => activity++ }, ac.signal);
    push(bytes.slice(0, cut));
    push(bytes.slice(cut));
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(["Gunung Contoh — 2026"]);
    expect(activity).toBe(2);
    ac.abort();
    await done;
  });
});
