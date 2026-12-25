export type WhepState = "idle" | "queued" | "connecting" | "playing" | "failed" | "denied";

export type WhepStats = {
  rttMs: number | null;
  bufferMs: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  /** Counters since the session began, for the player's meter. */
  freezes: number | null;
  freezeMs: number | null;
  keyFrames: number | null;
  /** The report's clock, in ms. */
  at: number | null;
};

export type SessionView = { state: WhepState; stream: MediaStream | null; stats: WhepStats | null };

/** Opens one relay session; reports through update until close is called. */
export type Connector = (path: string, jitterMs: number, update: (patch: Partial<SessionView>) => void) => { close: () => void };

type Session = SessionView & {
  path: string;
  jitterMs: number;
  refs: number;
  /** When it last had no holder, for closing the oldest idle session first. */
  idleSince: number;
  grace: ReturnType<typeof setTimeout> | null;
  conn: { close: () => void } | null;
  listeners: Set<() => void>;
  /** The view as last published; a new object only when something changed, as React's store hooks need. */
  snap: SessionView;
};

export type Lease = {
  view: () => SessionView;
  /** Whether the session already had a picture when this lease took it. */
  reused: boolean;
  subscribe: (fn: () => void) => () => void;
  retry: () => void;
  release: () => void;
};

const IDLE: SessionView = { state: "idle", stream: null, stats: null };

/**
 * Relay sessions shared by every player on the page: a session stays open for a grace period after its last
 * holder lets go, so returning to a tile or switching back is instant; at most `max` are open at once, closing
 * idle ones first and queueing the rest.
 */
export class WhepPool {
  private sessions = new Map<string, Session>();
  private queue: string[] = [];

  constructor(
    private connector: Connector,
    private limits: { max: number; graceMs: number } = { max: 6, graceMs: 10_000 },
    private now: () => number = () => Date.now(),
  ) {}

  configure(limits: Partial<{ max: number; graceMs: number }>): void {
    this.limits = { ...this.limits, ...limits };
    this.pump();
  }

  get size(): number {
    return [...this.sessions.values()].filter((s) => s.conn).length;
  }

  acquire(path: string, jitterMs: number): Lease {
    const s = this.take(path, jitterMs);
    const reused = s.state === "playing" && !!s.stream;
    s.refs++;
    if (s.grace) clearTimeout(s.grace);
    s.grace = null;
    let released = false;
    return {
      view: () => this.viewOf(path),
      reused,
      subscribe: (fn) => {
        const cur = this.sessions.get(path);
        cur?.listeners.add(fn);
        return () => this.sessions.get(path)?.listeners.delete(fn);
      },
      retry: () => {
        const cur = this.sessions.get(path);
        if (!cur) return;
        cur.conn?.close();
        cur.conn = null;
        this.set(cur, IDLE);
        this.start(cur);
      },
      release: () => {
        if (released) return;
        released = true;
        this.letGo(path);
      },
    };
  }

  /** Opens a session ahead of need (pointer over a tile, keyboard focus); it closes after the grace period unless taken. */
  preconnect(path: string, jitterMs: number): void {
    if (this.sessions.has(path)) return;
    if (this.size >= this.limits.max && !this.evictIdle()) return;
    this.letGo(this.acquireRaw(path, jitterMs));
  }

  closeAll(): void {
    for (const s of this.sessions.values()) this.close(s);
    this.sessions.clear();
    this.queue = [];
  }

  private acquireRaw(path: string, jitterMs: number): string {
    this.take(path, jitterMs).refs++;
    return path;
  }

  private viewOf(path: string): SessionView {
    const s = this.sessions.get(path);
    return s ? s.snap : IDLE;
  }

  private take(path: string, jitterMs: number): Session {
    let s = this.sessions.get(path);
    if (s && s.jitterMs !== jitterMs && s.refs === 0) {
      this.close(s);
      this.sessions.delete(path);
      s = undefined;
    }
    if (s) return s;
    s = { ...IDLE, path, jitterMs, refs: 0, idleSince: this.now(), grace: null, conn: null, listeners: new Set(), snap: IDLE };
    this.sessions.set(path, s);
    if (this.size < this.limits.max || this.evictIdle()) this.start(s);
    else {
      this.queue.push(path);
      this.set(s, { state: "queued" });
    }
    return s;
  }

  private start(s: Session): void {
    this.set(s, { state: "connecting" });
    s.conn = this.connector(s.path, s.jitterMs, (patch) => {
      if (this.sessions.get(s.path) === s && s.conn) this.set(s, patch);
    });
  }

  private set(s: Session, patch: Partial<SessionView>): void {
    Object.assign(s, patch);
    s.snap = { state: s.state, stream: s.stream, stats: s.stats };
    for (const fn of [...s.listeners]) fn();
  }

  private letGo(path: string): void {
    const s = this.sessions.get(path);
    if (!s) return;
    s.refs = Math.max(0, s.refs - 1);
    if (s.refs > 0) return;
    s.idleSince = this.now();
    if (s.state === "queued" || s.state === "failed" || s.state === "denied") return this.drop(s);
    s.grace = setTimeout(() => this.drop(s), this.limits.graceMs);
  }

  private drop(s: Session): void {
    if (this.sessions.get(s.path) !== s || s.refs > 0) return;
    this.close(s);
    this.sessions.delete(s.path);
    this.queue = this.queue.filter((p) => p !== s.path);
    this.pump();
  }

  private close(s: Session): void {
    if (s.grace) clearTimeout(s.grace);
    s.grace = null;
    s.conn?.close();
    s.conn = null;
  }

  /** Closes the session idle longest, if any, to make room. */
  private evictIdle(): boolean {
    let oldest: Session | null = null;
    for (const s of this.sessions.values()) if (s.conn && s.refs === 0 && (!oldest || s.idleSince < oldest.idleSince)) oldest = s;
    if (!oldest) return false;
    this.close(oldest);
    this.sessions.delete(oldest.path);
    return true;
  }

  private pump(): void {
    while (this.queue.length && this.size < this.limits.max) {
      const s = this.sessions.get(this.queue.shift()!);
      if (s && !s.conn) this.start(s);
    }
  }
}
