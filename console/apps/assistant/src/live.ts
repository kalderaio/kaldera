/**
 * Turns being answered, by conversation, held in memory only (never in browser storage). They live outside the
 * components so an answer keeps streaming while the panel is closed, the page changes or the full app opens. Once
 * the stored conversation holds the finished turn, the live copy is dropped.
 */
import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@openkaldera/sdk";
import type { Block, BlockDataNow, BlockRows, PageContext } from "./contract_gen";
import { cancelTurn, createConversation, keys, type Detail } from "./api";
import { streamTurn, type TurnEvent, type TurnImage } from "./stream";

export type LiveTool = { call: string; tool: string; label: string; ok?: boolean; ms?: number; done: boolean };
export type Segment = { kind: "text"; text: string; live: boolean } | { kind: "block"; block: Block; rows?: BlockRows };
export type TurnProblem = "off" | "forbidden" | "running" | "limit" | "siteCapped" | "notImplemented" | "iam" | "unreachable" | "failed" | "stream";

export type LiveTurn = {
  id: string | null;
  question: string;
  context?: PageContext;
  segments: Segment[];
  tools: LiveTool[];
  status: "sending" | "streaming" | "finished" | "cancelled" | "failed";
  stop?: string;
  problem?: { kind: TurnProblem; message: string; retryAfter?: number | null };
};

const turns = new Map<string, LiveTurn>();
const aborts = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function put(conversation: string, t: LiveTurn | null) {
  if (t) turns.set(conversation, t);
  else turns.delete(conversation);
  listeners.forEach((l) => l());
}

export function useLiveTurn(conversation: string | null): LiveTurn | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => (conversation ? (turns.get(conversation) ?? null) : null),
    () => null,
  );
}

export const isRunning = (t: LiveTurn | null) => !!t && (t.status === "sending" || t.status === "streaming");

/** Folds one event into the turn. Text deltas grow the last live text; a text block replaces it, other blocks follow. */
export function apply(t: LiveTurn, e: TurnEvent): LiveTurn {
  switch (e.type) {
    case "turn.started":
      return { ...t, id: e.turn, status: "streaming" };
    case "text.delta": {
      const last = t.segments[t.segments.length - 1];
      if (last?.kind === "text" && last.live) return { ...t, segments: [...t.segments.slice(0, -1), { ...last, text: last.text + e.text }] };
      return { ...t, segments: [...t.segments, { kind: "text", text: e.text, live: true }] };
    }
    case "tool.started":
      return { ...t, tools: [...t.tools, { call: e.call, tool: e.tool, label: e.label, done: false }] };
    case "tool.finished":
      return { ...t, tools: t.tools.map((x) => (x.call === e.call ? { ...x, ok: e.ok, ms: e.ms, done: true } : x)) };
    case "block": {
      const last = t.segments[t.segments.length - 1];
      const settled = t.segments.map((x) => (x.kind === "text" ? { ...x, live: false } : x));
      const seg: Segment = e.rows ? { kind: "block", block: e.block, rows: e.rows } : { kind: "block", block: e.block };
      if (e.block.kind === "text" && last?.kind === "text" && last.live) return { ...t, segments: [...settled.slice(0, -1), seg] };
      return { ...t, segments: [...settled, seg] };
    }
    case "turn.finished":
      return {
        ...t,
        stop: e.stop,
        status: e.stop === "cancelled" ? "cancelled" : e.stop === "error" ? "failed" : "finished",
        segments: t.segments.map((x) => (x.kind === "text" ? { ...x, live: false } : x)),
        tools: t.tools.map((x) => ({ ...x, done: true })),
      };
    case "error":
      return { ...t, problem: { kind: "stream", message: e.message || e.code } };
    case "usage":
      return t;
  }
}

function problemOf(e: unknown): NonNullable<LiveTurn["problem"]> {
  if (!(e instanceof ApiError)) return { kind: "failed", message: e instanceof Error ? e.message : String(e) };
  const kind: TurnProblem = problemKind(e);
  return { kind, message: e.message, retryAfter: e.retryAfter };
}

export function problemKind(e: ApiError): TurnProblem {
  switch (e.code) {
    case "assistant_off":
      return "off";
    case "allowance_reached":
      return "limit";
    case "site_capped":
      return "siteCapped";
    case "turn_running":
      return "running";
    case "not_implemented":
      return "notImplemented";
    case "iam_unavailable":
      return "iam";
    case "assistant_token_required":
    case "app_refused":
      return "forbidden";
  }
  if (e.status === 503) return "off";
  if (e.status === 401 || e.status === 403) return "forbidden";
  if (e.status === 409) return "running";
  if (e.status === 429) return "limit";
  if (e.status === 501) return "notImplemented";
  return e.status === 0 ? "unreachable" : "failed";
}

/** Drops the live copy once the stored conversation has the turn, finished. */
async function settle(qc: QueryClient, conversation: string, id: string | null) {
  await qc.invalidateQueries({ queryKey: keys.detail(conversation) });
  void qc.invalidateQueries({ queryKey: keys.lists });
  const stored = qc.getQueryData<Detail>(keys.detail(conversation));
  const t = turns.get(conversation);
  if (t && !isRunning(t) && id && stored?.turns.some((x) => x.id === id && x.status !== "running")) put(conversation, null);
}

/**
 * Asks a question; without a conversation one is made first (titled by the question) and handed to onConversation.
 */
export async function ask(o: {
  qc: QueryClient;
  conversation: string | null;
  text: string;
  context?: PageContext;
  deep?: boolean;
  images?: TurnImage[];
  app?: string;
  onConversation?: (id: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<LiveTurn["problem"] | null> {
  let conversation = o.conversation;
  const pending: LiveTurn = { id: null, question: o.text, context: o.context, segments: [], tools: [], status: "sending" };
  if (!conversation) {
    try {
      conversation = (await createConversation(o.text.slice(0, 80), o.app)).id;
    } catch (e) {
      return problemOf(e);
    }
    void o.qc.invalidateQueries({ queryKey: keys.lists });
    o.onConversation?.(conversation);
  }
  const conv = conversation;
  if (isRunning(turns.get(conv) ?? null)) return null;
  const ac = new AbortController();
  aborts.set(conv, ac);
  let t = pending;
  put(conv, t);
  try {
    const req = { text: o.text, ...(o.context ? { context: o.context } : {}), ...(o.deep ? { deep: true } : {}), ...(o.images?.length ? { images: o.images } : {}) };
    await streamTurn(conv, req, (e) => {
      t = apply(t, e);
      put(conv, t);
      // The stored answer reads the same rows without running the query again.
      if (e.type === "block" && e.rows) o.qc.setQueryData<BlockDataNow>(keys.blockData(conv, e.block.id), { ...e.rows, hash: "hash" in e.block ? (e.block.hash ?? "") : "", changed_since: null });
    }, ac.signal, o.fetchImpl);
    // The stream ended without turn.finished: the connection dropped, unless the person cancelled.
    if (isRunning(t)) {
      t = ac.signal.aborted
        ? apply(t, { type: "turn.finished", stop: "cancelled" })
        : { ...apply(t, { type: "turn.finished", stop: "error" }), problem: t.problem ?? { kind: "stream", message: "" } };
    }
  } catch (e) {
    t = ac.signal.aborted ? apply(t, { type: "turn.finished", stop: "cancelled" }) : { ...t, status: "failed", problem: problemOf(e) };
  } finally {
    aborts.delete(conv);
  }
  put(conv, t);
  if (t.id) await settle(o.qc, conv, t.id).catch(() => {});
  return null;
}

/** Stops the running turn: the service stores it as cancelled with what it had streamed. */
export function cancel(conversation: string) {
  const t = turns.get(conversation);
  if (t?.id) void cancelTurn(conversation, t.id).catch(() => {});
  aborts.get(conversation)?.abort();
}

/** Forgets a conversation's live turn (after it was deleted). */
export function forget(conversation: string) {
  aborts.get(conversation)?.abort();
  put(conversation, null);
}
