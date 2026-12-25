import { describe, expect, it } from "vitest";
import type { MediaStream } from "@openkaldera/sdk";
import { around, parseQuery, searched, toggleCam, windowOf, writeQuery } from "./query";

const s = (sid: string, kind: string) => ({ sid, kind }) as MediaStream;

describe("gallery query in the address", () => {
  it("reads cameras, window, kind and moment, ignoring bad times", () => {
    expect(parseQuery(new URLSearchParams("cam=a&cam=b&from=2026-12-05T00:00:00Z&kind=clip&at=nope"))).toEqual({ cams: ["a", "b"], from: "2026-12-05T00:00:00Z", to: null, kind: "clip", at: null });
    expect(parseQuery(new URLSearchParams("cam=none")).cams).toEqual([]);
    expect(parseQuery(new URLSearchParams()).cams).toBeNull();
    expect(parseQuery(new URLSearchParams("kind=x")).kind).toBe("all");
  });
  it("writes a patch, leaving the rest", () => {
    const p = writeQuery(new URLSearchParams("cam=a&from=x&other=1"), { cams: null, kind: "still", at: "2026-12-05T01:00:00Z" });
    expect(p.getAll("cam")).toEqual([]);
    expect(p.get("from")).toBe("x");
    expect(p.get("other")).toBe("1");
    expect(p.get("kind")).toBe("still");
    expect(writeQuery(p, { cams: [], kind: "all", at: null }).toString()).toBe("from=x&other=1&cam=none");
  });
  it("searches the chosen cameras of the chosen kind", () => {
    const all = [s("a", "image"), s("b", "video"), s("c", "image")];
    expect(searched(all, { cams: null, from: null, to: null, kind: "still", at: null }).map((x) => x.sid)).toEqual(["a", "c"]);
    expect(searched(all, { cams: ["b", "c"], from: null, to: null, kind: "all", at: null }).map((x) => x.sid)).toEqual(["b", "c"]);
  });
  it("toggles one camera out of all and back to all", () => {
    expect(toggleCam(["a", "b", "c"], null, "b")).toEqual(["a", "c"]);
    expect(toggleCam(["a", "b", "c"], ["a", "c"], "b")).toBeNull();
  });
  it("spans a moment and defaults the window to the last day", () => {
    expect(around("2026-12-05T01:00:00.000Z", 30)).toEqual({ from: "2026-12-05T00:30:00.000Z", to: "2026-12-05T01:30:00.000Z" });
    const now = Date.parse("2026-12-05T12:00:00Z");
    expect(windowOf({ cams: null, from: null, to: null, kind: "all", at: null }, now)).toEqual({ from: "2026-12-04T12:00:00.000Z", to: "2026-12-05T12:00:00.000Z" });
  });
});
