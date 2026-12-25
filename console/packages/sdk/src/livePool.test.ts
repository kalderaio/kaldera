import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WhepPool, type Connector, type SessionView } from "./livePool";

function fakeConnector() {
  const open = new Map<string, (p: Partial<SessionView>) => void>();
  const closed: string[] = [];
  const opened: string[] = [];
  const connect: Connector = (path, _jitter, update) => {
    opened.push(path);
    open.set(path, update);
    return {
      close: () => {
        closed.push(path);
        open.delete(path);
      },
    };
  };
  return { connect, open, opened, closed };
}

describe("relay session pool", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shares one session between players and keeps it for the grace period after the last lets go", () => {
    const c = fakeConnector();
    const pool = new WhepPool(c.connect, { max: 4, graceMs: 10_000 });
    const a = pool.acquire("live/x", 500);
    const b = pool.acquire("live/x", 500);
    expect(c.opened).toEqual(["live/x"]);
    c.open.get("live/x")!({ state: "playing", stream: {} as MediaStream });
    expect(a.view().state).toBe("playing");
    a.release();
    b.release();
    vi.advanceTimersByTime(9_000);
    expect(c.closed).toEqual([]);
    const again = pool.acquire("live/x", 500);
    expect(again.reused).toBe(true);
    expect(c.opened).toEqual(["live/x"]);
    again.release();
    vi.advanceTimersByTime(10_001);
    expect(c.closed).toEqual(["live/x"]);
  });

  it("publishes a new view only when something changed", () => {
    const c = fakeConnector();
    const pool = new WhepPool(c.connect);
    const l = pool.acquire("live/x", 500);
    const fn = vi.fn();
    l.subscribe(fn);
    const before = l.view();
    expect(l.view()).toBe(before);
    c.open.get("live/x")!({ state: "playing" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(l.view()).not.toBe(before);
  });

  it("caps open sessions: idle ones close first, then players queue until a slot frees", () => {
    const c = fakeConnector();
    const pool = new WhepPool(c.connect, { max: 2, graceMs: 10_000 });
    const a = pool.acquire("live/a", 500);
    pool.acquire("live/b", 500);
    a.release();
    pool.acquire("live/c", 500);
    expect(c.closed).toEqual(["live/a"]);
    const d = pool.acquire("live/d", 500);
    expect(d.view().state).toBe("queued");
    expect(c.opened).not.toContain("live/d");
    pool.configure({ max: 3 });
    expect(c.opened).toContain("live/d");
    expect(d.view().state).toBe("connecting");
  });

  it("frees a queued player's place when it lets go before its turn", () => {
    const c = fakeConnector();
    const pool = new WhepPool(c.connect, { max: 1, graceMs: 10_000 });
    const a = pool.acquire("live/a", 500);
    const q = pool.acquire("live/q", 500);
    q.release();
    a.release();
    vi.advanceTimersByTime(10_001);
    expect(c.opened).toEqual(["live/a"]);
  });

  it("pre-connects without holding the session, and skips when the page is full of watched streams", () => {
    const c = fakeConnector();
    const pool = new WhepPool(c.connect, { max: 1, graceMs: 10_000 });
    pool.preconnect("live/a", 500);
    expect(c.opened).toEqual(["live/a"]);
    vi.advanceTimersByTime(10_001);
    expect(c.closed).toEqual(["live/a"]);
    pool.acquire("live/b", 500);
    pool.preconnect("live/c", 500);
    expect(c.opened).toEqual(["live/a", "live/b"]);
  });

  it("retries by reconnecting, and closes everything as the page goes", () => {
    const c = fakeConnector();
    const pool = new WhepPool(c.connect);
    const l = pool.acquire("live/a", 500);
    c.open.get("live/a")!({ state: "failed" });
    l.retry();
    expect(c.opened).toEqual(["live/a", "live/a"]);
    expect(l.view().state).toBe("connecting");
    pool.closeAll();
    expect(c.closed).toEqual(["live/a", "live/a"]);
    expect(pool.size).toBe(0);
  });

  it("reopens an idle session whose playback buffer changed", () => {
    const c = fakeConnector();
    const pool = new WhepPool(c.connect);
    pool.acquire("live/a", 500).release();
    pool.acquire("live/a", 900);
    expect(c.opened).toEqual(["live/a", "live/a"]);
  });
});
