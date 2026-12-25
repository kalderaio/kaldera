/**
 * One turn's answer, streamed as Server-Sent Events over fetch (the session token goes in the Authorization header,
 * which EventSource cannot send). The assistant never asks for a step-up: a refusal is reported as it came.
 */
import { ApiError, errorCode, errorText, forgetAppTokens, readSse, tokenFor } from "@openkaldera/sdk";
import type { Block, BlockRows, PageContext } from "./contract_gen";
import { BASE, blockRowsSchema, blockSchema } from "./api";

export type TurnEvent =
  | { type: "turn.started"; turn: string }
  | { type: "text.delta"; text: string }
  | { type: "tool.started"; call: string; tool: string; label: string }
  | { type: "tool.finished"; call: string; ok: boolean; ms: number }
  | { type: "block"; block: Block; rows?: BlockRows }
  | { type: "usage"; input: number; output: number; cache_read: number; cache_write: number; cost: number }
  | { type: "turn.finished"; stop: string }
  | { type: "error"; code: string; message: string };

const s = (v: unknown) => (typeof v === "string" ? v : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** One SSE event as a TurnEvent; unknown or malformed events are null and ignored. */
export function parseTurnEvent(event: string, data: string): TurnEvent | null {
  let d: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(data);
    if (!v || typeof v !== "object") return null;
    d = v as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (event) {
    case "turn.started":
      return s(d.turn) ? { type: event, turn: s(d.turn) } : null;
    case "text.delta":
      return { type: event, text: s(d.text) };
    case "tool.started":
      return { type: event, call: s(d.call), tool: s(d.tool), label: s(d.label) };
    case "tool.finished":
      return { type: event, call: s(d.call), ok: d.ok === true, ms: n(d.ms) };
    case "block": {
      const b = blockSchema.safeParse(d.block);
      if (!b.success) return null;
      const rows = blockRowsSchema.safeParse(d.rows);
      return rows.success ? { type: event, block: b.data, rows: rows.data } : { type: event, block: b.data };
    }
    case "usage":
      return { type: event, input: n(d.input), output: n(d.output), cache_read: n(d.cache_read), cache_write: n(d.cache_write), cost: n(d.cost) };
    case "turn.finished":
      return { type: event, stop: s(d.stop) || "end_turn" };
    case "error":
      return { type: event, code: s(d.code), message: s(d.message) };
    default:
      return null;
  }
}

export type TurnImage = { media_type: "image/png"; data: string };
export type TurnRequest = { text: string; context?: PageContext; deep?: boolean; images?: TurnImage[] };

/** The largest view the service takes, before base64. */
export const MAX_IMAGE_BYTES = 5 << 20;

/** A PNG as the turn sends it; null when it is not a PNG or too large. */
export async function pngImage(b: Blob): Promise<TurnImage | null> {
  if (b.type !== "image/png" || b.size === 0 || b.size > MAX_IMAGE_BYTES) return null;
  const bytes = new Uint8Array(await b.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { media_type: "image/png", data: btoa(bin) };
}

/**
 * Asks and reads the answer until the stream ends or the signal aborts. A refused request throws ApiError with the
 * status (409 a turn is running, 429 an allowance is used up, 503 the assistant is off).
 */
export async function streamTurn(conversation: string, req: TurnRequest, onEvent: (e: TurnEvent) => void, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<void> {
  const url = `${BASE}/conversations/${encodeURIComponent(conversation)}/turns`;
  const post = async () => {
    const token = await tokenFor(url);
    return fetchImpl(url, {
      method: "POST",
      headers: { Accept: "text/event-stream", "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(req),
      cache: "no-store",
      signal,
    }).catch((e: unknown) => {
      if (signal.aborted) throw e;
      throw new ApiError(0, "");
    });
  };
  let res = await post();
  // An exchanged token that expired early: exchange again once.
  if (res.status === 401) {
    forgetAppTokens();
    res = await post();
  }
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    const retry = Number(res.headers.get("Retry-After"));
    throw new ApiError(res.status, errorText(text) || res.statusText, errorCode(text), res.headers.has("Retry-After") && Number.isFinite(retry) ? retry : null);
  }
  await readSse(
    res.body,
    {
      onEvent: (e) => {
        const ev = parseTurnEvent(e.event, e.data);
        if (ev) onEvent(ev);
      },
    },
    signal,
  );
}
