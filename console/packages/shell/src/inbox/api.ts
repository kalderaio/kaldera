import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import type { Notification } from "@openkaldera/app-sdk";

/** The inbox the alarms service keeps for each person: past alarms and the messages apps showed them. */
const BASE = "/api/alarms/v1/inbox";

export const inboxItemSchema = z.object({
  id: z.string(),
  kind: z.enum(["alarm", "message"]),
  /** The item's ids in the bell. */
  keys: z.array(z.string()),
  source: z.string(),
  severity: z.string(),
  title: z.string(),
  detail: z.string(),
  state: z.string(),
  at: z.string(),
  closed_at: z.string().nullable(),
  for_me: z.boolean(),
  href: z.string(),
  read: z.boolean(),
});
export type InboxItem = z.infer<typeof inboxItemSchema>;

const pageSchema = z.object({ items: z.array(inboxItemSchema), next: z.string(), unread: z.number(), keep_days: z.number() });
export type InboxPage = z.infer<typeof pageSchema>;
const unreadSchema = z.object({ unread: z.number() });

export type InboxFilter = { unread: boolean; mine: boolean; kind: "" | "alarm" | "message"; source: string; q: string };

export function fetchInbox(f: InboxFilter, before: string, signal?: AbortSignal): Promise<InboxPage> {
  const p = new URLSearchParams();
  if (f.unread) p.set("unread", "true");
  if (f.mine) p.set("mine", "true");
  if (f.kind) p.set("kind", f.kind);
  if (f.source) p.set("source", f.source);
  if (f.q) p.set("q", f.q);
  if (before) p.set("before", before);
  return apiFetch(`${BASE}${p.size ? `?${p}` : ""}`, pageSchema, { signal });
}

const post = (path: string, body: unknown): RequestInit & { path: string } => ({
  path: `${BASE}${path}`,
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export function markInbox(body: { ids: string[]; read: boolean } | { all: true }): Promise<{ unread: number }> {
  const { path, ...init } = post("/read", body);
  return apiFetch(path, unreadSchema, init);
}

/** Sources the inbox also holds; stations are live states only. */
const KEPT = ["alarm:", "alert:", "incident:", "app:"];

/** Tells the inbox what was read in the bell. The bell keeps its own state, so a failure changes nothing there. */
export function markBellRead(ids: string[]): void {
  const kept = ids.filter((id) => KEPT.some((k) => id.startsWith(k))).slice(0, 500);
  if (kept.length > 0) markInbox({ ids: kept, read: true }).catch(() => {});
}

/** A new message id. Not crypto.randomUUID: that is missing when the console is opened over plain HTTP. */
export function messageId(): string {
  return `m-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Keeps a message an app showed. The message is already on screen, so a failure is not reported. */
export function keepMessage(id: string, n: Notification, app: string, path: string): void {
  const title = n.header.trim().slice(0, 300);
  if (!title) return;
  const { path: url, ...init } = post("/messages", { id, type: n.type, title, detail: (n.content ?? "").slice(0, 2000), app: app.slice(0, 63), href: path.length <= 500 ? path : "" });
  apiFetch(url, inboxItemSchema, init).catch(() => {});
}
