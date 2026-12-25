/** Assessments API. Edits and workflow steps carry the version they apply to (If-Match). */
import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiFetch, getToken } from "@openkaldera/sdk";
import { assessmentSchema, BASE, eventTypeSchema, levelsSchema, volcanoSchema, type Assessment, type AssessmentText, type Kind, type Status } from "./schemas";

/**
 * A report's zone is the volcano's; when the service leaves it empty, the volcano's configuration fills it, so
 * dates are never computed in no zone at all.
 */
function useZoneFill() {
  const vols = useVolcanoes();
  return <T extends { volcano: string; timezone: string }>(a: T): T => (a.timezone ? a : { ...a, timezone: vols.data?.find((v) => v.id === a.volcano)?.timezone || "UTC" });
}

export type ListQuery = { volcano: string; kind?: Kind | ""; status?: Status | ""; start?: number; end?: number; limit: number; offset: number };

export function useAssessments(q: ListQuery | null) {
  const fill = useZoneFill();
  return useQuery({
    queryKey: ["events", "assessments", "list", q],
    queryFn: () => {
      const p = new URLSearchParams({ volcano: q!.volcano, limit: String(q!.limit), offset: String(q!.offset) });
      if (q!.kind) p.set("kind", q!.kind);
      if (q!.status) p.set("status", q!.status);
      if (q!.start !== undefined) p.set("start", new Date(q!.start).toISOString());
      if (q!.end !== undefined) p.set("end", new Date(q!.end).toISOString());
      return apiFetch(`${BASE}/assessments?${p}`, z.object({ assessments: z.array(assessmentSchema).nullish().transform((v) => v ?? []), total: z.number().nullish().transform((v) => v ?? 0) }));
    },
    enabled: !!q?.volcano,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    select: (d) => ({ ...d, assessments: d.assessments.map(fill) }),
  });
}

export function useAssessment(id: string | null) {
  const fill = useZoneFill();
  return useQuery({
    queryKey: ["events", "assessments", "one", id],
    queryFn: () => apiFetch(`${BASE}/assessments/${encodeURIComponent(id!)}`, assessmentSchema),
    enabled: !!id,
    select: fill,
  });
}

export function useLevels(volcano: string | null) {
  return useQuery({
    queryKey: ["events", "activity-levels", volcano],
    queryFn: () => apiFetch(`${BASE}/activity-levels?volcano=${encodeURIComponent(volcano!)}`, levelsSchema),
    enabled: !!volcano,
    staleTime: 30_000,
  });
}

export function useVolcanoes() {
  return useQuery({
    queryKey: ["events", "volcanoes", "assessment"],
    queryFn: async () => (await apiFetch(`${BASE}/volcanoes`, z.object({ volcanoes: z.array(volcanoSchema) }))).volcanoes,
    staleTime: 300_000,
  });
}

export function useEventTypes() {
  return useQuery({
    queryKey: ["events", "types", "assessment"],
    queryFn: async () => (await apiFetch(`${BASE}/event-types`, z.object({ types: z.array(eventTypeSchema) }))).types,
    staleTime: 300_000,
  });
}

/** A change refused because someone else saved first (HTTP 412): their current version. */
export class AssessmentConflict extends Error {
  constructor(readonly current: Assessment) {
    super("conflict");
    this.name = "AssessmentConflict";
  }
}

/** A daily or weekly report that already exists for the period (HTTP 409 on create). */
export class AlreadyExists extends Error {
  constructor(readonly existingId: string) {
    super("exists");
    this.name = "AlreadyExists";
  }
}

async function send(method: string, path: string, body?: unknown, ifMatch?: number): Promise<Assessment> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (ifMatch !== undefined) headers["If-Match"] = `"${ifMatch}"`;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "The events service cannot be reached.");
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // plain text
  }
  if (res.status === 412) {
    const parsed = z.object({ current: assessmentSchema }).safeParse(json);
    if (parsed.success) throw new AssessmentConflict(parsed.data.current);
  }
  if (res.status === 409) {
    const parsed = z.object({ existing_id: z.string() }).safeParse(json);
    if (parsed.success) throw new AlreadyExists(parsed.data.existing_id);
  }
  if (!res.ok) throw new ApiError(res.status, (json as { error?: string } | null)?.error ?? (text.trim() || res.statusText));
  return assessmentSchema.parse(json);
}

const one = (id: string) => `${BASE}/assessments/${encodeURIComponent(id)}`;

export function createAssessment(input: { volcano: string; kind: Kind; period_start: string; period_end?: string }): Promise<Assessment> {
  return send("POST", `${BASE}/assessments`, input);
}

export function saveText(a: Assessment, text: AssessmentText, version = a.version): Promise<Assessment> {
  return send("PUT", one(a.id), text, version);
}

export type Step = "refresh" | "submit" | "return" | "publish" | "withdraw";

export function step(a: Assessment, s: Step, comment = ""): Promise<Assessment> {
  return send("POST", `${one(a.id)}/${s}`, s === "refresh" ? {} : { comment }, a.version);
}

/** Puts a changed assessment in the caches (its own query) and refetches the lists and levels that show it. */
export function applyAssessment(qc: QueryClient, a: Assessment): void {
  qc.setQueryData<Assessment>(["events", "assessments", "one", a.id], (old) => (old && !a.snapshot ? { ...a, snapshot: old.snapshot, transitions: old.transitions } : a));
  void qc.invalidateQueries({ queryKey: ["events", "assessments", "list"] });
  if (a.status === "published" || a.status === "withdrawn") void qc.invalidateQueries({ queryKey: ["events", "activity-levels"] });
}
