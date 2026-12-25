/**
 * An in-browser stand-in for a backend that does not exist yet. An app registers a MockApi for its proxy prefix
 * (for example /api/planner/v1) and calls apiFetch exactly as it would the real service: the mock answers with real
 * Response objects, after a short delay, from state kept in localStorage. Replacing it with the real service means
 * deleting the registration; the app's calls do not change.
 */

export type MockRequest = {
  method: string;
  /** The path after the prefix, e.g. /tasks/t-1. */
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
};

export type MockReply = { status: number; body?: unknown };

type Handler = (req: MockRequest) => MockReply | unknown | Promise<MockReply | unknown>;

/** Thrown by a handler to answer with an error status and message. */
export class MockError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A reply with a status other than 200, or with no body. */
export const reply = (status: number, body?: unknown): MockReply => ({ status, body });

type Route = { method: string; parts: string[]; handler: Handler };

const isReply = (v: unknown): v is MockReply => typeof v === "object" && v !== null && "status" in v && typeof (v as MockReply).status === "number" && Object.keys(v).every((k) => k === "status" || k === "body");

export class MockApi {
  readonly prefix: string;
  private readonly routes: Route[] = [];
  private readonly latency: number;

  constructor(prefix: string, opts: { latencyMs?: number } = {}) {
    this.prefix = prefix.replace(/\/$/, "");
    this.latency = opts.latencyMs ?? (import.meta.env?.MODE === "test" ? 0 : 180);
  }

  /** Adds a route: pattern segments in braces are parameters, e.g. "/tasks/{id}". */
  route(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method: method.toUpperCase(), parts: pattern.split("/").filter(Boolean), handler });
    return this;
  }

  get = (pattern: string, handler: Handler) => this.route("GET", pattern, handler);
  post = (pattern: string, handler: Handler) => this.route("POST", pattern, handler);
  put = (pattern: string, handler: Handler) => this.route("PUT", pattern, handler);
  patch = (pattern: string, handler: Handler) => this.route("PATCH", pattern, handler);
  delete = (pattern: string, handler: Handler) => this.route("DELETE", pattern, handler);

  owns(url: string): boolean {
    const path = url.split("?")[0]!;
    return path === this.prefix || path.startsWith(this.prefix + "/");
  }

  async handle(url: string, init: RequestInit = {}): Promise<Response> {
    const [pathPart, search = ""] = url.split("?");
    const path = pathPart!.slice(this.prefix.length) || "/";
    const method = (init.method ?? "GET").toUpperCase();
    const segs = path.split("/").filter(Boolean).map(decodeURIComponent);
    if (this.latency) await new Promise((r) => setTimeout(r, this.latency * (0.6 + Math.random() * 0.8)));

    let methodMismatch = false;
    for (const r of this.routes) {
      if (r.parts.length !== segs.length) continue;
      const params: Record<string, string> = {};
      const match = r.parts.every((p, i) => (p.startsWith("{") && p.endsWith("}") ? ((params[p.slice(1, -1)] = segs[i]!), true) : p === segs[i]));
      if (!match) continue;
      if (r.method !== method) {
        methodMismatch = true;
        continue;
      }
      let body: unknown;
      if (typeof init.body === "string" && init.body) {
        try {
          body = JSON.parse(init.body);
        } catch {
          return json(400, { error: "invalid JSON body" });
        }
      }
      try {
        const out = await r.handler({ method, path, params, query: new URLSearchParams(search), body });
        return isReply(out) ? json(out.status, out.body) : json(200, out);
      } catch (e) {
        if (e instanceof MockError) return json(e.status, { error: e.message });
        return json(500, { error: e instanceof Error ? e.message : "mock failure" });
      }
    }
    return methodMismatch ? json(405, { error: "method not allowed" }) : json(404, { error: "not found" });
  }
}

function json(status: number, body: unknown): Response {
  if (body === undefined || status === 204) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const registry: MockApi[] = [];

/** Serves the prefix from api until the real service replaces it. Registering the same prefix again replaces it. */
export function registerMockApi(api: MockApi): void {
  const i = registry.findIndex((x) => x.prefix === api.prefix);
  if (i >= 0) registry[i] = api;
  else registry.push(api);
}

/** The mock serving path, if any. */
export const mockFor = (path: string): MockApi | undefined => registry.find((m) => m.owns(path));

/** True when the backend behind path is a mock: apps show that their data is sample data. */
export const isMockApi = (path: string) => mockFor(path) !== undefined;

/**
 * Mock state kept in localStorage, so changes survive a reload. seed builds the first state; reset goes back to it.
 * In tests, or when storage is unavailable, the state lives in memory.
 */
export function mockStore<T>(key: string, seed: () => T): { get: () => T; set: (v: T) => void; update: (fn: (v: T) => T) => T; reset: () => void } {
  const storageKey = `kal.mock.${key}`;
  let mem: T | undefined;
  const read = (): T => {
    if (mem !== undefined) return mem;
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) return (mem = JSON.parse(raw) as T);
    } catch {
      // storage unavailable or corrupt: start again from the seed
    }
    mem = seed();
    write(mem);
    return mem;
  };
  const write = (v: T) => {
    mem = v;
    try {
      localStorage.setItem(storageKey, JSON.stringify(v));
    } catch {
      // memory only
    }
  };
  return {
    get: read,
    set: write,
    update: (fn) => {
      const next = fn(read());
      write(next);
      return next;
    },
    reset: () => {
      mem = undefined;
      try {
        localStorage.removeItem(storageKey);
      } catch {
        // nothing stored
      }
    },
  };
}

/** A short random id with a prefix, like the services' own. */
export const mockId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
