/** Reading and saving events (optimistic concurrency), and applying a change to every cached view. */
import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiFetch, getToken } from "@openkaldera/sdk";
import { BASE } from "./base";
import { withCatalogue } from "./catalogues";
import { CatalogEvent, EventInput, eventSchema, revisionSchema } from "./schemas";

export type EventQuery = { volcano: string; catalogue?: string; start: number; end: number; types?: string[]; statuses?: string[]; mode?: string; limit?: number; deleted?: boolean; offset?: number; total?: boolean };

export function eventsKey(q: EventQuery) {
  return ["events", "list", q] as const;
}

export function eventsUrl(q: EventQuery): string {
  const p = new URLSearchParams({ volcano: q.volcano, start: new Date(q.start).toISOString(), end: new Date(q.end).toISOString(), limit: String(q.limit ?? 2000) });
  if (q.types?.length) p.set("type", q.types.join(","));
  if (q.statuses?.length) p.set("status", q.statuses.join(","));
  if (q.mode) p.set("mode", q.mode);
  if (q.deleted) p.set("deleted", "true");
  if (q.offset) p.set("offset", String(q.offset));
  if (q.total) p.set("total", "true");
  withCatalogue(p, q.catalogue);
  return `${BASE}/events?${p}`;
}

export function useEvents(q: EventQuery | null) {
  return useQuery({
    queryKey: q ? eventsKey(q) : ["events", "list", "none"],
    queryFn: () => apiFetch(eventsUrl(q!), z.object({ events: z.array(eventSchema).nullish().transform((v) => v ?? []), next: z.string().nullish(), total: z.number().nullish() })),
    enabled: !!q && !!q.volcano,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

export function useEvent(id: string | null) {
  return useQuery({
    queryKey: ["events", "one", id],
    queryFn: () => apiFetch(`${BASE}/events/${encodeURIComponent(id!)}`, eventSchema),
    enabled: !!id,
  });
}

export function fetchEvent(qc: QueryClient, id: string): Promise<CatalogEvent> {
  return qc.fetchQuery({ queryKey: ["events", "one", id], queryFn: () => apiFetch(`${BASE}/events/${encodeURIComponent(id)}`, eventSchema) });
}

export function useRevisions(id: string | null) {
  return useQuery({
    queryKey: ["events", "revisions", id],
    queryFn: () => apiFetch(`${BASE}/events/${encodeURIComponent(id!)}/revisions`, z.object({ revisions: z.array(revisionSchema).nullish().transform((v) => v ?? []) })),
    select: (d) => d.revisions,
    enabled: !!id,
  });
}

/** A save refused because someone else changed the event first (HTTP 412): the server's current version. */
export class ConflictError extends Error {
  constructor(readonly current: CatalogEvent) {
    super("conflict");
    this.name = "ConflictError";
  }
}

export async function send(method: string, path: string, body?: unknown, ifMatch?: number): Promise<CatalogEvent | null> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (ifMatch !== undefined) headers["If-Match"] = `"${ifMatch}"`;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "The event service cannot be reached.");
  }
  const text = await res.text();
  if (res.status === 412) {
    const parsed = z.object({ current: eventSchema }).safeParse(text ? JSON.parse(text) : null);
    if (parsed.success) throw new ConflictError(parsed.data.current);
  }
  if (!res.ok) {
    let msg = text.trim();
    try {
      msg = (JSON.parse(text) as { error?: string }).error ?? msg;
    } catch {
      // plain text
    }
    throw new ApiError(res.status, msg || res.statusText);
  }
  if (!text) return null;
  return eventSchema.parse(JSON.parse(text));
}

export function createEvent(input: EventInput): Promise<CatalogEvent> {
  return send("POST", `${BASE}/events`, input) as Promise<CatalogEvent>;
}

export function updateEvent(id: string, version: number, input: EventInput): Promise<CatalogEvent> {
  return send("PUT", `${BASE}/events/${encodeURIComponent(id)}`, input, version) as Promise<CatalogEvent>;
}

export function deleteEvent(id: string, version: number): Promise<CatalogEvent | null> {
  return send("DELETE", `${BASE}/events/${encodeURIComponent(id)}`, undefined, version);
}

export function restoreEvent(id: string): Promise<CatalogEvent | null> {
  return send("POST", `${BASE}/events/${encodeURIComponent(id)}/restore`);
}

export type ChangeAction = "create" | "update" | "delete" | "restore" | "measure" | "locate" | "classify";

/** Applies one change to every cached list and to the event's own query, so all views update without a reload. */
export function applyChange(qc: QueryClient, action: ChangeAction, e: CatalogEvent): void {
  qc.setQueryData(["events", "one", e.id], e);
  // A numbered page cannot take a change in place (it would shift every later page): ask again for it.
  void qc.invalidateQueries({ queryKey: ["events", "list"], predicate: (query) => (query.queryKey[2] as EventQuery | undefined)?.total === true });
  qc.setQueriesData<{ events: CatalogEvent[]; next?: string | null; total?: number | null }>({ queryKey: ["events", "list"] }, (old) => {
    if (!old || !Array.isArray(old.events) || old.total != null) return old;
    const rest = old.events.filter((x) => x.id !== e.id);
    if (action === "delete" || e.deleted_at) return { ...old, events: rest };
    return { ...old, events: [e, ...rest].sort((a, b) => Date.parse(b.time) - Date.parse(a.time)) };
  });
  void qc.invalidateQueries({ queryKey: ["events", "revisions", e.id] });
}
