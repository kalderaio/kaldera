/**
 * What the gallery needs to know about files, without a DOM: which upload kind a file is, whether it
 * fits that kind's limit, and how attachments are filtered and ordered.
 */
import type { NetworkDocument } from "../schema";

export type Attachment = NetworkDocument["attachments"][number];
export type UploadKind = "photo" | "video" | "document";
export type MediaFilter = "all" | "photo" | "video" | "file";

/** What the gallery shows of a file, whichever service keeps it. */
export type GalleryItem = Pick<Attachment, "id" | "kind" | "filename" | "content_type" | "size" | "sha256" | "captured_at" | "uploaded" | "uploader" | "metadata_stripped"> & {
  /** Where the file came from, when not uploaded from a device. */
  origin?: string;
  /** Whether this file may be deleted, where that differs per file. */
  removable?: boolean;
};

/** The largest file per kind; a kind left out is not accepted. */
export type UploadLimits = Partial<Record<UploadKind, number>>;

/** The registry's limits per kind (platform/internal/registry/attach.go). */
// Not 2 << 30 for video: JavaScript shifts are 32-bit, and that is negative.
export const MAX_UPLOAD_BYTES: Record<UploadKind, number> = { photo: 25 << 20, video: 2 * 1024 ** 3, document: 100 << 20 };

const BY_TYPE: Record<string, UploadKind> = {
  "image/jpeg": "photo",
  "image/png": "photo",
  "video/mp4": "video",
  "application/pdf": "document",
  "text/plain": "document",
  "text/csv": "document",
};
const BY_EXTENSION: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", mp4: "video/mp4", pdf: "application/pdf", txt: "text/plain", csv: "text/csv" };

/** The accept attribute for the file picker. */
export function acceptOf(limits: UploadLimits): string {
  const extensions = Object.keys(BY_EXTENSION).filter((e) => limits[BY_TYPE[BY_EXTENSION[e]!]!]);
  const types = Object.keys(BY_TYPE).filter((t) => limits[BY_TYPE[t]!]);
  return [...extensions.map((e) => `.${e}`), ...types].join(",");
}
export const ACCEPT = acceptOf(MAX_UPLOAD_BYTES);

/**
 * The content type to send and the upload kind, from the browser's type or else the extension (browsers leave the
 * type empty for some files, CSV on Windows for one). Null when the registry would not accept the file.
 */
export function classifyFile(f: { name: string; type: string }): { contentType: string; kind: UploadKind } | null {
  const declared = f.type.toLowerCase().split(";")[0]!.trim();
  const ext = f.name.toLowerCase().split(".").pop() ?? "";
  const contentType = BY_TYPE[declared] ? declared : BY_EXTENSION[ext];
  if (!contentType) return null;
  return { contentType, kind: BY_TYPE[contentType]! };
}

export type UploadCheck = { ok: true; contentType: string; kind: UploadKind } | { ok: false; reason: "type" } | { ok: false; reason: "size"; limitMb: number };

export function checkUpload(f: { name: string; type: string; size: number }, limits: UploadLimits = MAX_UPLOAD_BYTES): UploadCheck {
  const c = classifyFile(f);
  const limit = c && limits[c.kind];
  if (!c || !limit) return { ok: false, reason: "type" };
  if (f.size > limit) return { ok: false, reason: "size", limitMb: limit / (1 << 20) };
  return { ok: true, ...c };
}

/** Which filter tab an attachment belongs to: surveys and documents are both "files". */
export function mediaGroup(a: Pick<Attachment, "kind" | "content_type">): Exclude<MediaFilter, "all"> {
  if (a.kind === "photo" || a.content_type.startsWith("image/")) return "photo";
  if (a.kind === "video" || a.content_type.startsWith("video/")) return "video";
  return "file";
}

/** When the attachment was taken, or else uploaded: the time the gallery sorts and shows by. */
export const mediaTime = (a: Pick<Attachment, "captured_at" | "uploaded">) => a.captured_at || a.uploaded;

/** Files newest first, with counts per filter. */
export function galleryView<T extends GalleryItem>(files: T[], filter: MediaFilter) {
  const sorted = [...files].sort((a, b) => Date.parse(mediaTime(b)) - Date.parse(mediaTime(a)) || a.id.localeCompare(b.id));
  const counts: Record<MediaFilter, number> = { all: sorted.length, photo: 0, video: 0, file: 0 };
  for (const a of sorted) counts[mediaGroup(a)]++;
  return { items: filter === "all" ? sorted : sorted.filter((a) => mediaGroup(a) === filter), counts };
}

/** An object's attachments, newest first, with counts per filter. */
export const galleryItems = (all: Attachment[], objectType: string, objectId: string, filter: MediaFilter) =>
  galleryView(all.filter((a) => a.object_type === objectType && a.object_id === objectId), filter);

/** The extension shown on a file tile ("PDF"). */
export const extensionOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toUpperCase().slice(0, 4) : "FILE");
