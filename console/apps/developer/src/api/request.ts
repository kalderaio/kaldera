/**
 * "Try it": a read-only call made with the person's own sign-in, through the console's proxy (or an app's preview
 * model, as every app's calls are). Only GET is ever sent; anything else is shown as a command to run elsewhere.
 */
import { getToken, mockFor } from "@openkaldera/sdk";
import type { Param } from "./openapi";

export const canSend = (method: string) => method.toUpperCase() === "GET";

/** The request URL: path parameters filled in, query parameters with a value appended (a list split on commas). */
export function buildUrl(base: string, path: string, params: Param[], values: Record<string, string>): string {
  const filled = path.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(values[name] ?? ""));
  const q = new URLSearchParams();
  for (const p of params) {
    if (p.in !== "query") continue;
    const v = (values[p.name] ?? "").trim();
    if (!v) continue;
    const isList = p.schema?.type === "array";
    for (const part of isList ? v.split(",").map((s) => s.trim()).filter(Boolean) : [v]) q.append(p.name, part);
  }
  const qs = q.toString();
  return `${base}${filled}${qs ? `?${qs}` : ""}`;
}

/** Path parameters without a value: the request cannot be made until they are filled. */
export const missing = (path: string, values: Record<string, string>) =>
  [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!).filter((n) => !(values[n] ?? "").trim());

export type TryResult = { status: number; statusText: string; ms: number; contentType: string; bytes: number; body: string; json: boolean; truncated: boolean };

const SHOW = 200_000;

export class RefusedError extends Error {
  constructor(method: string) {
    super(`${method.toUpperCase()} is not sent from the reference`);
    this.name = "RefusedError";
  }
}

/** Sends a GET with the signed-in person's token. Throws RefusedError, before anything is sent, for other methods. */
export async function send(method: string, url: string, fetchImpl: typeof fetch = (u, i) => fetch(u, i)): Promise<TryResult> {
  if (!canSend(method)) throw new RefusedError(method);
  const headers = new Headers({ Accept: "application/json" });
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const init: RequestInit = { method: "GET", headers };
  const started = performance.now();
  const mock = mockFor(url);
  const res = mock ? await mock.handle(url, init) : await fetchImpl(url, init);
  const contentType = res.headers.get("Content-Type") ?? "";
  const buf = await res.arrayBuffer();
  const ms = Math.round(performance.now() - started);
  const textual = !contentType || /json|text|xml|ndjson|yaml|csv|event-stream/i.test(contentType);
  let body = textual ? new TextDecoder().decode(buf) : "";
  let json = false;
  if (textual && /json/i.test(contentType) && !/ndjson/i.test(contentType)) {
    try {
      body = JSON.stringify(JSON.parse(body), null, 2);
      json = true;
    } catch {
      // not JSON after all: shown as text
    }
  }
  const truncated = body.length > SHOW;
  return { status: res.status, statusText: res.statusText, ms, contentType, bytes: buf.byteLength, body: truncated ? body.slice(0, SHOW) : body, json, truncated };
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The request as a curl command, with a placeholder for the token (never the real one). */
export function curl(method: string, url: string, body?: string, contentType = "application/json"): string {
  const lines = [`curl -X ${method.toUpperCase()} ${shellQuote(url)}`, `  -H "Authorization: Bearer $KALDERA_TOKEN"`];
  if (body !== undefined) lines.push(`  -H ${shellQuote(`Content-Type: ${contentType}`)}`, `  --data ${shellQuote(body)}`);
  return lines.join(" \\\n");
}
