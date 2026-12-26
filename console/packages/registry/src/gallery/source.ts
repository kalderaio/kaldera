import { fetchBlobUrl, removeAttachment, uploadAttachment } from "../api";
import { MAX_UPLOAD_BYTES, type UploadKind, type UploadLimits } from "./media";

export type UploadJob = { file: File; contentType: string; kind: UploadKind };

/** Where a gallery's files are kept. Keep one object per gallery: a new one starts its previews again. */
export type GallerySource = {
  limits: UploadLimits;
  upload: (job: UploadJob) => Promise<unknown>;
  /** An object URL of a file's bytes. */
  fetchUrl: (id: string) => Promise<string>;
  remove: (id: string, reason: string) => Promise<unknown>;
  /** Query keys to read again after an upload. */
  refresh: readonly (readonly unknown[])[];
};

export const attachmentSource = (objectType: string, objectId: string): GallerySource => ({
  limits: MAX_UPLOAD_BYTES,
  upload: (job) => uploadAttachment({ objectType, objectId, ...job }),
  fetchUrl: fetchBlobUrl,
  remove: removeAttachment,
  refresh: [["network"], ["changes"]],
});
