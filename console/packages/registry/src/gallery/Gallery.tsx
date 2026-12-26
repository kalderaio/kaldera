import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { EyeOff, FileText, Film, ImagePlus, Play, Upload } from "lucide-react";
import { formatBytes, formatDateTime, useT } from "@openkaldera/i18n";
import { Button, Container, EmptyState } from "@openkaldera/ui";
import { registryMessages } from "../messages";
import type { NetworkDocument } from "../schema";
import { acceptOf, extensionOf, galleryView, mediaGroup, mediaTime, type GalleryItem, type MediaFilter } from "./media";
import { attachmentSource, type GallerySource } from "./source";
import { useBlobUrl } from "./useBlobUrl";
import { useUploads } from "./useUploads";
import { UploadList } from "./UploadList";
import { Viewer } from "./Viewer";

const FILTERS: { id: MediaFilter; key: "galleryAll" | "galleryPhotos" | "galleryVideos" | "galleryFiles" }[] = [
  { id: "all", key: "galleryAll" },
  { id: "photo", key: "galleryPhotos" },
  { id: "video", key: "galleryVideos" },
  { id: "file", key: "galleryFiles" },
];

export type GalleryTexts = {
  title: string;
  description: string;
  /** Over the panel while files are dragged onto it. */
  drop: string;
  /** What is accepted. */
  accepts: string;
  dragHint: string;
  empty: string;
  emptyBody: string;
  typeError: string;
  deleteBody?: string;
};

/** A registry object's photos, videos and files. */
export function Gallery({ doc, objectType, objectId, name, canUpload }: { doc: NetworkDocument; objectType: string; objectId: string; name: string; canUpload: boolean }) {
  const t = useT(registryMessages);
  const source = useMemo(() => attachmentSource(objectType, objectId), [objectType, objectId]);
  return (
    <FileGallery
      files={doc.attachments.filter((a) => a.object_type === objectType && a.object_id === objectId)}
      source={source}
      canUpload={canUpload}
      texts={{
        title: t("galleryTitle"),
        description: t("galleryDescription", { name }),
        drop: t("galleryDrop", { name }),
        accepts: t("galleryDropHint"),
        dragHint: t("galleryDragHint"),
        empty: t("galleryEmpty"),
        emptyBody: t("galleryEmptyBody", { name }),
        typeError: t("uploadTypeError"),
      }}
    />
  );
}

const typing = (e: Event) => (e.target instanceof Element ? e.target.closest("input, textarea, select, [contenteditable]") : null) !== null;

/**
 * Photos, videos and files: a grid, newest first, filtered by kind; a viewer with previous and next; and, for those
 * allowed to upload, a picker for several files, a drop zone over the panel, and pasting anywhere on the page.
 */
export function FileGallery({ files, source, texts, canUpload }: { files: GalleryItem[]; source: GallerySource; texts: GalleryTexts; canUpload: boolean }) {
  const t = useT(registryMessages);
  const [filter, setFilter] = useState<MediaFilter>("all");
  const [open, setOpen] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0); // dragenter and dragleave fire for every child; count them to know when the drag leaves the panel
  const picker = useRef<HTMLInputElement>(null);
  const up = useUploads(source);
  const { items, counts } = galleryView(files, filter);
  const filters = FILTERS.filter((f) => f.id !== "video" || source.limits.video || counts.video > 0);

  const { add } = up;
  const pasting = canUpload && open === null;
  useEffect(() => {
    if (!pasting) return;
    const onPaste = (e: ClipboardEvent) => {
      if (!e.clipboardData?.files.length || typing(e)) return;
      e.preventDefault();
      add(e.clipboardData.files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [pasting, add]);

  const hasFiles = (e: DragEvent) => canUpload && [...e.dataTransfer.types].includes("Files");
  const drop = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      setDragging(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      up.add(e.dataTransfer.files);
    },
  };

  return (
    <div {...drop} className="relative">
      <Container
        title={texts.title}
        description={texts.description}
        actions={
          canUpload ? (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                accept={acceptOf(source.limits)}
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                onChange={(e) => {
                  if (e.target.files) up.add(e.target.files);
                  e.target.value = "";
                }}
              />
              <Button variant="primary" onClick={() => picker.current?.click()}>
                <Upload aria-hidden className="size-4" />
                {t("galleryUpload")}
              </Button>
            </>
          ) : undefined
        }
        flush
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-2.5">
          <div role="group" aria-label={t("galleryShow")} className="flex flex-wrap gap-1">
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
                className="rounded-md px-2.5 py-1 text-sm text-fg-muted hover:bg-surface-2 hover:text-fg aria-pressed:bg-accent-soft aria-pressed:font-medium aria-pressed:text-fg"
              >
                {t(f.key)} <span className="tabular-nums text-fg-subtle">{counts[f.id]}</span>
              </button>
            ))}
          </div>
          {canUpload && <p className="text-xs text-fg-muted">{texts.dragHint}</p>}
        </div>

        {up.uploads.length > 0 && <UploadList uploads={up.uploads} typeError={texts.typeError} onClear={up.clear} />}

        <div className="p-5">
          {counts.all === 0 ? (
            <EmptyState icon={ImagePlus} title={texts.empty} description={`${texts.emptyBody} ${canUpload ? texts.accepts : ""}`.trim()} />
          ) : items.length === 0 ? (
            <p className="py-8 text-center text-sm text-fg-muted">{t("galleryNoneOfKind")}</p>
          ) : (
            <ul className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {items.map((a, i) => (
                <li key={a.id}>
                  <Tile a={a} fetchUrl={source.fetchUrl} onOpen={() => setOpen(i)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Container>

      {dragging && (
        <div aria-hidden className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-accent bg-accent-soft/80 text-center backdrop-blur-[1px]">
          <Upload className="size-8 text-accent" />
          <p className="text-sm font-medium text-fg">{texts.drop}</p>
          <p className="max-w-md text-xs text-fg-muted">{texts.accepts}</p>
        </div>
      )}

      {open !== null && items[open] && <Viewer items={items} index={open} onIndex={setOpen} onClose={() => setOpen(null)} canDelete={canUpload} source={source} deleteBody={texts.deleteBody} />}
    </div>
  );
}

/** A square thumbnail: the photo itself, a video mark, or the file's extension; name and date under it. */
function Tile({ a, fetchUrl, onOpen }: { a: GalleryItem; fetchUrl: GallerySource["fetchUrl"]; onOpen: () => void }) {
  const t = useT(registryMessages);
  const group = mediaGroup(a);
  const restricted = !a.sha256;
  const { url, failed } = useBlobUrl(a.id, !restricted && group === "photo", fetchUrl);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t("galleryOpen", { name: a.filename })}
      className="group block w-full overflow-hidden rounded-lg border border-line bg-surface text-left hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <div className="relative flex aspect-square items-center justify-center overflow-hidden bg-surface-2 text-fg-muted">
        {restricted ? (
          <span className="flex items-center gap-1.5 text-xs">
            <EyeOff aria-hidden className="size-4" />
            {t("galleryRestricted")}
          </span>
        ) : group === "photo" ? (
          url ? (
            <img src={url} alt="" className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]" />
          ) : (
            <span className="text-xs">{failed ? t("galleryPreviewFailed") : t("galleryLoading")}</span>
          )
        ) : group === "video" ? (
          <>
            <Film aria-hidden className="size-10 opacity-40" />
            <span className="absolute flex size-10 items-center justify-center rounded-full bg-fg/70 text-surface">
              <Play aria-hidden className="ml-0.5 size-5" />
            </span>
          </>
        ) : (
          <span className="flex flex-col items-center gap-1.5">
            <FileText aria-hidden className="size-9" />
            <span className="text-xs font-semibold">{extensionOf(a.filename)}</span>
          </span>
        )}
      </div>
      <div className="px-2.5 py-2">
        <div className="truncate text-sm text-fg" title={a.filename}>
          {a.filename}
        </div>
        <div className="truncate text-xs text-fg-muted">
          {formatDateTime(mediaTime(a), { dateStyle: "medium" })} · {formatBytes(a.size)}
        </div>
      </div>
    </button>
  );
}
