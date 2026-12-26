import { useMemo } from "react";
import { useT } from "@openkaldera/app-sdk";
import { useMediaStreams } from "@openkaldera/sdk";
import { FileGallery, type GallerySource } from "@openkaldera/registry";
import { useQueryClient } from "@tanstack/react-query";
import { addEventFile, eventFilesKey, eventFileUrl, MAX_EVENT_FILE_BYTES, removeEventFile, useEventFiles, type CatalogEvent } from "../api";
import { pickerMessages } from "../messages";
import { stillName } from "../picker/dock/cameras";

/** The event's photos and documents; nothing is shown when there are none and the reader may not add any. */
export function EventFiles({ event }: { event: CatalogEvent }) {
  const t = useT(pickerMessages);
  const qc = useQueryClient();
  const files = useEventFiles(event.id);
  const streams = useMediaStreams();
  const source = useMemo<GallerySource>(
    () => ({
      limits: { photo: MAX_EVENT_FILE_BYTES, document: MAX_EVENT_FILE_BYTES },
      upload: (job) => addEventFile(event.id, { body: job.file, filename: job.file.name, contentType: job.contentType }),
      fetchUrl: (id) => eventFileUrl(event.id, id),
      remove: async (id, reason) => {
        await removeEventFile(event.id, id, reason);
        await qc.invalidateQueries({ queryKey: eventFilesKey(event.id) });
      },
      refresh: [eventFilesKey(event.id)],
    }),
    [event.id, qc],
  );
  const canAdd = files.data?.can_add ?? false;
  if (!files.data || (files.data.files.length === 0 && !canAdd)) return null;
  const cameraName = (sid: string) => {
    const s = streams.data?.find((x) => x.sid === sid);
    return s ? `${s.station} · ${stillName(s)}` : sid.replace(/^FDSN:/, "");
  };
  return (
    <div className="mb-4">
      <FileGallery
        files={files.data.files.map((f) => ({ ...f, origin: f.camera ? cameraName(f.camera) : undefined }))}
        source={source}
        canUpload={canAdd}
        texts={{
          title: t("evfTitle"),
          description: t("evfBody"),
          drop: t("evfDrop"),
          accepts: t("evfAccepts"),
          dragHint: t("evfDragHint"),
          empty: t("evfEmpty"),
          emptyBody: t("evfEmptyBody"),
          typeError: t("evfTypeError"),
          deleteBody: t("evfDeleteBody"),
        }}
      />
    </div>
  );
}
