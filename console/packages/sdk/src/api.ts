import { z } from "zod";
import { format } from "@openkaldera/i18n";
import { sdkMessages } from "./messages";
import { mockFor } from "./mockApi";

const TOKEN_KEY = "kal.token";

/** Error from an API call. `status` is the HTTP status, so callers can tell 401 from 503. */
export class ApiError extends Error {
  readonly status: number;
  /** The body's "code", when the service names the error (e.g. mfa_required). */
  readonly code: string;
  /** Seconds from Retry-After on a 429. */
  readonly retryAfter: number | null;
  /** The request's ID in the service's logs. */
  readonly requestId: string;
  /** The field the service found at fault, when it is one. */
  readonly field: string;
  constructor(status: number, message: string, code = "", retryAfter: number | null = null, at: { requestId?: string; field?: string } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.requestId = at.requestId ?? "";
    this.field = at.field ?? "";
  }
}

/** Asks the person to confirm a second factor; resolves true once the session holds a fresh token. */
export type StepUpHandler = () => Promise<boolean>;
let stepUpHandler: StepUpHandler | null = null;
let stepUpPending: Promise<boolean> | null = null;

/** The shell registers the step-up dialog here; null removes it. */
export function setStepUpHandler(handler: StepUpHandler | null): void {
  stepUpHandler = handler;
}

/** One step-up at a time: requests refused together wait for the same dialog. */
export function requestStepUp(): Promise<boolean> {
  if (!stepUpHandler) return Promise.resolve(false);
  if (!stepUpPending) {
    stepUpPending = stepUpHandler()
      .catch(() => false)
      .finally(() => {
        stepUpPending = null;
      });
  }
  return stepUpPending;
}

// The token lives in sessionStorage until IAM sign-in replaces it. It is never written to localStorage.
export function getToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  sessionStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  sessionStorage.removeItem(TOKEN_KEY);
}

// Services that accept only the person's token exchanged for their app, by path prefix. The exchanged token is kept in
// memory until shortly before it expires, and the session token is never sent to them instead.
const appTokens = new Map<string, string>();
const exchanged = new Map<string, { session: string; until: number; token: Promise<string> }>();
const grantSchema = z.object({ token: z.string().min(1), expires_at: z.string() });

/** Calls under `prefix` (e.g. "/api/assistant/") carry the person's token exchanged for app `app`. */
export function registerAppToken(prefix: string, app: string): void {
  appTokens.set(prefix, app);
}

/** The token a call to `path` carries: an app's exchanged token where one is registered, else the session's. */
export async function tokenFor(path: string): Promise<string | null> {
  const app = [...appTokens].find(([prefix]) => path.startsWith(prefix))?.[1];
  const session = getToken();
  if (!app || !session) return session;
  const held = exchanged.get(app);
  if (held && held.session === session && held.until > Date.now()) return held.token;
  const token = apiFetch("/api/iam/v1/tokens:exchange", grantSchema, { method: "POST", body: JSON.stringify({ audience: app, ttl_seconds: 900 }) });
  const entry = { session, until: Date.now() + 60_000, token: token.then((g) => g.token) };
  exchanged.set(app, entry);
  try {
    const g = await token;
    entry.until = Date.parse(g.expires_at) - 60_000;
    return g.token;
  } catch (e) {
    exchanged.delete(app);
    throw e;
  }
}

/** Forgets exchanged tokens, e.g. after a service refused one. */
export function forgetAppTokens(): void {
  exchanged.clear();
}

/** Calls a backend through its proxy prefix; a response that does not match the schema is an error. */
export async function apiFetch<T>(
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = {},
): Promise<T> {
  let res = await send(path, init);
  let text = await res.text();
  if (res.status === 401 && [...appTokens.keys()].some((p) => path.startsWith(p))) {
    forgetAppTokens();
    res = await send(path, init);
    text = await res.text();
  }
  // A critical action asks for a recent second factor: confirm it once, then repeat the request with the new token.
  if (res.status === 403 && errorCode(text) === "mfa_required" && (await requestStepUp())) {
    res = await send(path, init);
    text = await res.text();
  }
  if (!res.ok) {
    const retry = Number(res.headers.get("Retry-After"));
    throw new ApiError(
      res.status,
      errorText(text) || res.statusText || format(sdkMessages, "requestFailed"),
      errorCode(text),
      res.headers.has("Retry-After") && Number.isFinite(retry) ? retry : null,
      { requestId: textField(text, "request_id") || (res.headers.get("X-Request-Id") ?? ""), field: textField(text, "field") },
    );
  }
  const body: unknown = text ? JSON.parse(text) : undefined;
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, format(sdkMessages, "unexpected", { path, issue: parsed.error.issues[0]?.message ?? "invalid" }));
  }
  return parsed.data;
}

async function send(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = await tokenFor(path);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  // JSON unless the caller declared the body's type (an upload sends the file's own).
  if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json");
  try {
    const mock = mockFor(path);
    return mock ? await mock.handle(path, { ...init, headers }) : await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, format(sdkMessages, "unreachable"));
  }
}

/** The "code" field of a JSON error body, or "". */
export function errorCode(body: string): string {
  return textField(body, "code");
}

function textField(body: string, key: string): string {
  const text = body.trim();
  if (!text.startsWith("{")) return "";
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    return typeof v[key] === "string" ? v[key] : "";
  } catch {
    return "";
  }
}

/** The message of an error response: the "error" (or "message") field of a JSON body, else the body as text. */
export function errorText(body: string): string {
  const text = body.trim();
  if (!text.startsWith("{")) return text;
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    for (const k of ["error", "message", "detail"]) if (typeof v[k] === "string" && v[k]) return v[k] as string;
  } catch {
    // not JSON after all
  }
  return text;
}
