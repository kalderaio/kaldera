import { FileText, Film } from "lucide-react";
import { extensionOf, mediaGroup, type Attachment } from "../gallery/media";
import { useBlobUrl } from "../gallery/useBlobUrl";

/** A file on a record: the photo itself, else its kind and extension. `size` in px. */
export function FileThumb({ file, size = 64 }: { file: Attachment; size?: number }) {
  const group = mediaGroup(file);
  const photo = group === "photo" && Boolean(file.sha256);
  const { url } = useBlobUrl(file.id, photo);
  return (
    <span style={{ width: size, height: size }} className="flex items-center justify-center overflow-hidden rounded-md border border-line bg-surface-2 text-fg-muted">
      {photo && url ? (
        <img src={url} alt="" className="size-full object-cover" />
      ) : group === "video" ? (
        <Film aria-hidden className="size-5" />
      ) : (
        <span className="flex flex-col items-center gap-0.5">
          <FileText aria-hidden className="size-4" />
          {size >= 56 && <span className="text-xs font-semibold">{extensionOf(file.filename)}</span>}
        </span>
      )}
    </span>
  );
}
