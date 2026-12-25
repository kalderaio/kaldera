import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiFetch, errorText, forgetAppTokens, tokenFor } from "@openkaldera/sdk";
import { BLOCK_KINDS, type Block, type BlockDataNow, type BlockRows, type Citation, type Conversation, type ConversationDetail, type Status, type Turn, type UsageRow } from "./contract_gen";

export const BASE = "/api/assistant/v1";
export const SETTINGS_BASE = `${BASE}/settings`;

const str = z.string();
const opt = <T extends z.ZodType>(s: T) => s.nullish().transform((v) => v ?? undefined);

export const blockSchema = z.looseObject({ kind: z.enum(BLOCK_KINDS), id: str }).transform((b) => b as unknown as Block);
const row = z.record(z.string(), z.unknown());
export const blockRowsSchema: z.ZodType<BlockRows> = z.object({
  data: z.array(row).nullish().transform((v) => v ?? []),
  layers: opt(z.array(z.array(row).nullish().transform((v) => v ?? []))),
  markers: opt(z.array(row)),
  total: z.number(),
  truncated: z.boolean(),
});
const blockDataSchema: z.ZodType<BlockDataNow> = z.intersection(
  blockRowsSchema,
  z.object({ hash: str, changed_since: z.string().nullish(), stored: blockRowsSchema.nullish() }),
);
export const citationSchema: z.ZodType<Citation> = z.object({ handle: str, label: str, href: str });

const conversation = z.object({
  id: str,
  title: str,
  app: opt(str),
  created_at: str,
  updated_at: str,
  expires_at: z.string().nullish(),
});

const turn = z.object({
  id: str,
  question: str,
  blocks: z.array(blockSchema).nullish().transform((v) => v ?? []),
  citations: z.array(citationSchema).nullish().transform((v) => v ?? []),
  tools: z
    .array(z.object({ call: opt(str), tool: opt(str), ok: opt(z.boolean()), ms: opt(z.number()) }))
    .nullish()
    .transform((v) => v ?? []),
  status: z.enum(["running", "finished", "cancelled", "failed"]),
  stop: opt(str),
  model: opt(str),
  feedback: z.enum(["up", "down"]).nullish(),
  created_at: str,
  finished_at: z.string().nullish(),
});

export const statusSchema: z.ZodType<Status> = z.object({
  mode: z.enum(["claude", "local", "off", "replay"]),
  models: opt(z.object({ chat: opt(str), deep: opt(str), light: opt(str) })),
  images: z.boolean(),
  languages: opt(z.array(str)),
  allowance: z.object({ input_tokens: opt(z.number()), output_tokens: opt(z.number()), cost: opt(z.number()), site_capped: opt(z.boolean()) }),
  running_turn: z.string().nullish(),
});

const listSchema = z.object({ conversations: z.array(conversation).nullish().transform((v) => v ?? []) });
const detailSchema = conversation.extend({ turns: z.array(turn).nullish().transform((v) => v ?? []) });

const usageRow = z.object({
  day: opt(str),
  person: opt(str),
  provider: opt(str),
  model: opt(str),
  turns: opt(z.number()),
  tool_calls: opt(z.number()),
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_read_tokens: opt(z.number()),
  cache_write_tokens: opt(z.number()),
  cost: z.number(),
});
const usageSchema = z.object({ rows: z.array(usageRow).nullish().transform((v) => v ?? []), total: usageRow });

export type StoredTurn = Turn & { citations: Citation[]; tools: NonNullable<Turn["tools"]> };
export type Detail = ConversationDetail & { turns: StoredTurn[] };

export const keys = {
  status: ["assistant", "status"] as const,
  list: (q: string) => ["assistant", "conversations", q] as const,
  lists: ["assistant", "conversations"] as const,
  detail: (id: string) => ["assistant", "conversation", id] as const,
  usage: (from: string, to: string, by: string) => ["assistant", "usage", from, to, by] as const,
  blockData: (conversation: string, block: string) => ["assistant", "block", conversation, block] as const,
};

export function useStatus(enabled = true) {
  return useQuery({ queryKey: keys.status, queryFn: () => apiFetch(`${BASE}/status`, statusSchema), enabled, staleTime: 30_000, retry: false });
}

export function useConversations(q: string) {
  return useQuery({
    queryKey: keys.list(q),
    queryFn: () => apiFetch(`${BASE}/conversations${q ? `?${new URLSearchParams({ q })}` : ""}`, listSchema).then((r) => r.conversations as Conversation[]),
  });
}

export function useConversation(id: string | null) {
  return useQuery({
    queryKey: keys.detail(id ?? ""),
    queryFn: () => apiFetch(`${BASE}/conversations/${encodeURIComponent(id!)}`, detailSchema) as Promise<Detail>,
    enabled: !!id,
  });
}

export const createConversation = (title: string, app?: string) =>
  apiFetch(`${BASE}/conversations`, conversation, { method: "POST", body: JSON.stringify({ title, ...(app ? { app } : {}) }) }) as Promise<Conversation>;

export function useRename() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { id: string; title: string }) =>
      apiFetch(`${BASE}/conversations/${encodeURIComponent(a.id)}`, conversation, { method: "PATCH", body: JSON.stringify({ title: a.title }) }),
    onSuccess: (_, a) => {
      void qc.invalidateQueries({ queryKey: keys.lists });
      void qc.invalidateQueries({ queryKey: keys.detail(a.id) });
    },
  });
}

export function useDelete() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`${BASE}/conversations/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }),
    onSuccess: (_, id) => {
      qc.removeQueries({ queryKey: keys.detail(id) });
      void qc.invalidateQueries({ queryKey: keys.lists });
    },
  });
}

export const cancelTurn = (conversationId: string, turnId: string) =>
  apiFetch(`${BASE}/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/cancel`, z.unknown(), { method: "POST" });

export type FeedbackReason = "wrong" | "unsupported" | "incomplete" | "unclear" | "other";

export function useRate(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { turn: string; rating: "up" | "down"; reason?: FeedbackReason }) =>
      apiFetch(`${BASE}/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(a.turn)}/feedback`, z.unknown(), {
        method: "POST",
        body: JSON.stringify({ rating: a.rating, ...(a.reason ? { reason: a.reason } : {}) }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.detail(conversationId) }),
  });
}

export function useUsage(from: string, to: string, by: "day" | "person" | "model") {
  return useQuery({
    queryKey: keys.usage(from, to, by),
    queryFn: () => apiFetch(`${BASE}/usage?${new URLSearchParams({ from, to, by })}`, usageSchema) as Promise<{ rows: UsageRow[]; total: UsageRow }>,
    retry: false,
  });
}

const blockPath = (conversation: string, block: string) => `${BASE}/conversations/${encodeURIComponent(conversation)}/blocks/${encodeURIComponent(block)}`;

/** A view's rows, read again with the person's rights; a live answer seeds it with the rows it streamed. */
export function useBlockData(conversation: string | null, block: string) {
  return useQuery({
    queryKey: keys.blockData(conversation ?? "", block),
    queryFn: () => apiFetch(`${blockPath(conversation!, block)}/data`, blockDataSchema),
    enabled: !!conversation,
    staleTime: 30 * 60_000,
    retry: false,
  });
}

/** Saves a view's rows as CSV, fetched with the same token as the other calls. */
export async function downloadBlockCsv(conversation: string, block: string, title: string): Promise<void> {
  const url = `${blockPath(conversation, block)}/export.csv`;
  const get = async () => {
    const token = await tokenFor(url);
    return fetch(url, { headers: { Accept: "text/csv", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, cache: "no-store" });
  };
  let res = await get();
  if (res.status === 401) {
    forgetAppTokens();
    res = await get();
  }
  if (!res.ok) throw new ApiError(res.status, errorText(await res.text().catch(() => "")) || res.statusText);
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = href;
  a.download = `${csvName(title)}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

export const csvName = (title: string) =>
  title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 80) || "view";
