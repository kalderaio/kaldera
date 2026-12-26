/** The photos and documents people add to an event. */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiFetch, getToken } from "@openkaldera/sdk";
import { BASE } from "./base";

const eventFileSchema = z.object({
  id: z.string(),
  kind: z.string(),
  filename: z.string(),
  content_type: z.string(),
  size: z.number(),
  sha256: z.string(),
  captured_at: z.string().nullish().transform((v) => v ?? ""),
  camera: z.string().nullish().transform((v) => v ?? ""),
  metadata_stripped: z.boolean(),
  uploaded: z.string(),
  uploader: z.string(),
  removable: z.boolean(),
});
export type EventFile = z.infer<typeof eventFileSchema>;
const filesSchema = z.object({ files: z.array(eventFileSchema).nullish().transform((v) => v ?? []), can_add: z.boolean() });

export const MAX_EVENT_FILE_BYTES = 25 << 20;

const filesPath = (event: string) => `${BASE}/events/${encodeURIComponent(event)}/files`;
export const eventFilesKey = (event: string) => ["events", "files", event] as const;

export const useEventFiles = (event: string) => useQuery({ queryKey: eventFilesKey(event), queryFn: () => apiFetch(filesPath(event), filesSchema) });

export type NewEventFile = { body: Blob; filename: string; contentType: string; capturedAt?: string; camera?: string };

export function addEventFile(event: string, f: NewEventFile): Promise<EventFile> {
  const q = new URLSearchParams({ filename: f.filename });
  if (f.capturedAt) q.set("captured_at", f.capturedAt);
  if (f.camera) q.set("camera", f.camera);
  return apiFetch(`${filesPath(event)}?${q}`, eventFileSchema, { method: "POST", headers: { "Content-Type": f.contentType }, body: f.body });
}

export const removeEventFile = (event: string, id: string, reason: string) =>
  apiFetch(`${filesPath(event)}/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE", body: JSON.stringify({ reason }) });

/** Bytes behind the session token, which an <img> cannot send. */
export async function fetchBlob(url: string): Promise<Blob> {
  const token = getToken();
  const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return res.blob();
}

export const eventFileUrl = async (event: string, id: string) => URL.createObjectURL(await fetchBlob(`${filesPath(event)}/${encodeURIComponent(id)}/content`));
