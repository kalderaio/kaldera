/** Catalogues: the official one (main), others for research and training, and external ones imported from another agency. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, resourceName, usePermissions } from "@openkaldera/sdk";
import { BASE } from "./base";
import { eventSchema } from "./schemas";

export const MAIN = "main";

export const CATALOGUE_KINDS = ["official", "research", "training", "external"] as const;
export type CatalogueKind = (typeof CATALOGUE_KINDS)[number];

export const MEMBER_ROLES = ["viewer", "analyst", "reviewer", "owner"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const AUTOMATIC_TASKS = ["measure", "locate", "classify"] as const;
export type AutomaticTask = (typeof AUTOMATIC_TASKS)[number];

const strs = z.array(z.string()).nullish().transform((v) => v ?? []);
const str = z.string().nullish().transform((v) => v ?? "");
const num = z.number().nullish().transform((v) => v ?? null);

export const toleranceSchema = z.object({ time_s: z.number(), distance_km: z.number(), magnitude: z.number() });
export type MatchTolerance = z.infer<typeof toleranceSchema>;

/** The server's tolerances when a catalogue names none. */
export const DEFAULT_TOLERANCE: MatchTolerance = { time_s: 10, distance_km: 30, magnitude: 1 };

export const externalSourceSchema = z.object({ agency: z.string(), fdsnws: str, description: str });
export type ExternalSource = z.infer<typeof externalSourceSchema>;

export const catalogueMemberSchema = z.object({
  kind: z.enum(["user", "group"]),
  id: z.string(),
  role: z.enum(MEMBER_ROLES),
  /** When the role ends; null for never. */
  expires_at: z.string().nullish().transform((v) => v ?? null),
});
export type CatalogueMember = z.infer<typeof catalogueMemberSchema>;

export const catalogueSchema = z.object({
  /** The full name, //events.openkaldera.org/catalogues/{id}. */
  name: z.string().nullish().transform((v) => v ?? ""),
  id: z.string(),
  display_name: z.string().nullish().transform((v) => v ?? ""),
  kind: z.enum(CATALOGUE_KINDS),
  volcanoes: strs,
  description: z.string().nullish().transform((v) => v ?? ""),
  visibility: z.enum(["members", "platform"]).nullish().transform((v) => v ?? "members"),
  settings: z
    .object({
      automatic: z.array(z.enum(AUTOMATIC_TASKS)).nullish().transform((v) => v ?? []),
      source: externalSourceSchema.nullish().transform((v) => v ?? null),
      match: toleranceSchema.nullish().transform((v) => v ?? null),
    })
    .nullish()
    .transform((v) => v ?? { automatic: [], source: null, match: null }),
  archived_at: z.string().nullish().transform((v) => v ?? null),
  created_at: z.string().nullish().transform((v) => v ?? ""),
  created_by: z.string().nullish().transform((v) => v ?? ""),
  members: z.array(catalogueMemberSchema).nullish().transform((v) => v ?? []),
});
export type Catalogue = z.infer<typeof catalogueSchema>;

export type CatalogueInput = {
  id?: string;
  display_name: string;
  kind: CatalogueKind;
  volcanoes: string[];
  description: string;
  visibility: "members" | "platform";
  settings: CatalogueSettingsInput;
  members?: CatalogueMember[];
  /** On create only: who owns it, when not the creator. */
  owner?: string;
};

export type CatalogueSettingsInput = { automatic: AutomaticTask[]; source?: { agency: string; fdsnws?: string; description?: string }; match?: MatchTolerance };

/** An external catalogue's source as sent: empty optional fields left out. */
export function sourceInput(s: ExternalSource): NonNullable<CatalogueSettingsInput["source"]> {
  const fdsnws = s.fdsnws.trim();
  const description = s.description.trim();
  return { agency: s.agency.trim(), ...(fdsnws ? { fdsnws } : {}), ...(description ? { description } : {}) };
}

export function settingsInput(c: Pick<Catalogue, "kind" | "settings">): CatalogueSettingsInput {
  if (c.kind !== "external") return { automatic: c.settings.automatic };
  return { automatic: [], ...(c.settings.source ? { source: sourceInput(c.settings.source) } : {}), ...(c.settings.match ? { match: c.settings.match } : {}) };
}

export function catalogueInput(c: Catalogue): CatalogueInput {
  return { display_name: c.display_name, kind: c.kind, volcanoes: c.volcanoes, description: c.description, visibility: c.visibility, settings: settingsInput(c) };
}

/** The main catalogue as the console assumes it while the list is unavailable. */
export const MAIN_FALLBACK: Catalogue = {
  id: MAIN, name: "//events.openkaldera.org/catalogues/main", display_name: "main", kind: "official", volcanoes: [], description: "", visibility: "members", settings: { automatic: [...AUTOMATIC_TASKS], source: null, match: null },
  archived_at: null, created_at: "", created_by: "", members: [],
};

const ckeys = {
  all: ["events", "catalogues"] as const,
  list: (archived: boolean) => ["events", "catalogues", "list", archived] as const,
  one: (id: string) => ["events", "catalogues", "one", id] as const,
};

const listBody = z.object({ catalogues: z.array(catalogueSchema).nullish().transform((v) => v ?? []) });

/** The catalogues the caller can read; `archived` includes archived ones. */
export function useCatalogues(archived = false) {
  return useQuery({
    queryKey: ckeys.list(archived),
    queryFn: async () => (await apiFetch(`${BASE}/catalogues${archived ? "?archived=true" : ""}`, listBody)).catalogues,
    staleTime: 60_000,
  });
}

export function useCatalogueDoc(id: string | null) {
  return useQuery({
    queryKey: ckeys.one(id ?? ""),
    queryFn: () => apiFetch(`${BASE}/catalogues/${encodeURIComponent(id!)}`, catalogueSchema),
    enabled: !!id,
  });
}

function useCatalogueMutation<V>(fn: (v: V) => Promise<Catalogue>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (c) => {
      qc.setQueryData(ckeys.one(c.id), c);
      void qc.invalidateQueries({ queryKey: ckeys.all });
    },
  });
}

const send = (path: string, method: string, body?: unknown) =>
  apiFetch(`${BASE}${path}`, catalogueSchema, { method, body: body === undefined ? undefined : JSON.stringify(body) });

export function useCreateCatalogue() {
  return useCatalogueMutation((input: CatalogueInput) => send("/catalogues", "POST", input));
}

export function useUpdateCatalogue(id: string) {
  return useCatalogueMutation((input: CatalogueInput) => send(`/catalogues/${encodeURIComponent(id)}`, "PUT", input));
}

export function useSetCatalogueMembers(id: string) {
  return useCatalogueMutation((members: CatalogueMember[]) =>
    send(`/catalogues/${encodeURIComponent(id)}/members`, "PUT", { members: members.map(({ expires_at, ...m }) => (expires_at ? { ...m, expires_at } : m)) }),
  );
}

export function useArchiveCatalogue(id: string) {
  return useCatalogueMutation((archive: boolean) => send(`/catalogues/${encodeURIComponent(id)}/${archive ? "archive" : "restore"}`, "POST"));
}

export type CopyFilter = { volcano?: string; types?: string[]; statuses?: string[]; start: string; end: string };
export type CopyRequest = { events: string[] } | { from_catalogue: string; filter: CopyFilter };

/** Copies events into a catalogue; returns the new events' ids. */
export function useCopyToCatalogue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ target, request }: { target: string; request: CopyRequest }) =>
      apiFetch(`${BASE}/catalogues/${encodeURIComponent(target)}/copy`, z.object({ created: strs }), { method: "POST", body: JSON.stringify(request) }).then((r) => r.created),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["events"] }),
  });
}

/** Proposes an event to the main catalogue, where it arrives as a preliminary event for the official analysts. */
export function useProposeEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) =>
      apiFetch(`${BASE}/events/${encodeURIComponent(id)}/propose`, eventSchema, { method: "POST", body: JSON.stringify(note ? { note } : {}) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["events"] }),
  });
}

export const comparisonSchema = z.object({
  catalogue: z.string(),
  with: z.string(),
  volcanoes: strs,
  start: z.string(),
  end: z.string(),
  tolerance_s: z.number(),
  counts: z.object({ left: z.number(), right: z.number(), both: z.number(), only_left: z.number(), only_right: z.number() }),
  types: z.object({
    labels: strs,
    matrix: z.array(z.array(z.number())).nullish().transform((v) => v ?? []),
  }),
  /** Per phase: the matched events' pick differences, this catalogue minus the other. */
  picks: z
    .record(z.string(), z.object({ count: z.number(), median_s: z.number(), median_abs_s: z.number(), p90_abs_s: z.number() }))
    .nullish()
    .transform((v) => v ?? {}),
  matches: z
    .array(z.object({ left: z.string(), right: z.string(), dt_s: z.number(), left_type: z.string(), right_type: z.string() }))
    .nullish()
    .transform((v) => v ?? []),
  only_left: strs,
  only_right: strs,
});
export type Comparison = z.infer<typeof comparisonSchema>;

export type CompareQuery = { id: string; with?: string; start: number; end: number; tolerance_s?: number; volcano?: string };

export function useCompare(q: CompareQuery | null) {
  return useQuery({
    queryKey: ["events", "compare", q],
    queryFn: () => {
      const p = new URLSearchParams({ with: q!.with ?? MAIN, start: new Date(q!.start).toISOString(), end: new Date(q!.end).toISOString() });
      if (q!.tolerance_s) p.set("tolerance_s", String(q!.tolerance_s));
      if (q!.volcano) p.set("volcano", q!.volcano);
      return apiFetch(`${BASE}/catalogues/${encodeURIComponent(q!.id)}/compare?${p}`, comparisonSchema);
    },
    enabled: !!q,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

/** Sets `catalogue` on a query string unless it is the default. */
export function withCatalogue(p: URLSearchParams, catalogue: string | undefined): URLSearchParams {
  if (catalogue && catalogue !== MAIN) p.set("catalogue", catalogue);
  return p;
}

export type CatalogueRights = { role: MemberRole | null; read: boolean; pick: boolean; review: boolean; manage: boolean; pending: boolean };

/** The full name of a catalogue, for asking IAM what the caller may do in it. */
export const catalogueResource = (c: string | Pick<Catalogue, "id" | "name">) =>
  typeof c === "string" ? (resourceName("catalogue", c) ?? "") : c.name || (resourceName("catalogue", c.id) ?? "");

/** Outside main a catalogue keeps at least one owner whose role does not end. */
export function keepsOwner(catalogueId: string, members: readonly Pick<CatalogueMember, "role" | "expires_at">[], now = Date.now()): boolean {
  return catalogueId === MAIN || members.some((m) => m.role === "owner" && (!m.expires_at || Date.parse(m.expires_at) > now));
}

/**
 * What IAM is asked about a catalogue: reading it, picking (creating events), reviewing and managing it (its owner).
 */
export const CATALOGUE_PERMISSIONS = ["events.catalogues.get", "events.events.create", "events.catalogues.review", "events.catalogues.update"] as const;

/** A catalogue's rights from IAM's answers; an archived catalogue is read-only whatever the caller holds. */
export function rightsFrom(can: (permission: string) => boolean, archived: boolean, pending = false): CatalogueRights {
  const manage = can("events.catalogues.update");
  const reviewer = can("events.catalogues.review");
  const picker = can("events.events.create");
  const read = can("events.catalogues.get");
  const role: MemberRole | null = manage ? "owner" : reviewer ? "reviewer" : picker ? "analyst" : read ? "viewer" : null;
  return { role, read, pick: !archived && picker, review: !archived && reviewer, manage, pending };
}

/** The caller's rights in each catalogue listed, asked of IAM in one request. */
type RightsOf = Pick<Catalogue, "id" | "archived_at"> & Partial<Pick<Catalogue, "name">>;

export function useCataloguesRights(list: readonly RightsOf[]): (c: RightsOf) => CatalogueRights {
  const name = (c: RightsOf) => catalogueResource({ id: c.id, name: c.name ?? "" });
  const perms = usePermissions(list.map(name), CATALOGUE_PERMISSIONS);
  return (c) => rightsFrom((p) => perms.can(p, name(c)), !!c.archived_at, perms.pending);
}

export function useCatalogueRights(c: RightsOf): CatalogueRights {
  return useCataloguesRights([c])(c);
}

export const eventPointSchema = z.object({
  id: str,
  time: z.string(),
  type: str,
  latitude: num,
  longitude: num,
  depth_km: num,
  magnitude: num,
  magnitude_type: str,
});
export type EventPoint = z.infer<typeof eventPointSchema>;

export const matchPairSchema = z.object({ left: z.string(), right: z.string(), dt_s: z.number(), distance_km: num, dmag: num });
export type MatchPair = z.infer<typeof matchPairSchema>;

export const IMPORT_ACTIONS = ["new", "update", "unchanged", "skip"] as const;
export type ImportAction = (typeof IMPORT_ACTIONS)[number];

export const importPlanSchema = z.object({
  catalogue: z.string(),
  compare_with: z.string(),
  volcano: z.string(),
  type: z.string(),
  uri: str,
  match: toleranceSchema,
  start: z.string().nullish().transform((v) => v ?? null),
  end: z.string().nullish().transform((v) => v ?? null),
  counts: z.object({ incoming: z.number(), new: z.number(), updated: z.number(), unchanged: z.number(), skipped: z.number(), matched: z.number(), local_only: z.number() }),
  events: z
    .array(
      eventPointSchema.extend({
        public_id: str,
        agency: str,
        action: z.enum(IMPORT_ACTIONS),
        reason: str,
        existing: str,
        match: matchPairSchema.nullish().transform((v) => v ?? null),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  local: z.array(eventPointSchema).nullish().transform((v) => v ?? []),
  applied: z.boolean(),
});
export type ImportPlan = z.infer<typeof importPlanSchema>;
export type PlannedEvent = ImportPlan["events"][number];

export type ImportFetch = { start: string; end: string; max_radius_km?: number; min_magnitude?: number };
/** What to import and how, without dry_run. */
export type ImportBody = ({ quakeml: string; file_name: string } | { fetch: ImportFetch }) & {
  volcano: string;
  type: string;
  compare_with?: string;
  match?: MatchTolerance;
};
export type ImportRequest = ImportBody & { dry_run: boolean };

/** Plans an import into an external catalogue (dry_run), or applies it. */
export function useImportEvents(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (request: ImportRequest) =>
      apiFetch(`${BASE}/catalogues/${encodeURIComponent(id)}/import`, importPlanSchema, { method: "POST", body: JSON.stringify(request) }),
    onSuccess: (plan) => {
      if (plan.applied) void qc.invalidateQueries({ queryKey: ["events"] });
    },
  });
}

export const matchingSchema = z.object({
  catalogue: z.string(),
  with: z.string(),
  volcano: str,
  start: z.string(),
  end: z.string(),
  match: toleranceSchema,
  counts: z.object({ left: z.number(), right: z.number(), both: z.number(), only_left: z.number(), only_right: z.number() }),
  left: z.array(eventPointSchema).nullish().transform((v) => v ?? []),
  right: z.array(eventPointSchema).nullish().transform((v) => v ?? []),
  pairs: z.array(matchPairSchema).nullish().transform((v) => v ?? []),
  summary: z.object({ median_dt_s: num, median_distance_km: num, median_dmag: num }),
});
export type Matching = z.infer<typeof matchingSchema>;

export type MatchQuery = { id: string; with: string; volcano: string; start: number; end: number; match?: MatchTolerance };

/** Two catalogues' events matched by origin time, epicentral distance and magnitude. */
export function useMatch(q: MatchQuery | null) {
  return useQuery({
    queryKey: ["events", "match", q],
    queryFn: () => {
      const p = new URLSearchParams({ with: q!.with, volcano: q!.volcano, start: new Date(q!.start).toISOString(), end: new Date(q!.end).toISOString() });
      if (q!.match) for (const [k, v] of Object.entries(q!.match)) p.set(k, String(v));
      return apiFetch(`${BASE}/catalogues/${encodeURIComponent(q!.id)}/match?${p}`, matchingSchema);
    },
    enabled: !!q,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}
