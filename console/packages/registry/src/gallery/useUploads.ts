import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { uploadAttachment } from "../api";
import { checkUpload, type UploadKind } from "./media";

export type Upload = {
  key: number;
  name: string;
  size: number;
  kind: UploadKind | null;
  state: "waiting" | "uploading" | "done" | "failed";
  /** Why it failed: a local check ("type", "size:<MB>") or the registry's message. */
  error?: string;
};

/**
 * A queue of uploads to one object. Files are checked locally first (type, size), then sent one at a time, so a
 * batch of large photos does not saturate a field link. The network document is refreshed after each upload.
 */
export function useUploads(objectType: string, objectId: string) {
  const qc = useQueryClient();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const queue = useRef<{ key: number; file: File; contentType: string; kind: UploadKind }[]>([]);
  const running = useRef(false);
  const seq = useRef(0);

  const patch = (key: number, p: Partial<Upload>) => setUploads((us) => us.map((u) => (u.key === key ? { ...u, ...p } : u)));

  const drain = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (let job = queue.current.shift(); job; job = queue.current.shift()) {
        patch(job.key, { state: "uploading" });
        try {
          await uploadAttachment({ objectType, objectId, kind: job.kind, file: job.file, contentType: job.contentType });
          patch(job.key, { state: "done" });
          await qc.invalidateQueries({ queryKey: ["network"] });
        } catch (e) {
          patch(job.key, { state: "failed", error: e instanceof Error ? e.message : String(e) });
        }
      }
      await qc.invalidateQueries({ queryKey: ["changes"] });
    } finally {
      running.current = false;
    }
  }, [objectType, objectId, qc]);

  const add = useCallback(
    (files: Iterable<File>) => {
      const added: Upload[] = [];
      for (const file of files) {
        const key = ++seq.current;
        const c = checkUpload(file);
        if (!c.ok) {
          added.push({ key, name: file.name, size: file.size, kind: null, state: "failed", error: c.reason === "type" ? "type" : `size:${c.limitMb}` });
          continue;
        }
        added.push({ key, name: file.name, size: file.size, kind: c.kind, state: "waiting" });
        queue.current.push({ key, file, contentType: c.contentType, kind: c.kind });
      }
      setUploads((us) => [...us, ...added]);
      void drain();
    },
    [drain],
  );

  /** Clears finished and failed rows; waiting and uploading ones stay. */
  const clear = useCallback(() => setUploads((us) => us.filter((u) => u.state === "waiting" || u.state === "uploading")), []);

  return { uploads, add, clear, busy: uploads.some((u) => u.state === "waiting" || u.state === "uploading") };
}
