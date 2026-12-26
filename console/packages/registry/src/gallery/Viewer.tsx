import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, EyeOff, FileText, ShieldCheck, Trash2 } from "lucide-react";
import { formatBytes, formatDateTime, useT } from "@openkaldera/i18n";
import { Button, Dialog } from "@openkaldera/ui";
import { DeleteDialog } from "../forms";
import { registryMessages } from "../messages";
import { extensionOf, mediaGroup, type GalleryItem } from "./media";
import { attachmentSource, type GallerySource } from "./source";
import { downloadAttachment, useBlobUrl } from "./useBlobUrl";

const KIND_KEY = { photo: "galleryKindPhoto", video: "galleryKindVideo", document: "galleryKindDocument", survey: "galleryKindSurvey" } as const;

const REGISTRY = attachmentSource("", "");

/** One file at full size, with previous and next (also the arrow keys), download, and its record. */
export function Viewer({
  items,
  index,
  onIndex,
  onClose,
  canDelete,
  source = REGISTRY,
  deleteBody,
}: {
  items: GalleryItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  canDelete: boolean;
  source?: Pick<GallerySource, "fetchUrl" | "remove">;
  deleteBody?: string;
}) {
  const t = useT(registryMessages);
  const a = items[index];
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (deleting || (e.target as HTMLElement | null)?.closest("video, textarea, input")) return; // arrows seek a video, move a caret
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < items.length - 1) onIndex(index + 1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [index, items.length, onIndex, deleting]);

  if (!a) return null;
  const restricted = !a.sha256;
  const kindLabel = t(KIND_KEY[a.kind as keyof typeof KIND_KEY] ?? "galleryKindDocument");
  const save = async () => {
    setSaving(true);
    try {
      await downloadAttachment(a.id, a.filename, source.fetchUrl);
    } finally {
      setSaving(false);
    }
  };

  if (deleting)
    return (
      <DeleteDialog
        open
        title={t("galleryDeleteTitle", { name: a.filename })}
        body={deleteBody ?? t("galleryDeleteBody")}
        onClose={() => setDeleting(false)}
        run={(reason) => source.remove(a.id, reason)}
        // The list shrinks by one: stay at the same place (the next file), or close when it was the last.
        onDeleted={() => (items.length <= 1 ? onClose() : onIndex(Math.min(index, items.length - 2)))}
      />
    );

  return (
    <Dialog
      open
      size="xl"
      title={a.filename}
      description={t("galleryPosition", { n: index + 1, total: items.length })}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={() => onIndex(index - 1)} disabled={index === 0}>
            <ChevronLeft aria-hidden className="size-4" />
            {t("galleryPrevious")}
          </Button>
          <Button variant="ghost" onClick={() => onIndex(index + 1)} disabled={index === items.length - 1}>
            {t("galleryNext")}
            <ChevronRight aria-hidden className="size-4" />
          </Button>
          <span className="flex-1" />
          {(a.removable ?? canDelete) && (
            <Button variant="danger" onClick={() => setDeleting(true)}>
              <Trash2 aria-hidden className="size-4" />
              {t("galleryDelete")}
            </Button>
          )}
          {!restricted && (
            <Button variant="primary" onClick={save} loading={saving}>
              <Download aria-hidden className="size-4" />
              {t("galleryDownload")}
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[1fr_15rem]">
        <Stage key={a.id} a={a} fetchUrl={source.fetchUrl} />
        <dl className="grid grid-cols-[6.5rem_1fr] content-start gap-x-3 gap-y-2 text-sm">
          <dt className="text-fg-muted">{t("galleryKind")}</dt>
          <dd className="text-fg">{kindLabel}</dd>
          {a.origin && (
            <>
              <dt className="text-fg-muted">{t("galleryOrigin")}</dt>
              <dd className="text-fg [overflow-wrap:anywhere]">{a.origin}</dd>
            </>
          )}
          <dt className="text-fg-muted">{t("gallerySize")}</dt>
          <dd className="text-fg tabular-nums">{formatBytes(a.size)}</dd>
          {a.captured_at && (
            <>
              <dt className="text-fg-muted">{t("galleryTaken")}</dt>
              <dd className="text-fg">{formatDateTime(a.captured_at)}</dd>
            </>
          )}
          <dt className="text-fg-muted">{t("galleryUploaded")}</dt>
          <dd className="text-fg">{formatDateTime(a.uploaded)}</dd>
          <dt className="text-fg-muted">{t("galleryUploader")}</dt>
          <dd className="text-fg [overflow-wrap:anywhere]">{a.uploader}</dd>
          {a.metadata_stripped && (
            <dd className="col-span-2 mt-1 flex items-center gap-1.5 text-xs text-ok">
              <ShieldCheck aria-hidden className="size-3.5 shrink-0" />
              {t("galleryStripped")}
            </dd>
          )}
        </dl>
      </div>
    </Dialog>
  );
}

/** The large view: the photo, the playable video, or a file card. */
function Stage({ a, fetchUrl }: { a: GalleryItem; fetchUrl: GallerySource["fetchUrl"] }) {
  const t = useT(registryMessages);
  const group = mediaGroup(a);
  const restricted = !a.sha256;
  const { url, failed } = useBlobUrl(a.id, !restricted && group !== "file", fetchUrl);
  const box = "flex min-h-72 items-center justify-center overflow-hidden rounded-md bg-surface-2 text-fg-muted";
  if (restricted)
    return (
      <div className={box}>
        <p className="flex items-center gap-2 text-sm">
          <EyeOff aria-hidden className="size-4" />
          {t("galleryRestrictedBody")}
        </p>
      </div>
    );
  if (group === "file")
    return (
      <div className={`${box} flex-col gap-3`}>
        <FileText aria-hidden className="size-12" />
        <span className="text-xs font-semibold">{extensionOf(a.filename)}</span>
        <p className="max-w-xs text-center text-sm">{t("galleryNoPreview")}</p>
      </div>
    );
  if (!url) return <div className={box}>{failed ? t("galleryPreviewFailed") : t("galleryLoading")}</div>;
  return (
    <div className="flex items-center justify-center overflow-hidden rounded-md bg-black">
      {group === "photo" ? <img src={url} alt={a.filename} className="max-h-[65vh] w-auto max-w-full object-contain" /> : <video src={url} controls className="max-h-[65vh] w-full" />}
    </div>
  );
}
