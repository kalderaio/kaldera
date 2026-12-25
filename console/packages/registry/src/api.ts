import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, getToken } from "@openkaldera/sdk";
import { networkDocSchema } from "./schema";

const REG = "/api/registry";

/** Mutations change the topology, so every cached view of it is refreshed. */
export function useRegistryWrite<TOutput>(fn: () => Promise<TOutput>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => fn(),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["network"] });
      await qc.invalidateQueries({ queryKey: ["changes"] });
    },
  });
}

const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });

/** Creates any kind of place. Stations need network_code and code; rooms need parent_id and plan. */
export type SiteInput = {
  kind: string;
  display_name: string;
  roles?: string[];
  parent_id?: string;
  owner_unit_id?: string;
  monitors?: string[];
  network_code?: string;
  code?: string;
  disciplines?: string[];
  lon?: number;
  lat?: number;
  elevation_m?: number;
  x?: number;
  y?: number;
  plan?: { floor?: string; width_m: number; depth_m: number; use?: string };
  classification: "public" | "internal" | "restricted";
  planned_only?: boolean;
};

export const createSite = (input: SiteInput) => apiFetch(`${REG}/v1/sites`, z.unknown(), json("POST", input));

export const updateSite = (id: string, patch: Record<string, unknown>) =>
  apiFetch(`${REG}/v1/sites/${encodeURIComponent(id)}`, z.unknown(), json("PATCH", patch));

export type AssetInput = { asset_tag?: string; kind: string; model: string; serial?: string; site_id?: string; x?: number; y?: number; store?: string; os?: string };
export const createAsset = (input: AssetInput) => apiFetch(`${REG}/v1/assets`, z.unknown(), json("POST", input));

/** Edits an asset's model, serial or operating system (admin); an empty os clears it. */
export const updateAsset = (id: string, patch: { model?: string; serial?: string; os?: string }) =>
  apiFetch(`${REG}/v1/assets/${encodeURIComponent(id)}`, z.unknown(), json("PATCH", patch));

export type TransitionInput = { to: string; site_id?: string; x?: number; y?: number; store?: string; note?: string };
export const transitionAsset = (id: string, input: TransitionInput) =>
  apiFetch(`${REG}/v1/assets/${encodeURIComponent(id)}/transitions`, z.unknown(), json("POST", input));

export type EventKind = "visit" | "maintenance" | "note";
/** Adds a log entry. With `corrects`, it replaces that earlier entry; kind "withdrawn" marks it a mistake. */
export const addEvent = (type: string, id: string, input: {
  kind: EventKind | "withdrawn";
  summary: string;
  detail?: string;
  attachment_ids?: string[];
  corrects?: string;
  performed_at?: string;
  concerns?: string;
  work_type?: string;
  performed_by?: string;
}) =>
  apiFetch(`${REG}/v1/objects/${type}/${encodeURIComponent(id)}/events`, z.unknown(), json("POST", input));

export const uploadAttachment = async (args: {
  objectType: string;
  objectId: string;
  kind: "photo" | "video" | "survey" | "document";
  file: File;
  capturedAt?: string;
  /** The type to declare, when the browser's is missing or not the registry's name for it. */
  contentType?: string;
}) => {
  const q = new URLSearchParams({ object_type: args.objectType, object_id: args.objectId, kind: args.kind, filename: args.file.name });
  if (args.capturedAt) q.set("captured_at", new Date(args.capturedAt).toISOString());
  return apiFetch(`${REG}/v1/attachments?${q}`, z.object({ id: z.string() }).loose(), {
    method: "POST",
    headers: { "Content-Type": args.contentType || args.file.type || "application/octet-stream" },
    body: args.file,
  });
};

/** Removes a file from its object (admin). The reason goes into the change log; the content is erased. */
export const removeAttachment = (id: string, reason: string) =>
  apiFetch(`${REG}/v1/attachments/${encodeURIComponent(id)}`, z.unknown(), json("DELETE", { reason }));

/** Deletes an asset registered by mistake (admin): in stock, with no history or files. Others are decommissioned. */
export const deleteAsset = (id: string, reason: string) =>
  apiFetch(`${REG}/v1/assets/${encodeURIComponent(id)}`, z.unknown(), json("DELETE", { reason }));

export type DatasetInput = {
  kind: string;
  title: string;
  site_id?: string;
  captured_from: string;
  captured_to: string;
  processing_level: string;
  derived_from?: string[];
  processor?: string;
  attachment_ids?: string[];
  notes?: string;
};
export const createDataset = (input: DatasetInput) => apiFetch(`${REG}/v1/datasets`, z.unknown(), json("POST", input));

export type ManualInput = { site_id: string; observed_from_site_id?: string; parameter: string; value: number; unit: string; method?: string; observer?: string; observed_at: string; notes?: string };
export const createManual = (input: ManualInput) => apiFetch(`${REG}/v1/manual-observations`, z.unknown(), json("POST", input));

const verifySchema = z.object({ intact: z.boolean(), first_broken_index: z.number().optional(), detail: z.string().optional() });
export const verifyChain = () => apiFetch(`${REG}/v1/changes/verify`, verifySchema);

/** Attachments need the bearer token, which an <img> tag cannot send. Fetch the bytes and return an object URL. */
export async function fetchBlobUrl(attachmentId: string): Promise<string> {
  const token = getToken();
  const res = await fetch(`${REG}/v1/attachments/${encodeURIComponent(attachmentId)}/content`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error(`download failed (${res.status})`);
  return URL.createObjectURL(await res.blob());
}

export type ChangesQuery = { limit: number; offset: number; q?: string; since?: string; objectId?: string };
const changesPageSchema = z.object({ events: networkDocSchema.shape.events, total: z.number().nullish().transform((v) => v ?? 0) });

/** One page of the change log, filtered on the server; the previous page stays shown while the next loads. */
export function useChangesPage(cq: ChangesQuery) {
  const q = new URLSearchParams({ limit: String(cq.limit), offset: String(cq.offset) });
  if (cq.q) q.set("q", cq.q);
  if (cq.since) q.set("since", cq.since);
  if (cq.objectId) q.set("object_id", cq.objectId);
  return useQuery({
    queryKey: ["changes", "page", q.toString()],
    queryFn: () => apiFetch(`${REG}/v1/changes?${q}`, changesPageSchema),
    placeholderData: keepPreviousData,
  });
}



/** Retires a place no longer in use: its rooms are retired with it and its links removed. */
export const retireSite = (id: string, reason: string) =>
  apiFetch(`${REG}/v1/sites/${encodeURIComponent(id)}/retire`, z.unknown(), json("POST", { reason }));

/** Puts a retired place back in use. Its links are not restored. */
export const restoreSite = (id: string) => apiFetch(`${REG}/v1/sites/${encodeURIComponent(id)}/restore`, z.unknown(), { method: "POST" });

/** Deletes a place registered by mistake; the registry refuses one with any history. */
export const deleteSite = (id: string, reason: string) =>
  apiFetch(`${REG}/v1/sites/${encodeURIComponent(id)}`, z.unknown(), json("DELETE", { reason }));

export type LinkInput = { kind: string; from_site_id: string; to_site_id: string; probe?: { target: string; snmp?: string } | null };
export const createLink = (input: LinkInput) => apiFetch(`${REG}/v1/links`, z.unknown(), json("POST", input));
/** A null probe removes it; a missing one leaves it. */
export const updateLink = (id: string, patch: Partial<LinkInput>) =>
  apiFetch(`${REG}/v1/links/${encodeURIComponent(id)}`, z.unknown(), json("PATCH", patch));
export const removeLink = (id: string, reason: string) =>
  apiFetch(`${REG}/v1/links/${encodeURIComponent(id)}`, z.unknown(), json("DELETE", { reason }));

export type AcquisitionInput = {
  display_name: string;
  instrument_ids: string[];
  host_asset_id: string;
  method: string;
  station_code?: string;
  protocol: string;
  endpoint?: string;
  link_ids?: string[];
  output: string;
  output_detail?: string;
  software?: string;
  state: string;
  notes?: string;
};
export type GatewayStreamInput = { system_id?: string; stream_id?: string; network?: string; station?: string; location?: string; channel?: string; sid: string };
export type GatewaySourceInput = {
  kind: "scream" | "seedlink";
  streams: GatewayStreamInput[];
  /** Required for SeedLink, refused for Scream!. */
  seedlink?: { stations: string[]; select?: string[]; begin?: string };
};
/** Sets one source of a gateway and its whole stream mapping; the gateway applies it without a restart. */
export const putGatewaySource = (id: string, source: string, body: GatewaySourceInput) =>
  apiFetch(`${REG}/v1/gateways/${encodeURIComponent(id)}/sources/${encodeURIComponent(source)}`, z.unknown(), json("PUT", body));
export const deleteGatewaySource = (id: string, source: string) =>
  apiFetch(`${REG}/v1/gateways/${encodeURIComponent(id)}/sources/${encodeURIComponent(source)}`, z.unknown(), { method: "DELETE" });
/** putGatewaySource as a mutation: the topology and the gateway reports are refreshed after it. */
export function usePutGatewaySource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, source, ...body }: { id: string; source: string } & GatewaySourceInput) => putGatewaySource(id, source, body),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["network"] });
      await qc.invalidateQueries({ queryKey: ["changes"] });
      await qc.invalidateQueries({ queryKey: ["device", "gateways"] });
    },
  });
}
export const createAcquisition = (input: AcquisitionInput) => apiFetch(`${REG}/v1/acquisitions`, z.unknown(), json("POST", input));
/** Only the fields given change; a hidden endpoint is left alone when it is not sent. Retiring needs a reason. */
export const updateAcquisition = (id: string, patch: Partial<AcquisitionInput> & { reason?: string }) =>
  apiFetch(`${REG}/v1/acquisitions/${encodeURIComponent(id)}`, z.unknown(), json("PATCH", patch));
/** Deletes a planned or legacy acquisition recorded by mistake (admin); any other is retired instead. */
export const deleteAcquisition = (id: string, reason: string) =>
  apiFetch(`${REG}/v1/acquisitions/${encodeURIComponent(id)}`, z.unknown(), json("DELETE", { reason }));

const REGISTRY_VIEWS = [["network"], ["changes"], ["registry"], ["fdsnws"], ["device", "gateways"]];
/** Runs several registry writes as one action, then refreshes every view of the registry, also after a failure part-way. */
export function useRegistrySteps<TInput, TOutput>(fn: (input: TInput) => Promise<TOutput>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => Promise.all(REGISTRY_VIEWS.map((queryKey) => qc.invalidateQueries({ queryKey }))) });
}

export type VolcanoInput = { id?: string; display_name: string; lon: number; lat: number; elevation_m: number; gvp_number?: string; country?: string; type?: string };
export const createVolcano = (input: VolcanoInput) => apiFetch(`${REG}/v1/volcanoes`, z.object({ id: z.string() }), json("POST", input));
export const updateVolcano = (id: string, patch: Partial<Omit<VolcanoInput, "id">>) => apiFetch(`${REG}/v1/volcanoes/${encodeURIComponent(id)}`, z.unknown(), json("PATCH", patch));

export const createNetwork = (input: { code: string; display_name: string; volcano_ids: string[] }) => apiFetch(`${REG}/v1/networks`, z.unknown(), json("POST", input));
export const updateNetwork = (id: string, patch: { display_name?: string; volcano_ids?: string[] }) => apiFetch(`${REG}/v1/networks/${encodeURIComponent(id)}`, z.unknown(), json("PATCH", patch));

export const createGateway = (input: { id: string; display_name: string }) => apiFetch(`${REG}/v1/gateways`, z.unknown(), json("POST", { ...input, sources: [] }));

export type InventoryStream = {
  sid: string;
  kind: "waveform" | "scalar";
  location: string;
  channel: string;
  sample_rate: number;
  azimuth_deg: number;
  dip_deg: number;
  depth_m: number;
  gain?: number;
  gain_frequency?: number;
  gain_unit?: string;
  sensor?: string;
  start?: string;
};
export type InventoryStation = { code: string; name: string; latitude: number; longitude: number; elevation_m: number; start?: string; restricted: boolean; streams: InventoryStream[] };

// Loose: what this page does not know about a network must survive the write.
const rawInventory = z.object({
  networks: z.array(z.object({ code: z.string(), stations: z.array(z.object({ code: z.string(), home_region: z.string().optional() }).loose()).nullish() }).loose()).nullish(),
  versions: z.array(z.object({ code: z.string(), version: z.number() })).nullish(),
});

/** Adds a station to its network's stream inventory, making the network's document when there is none. */
export async function addInventoryStation(network: string, station: InventoryStation, note: string): Promise<void> {
  const inv = await apiFetch(`${REG}/v1/inventory`, rawInventory);
  const net = inv.networks?.find((n) => n.code === network);
  const own = (net?.stations ?? []).filter((s) => !s.home_region);
  if (own.some((s) => s.code === station.code)) return;
  const version = inv.versions?.find((v) => v.code === network)?.version ?? 0;
  await apiFetch(`${REG}/v1/inventory/networks/${encodeURIComponent(network)}`, z.unknown(), json("PUT", { version, doc: { ...net, code: network, stations: [...own, station] }, note }));
}
