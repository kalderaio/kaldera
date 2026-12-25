import { useState, type ReactNode } from "react";
import { Pencil, Undo2 } from "lucide-react";
import { formatDateTime, formatRelative, useT } from "@openkaldera/i18n";
import { Badge, Button, Drawer } from "@openkaldera/ui";
import { Viewer } from "../gallery/Viewer";
import { registryMessages } from "../messages";
import { FileThumb } from "./FileThumb";
import { KIND_DOT, KIND_ICON, KIND_TONE, kindLabel } from "./kinds";
import { isCurrent, versionsOf, type Entry, type WorkKind, type WorkRecord } from "./model";

/**
 * Everything about one record, beside the timeline: what, on what, when and by whom; the full detail; its files;
 * every version when it was corrected; its withdrawal; and its place in the hash chain.
 */
export function RecordDetail({
  records,
  id,
  canWrite,
  onSelect,
  onClose,
  onCorrect,
  onWithdraw,
}: {
  records: WorkRecord[];
  id: string;
  canWrite: boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
  onCorrect: (e: Entry) => void;
  onWithdraw: (e: Entry) => void;
}) {
  const t = useT(registryMessages);
  const [viewing, setViewing] = useState<number | null>(null);
  const r = records.find((x) => x.entry.id === id)!;
  const e = r.entry;
  const kind = e.kind as WorkKind;
  const Icon = KIND_ICON[kind];
  const versions = versionsOf(records, id);
  const full = (iso: string) => formatDateTime(iso, { dateStyle: "full", timeStyle: "short" });

  return (
    <Drawer open title={t("wlDetailTitle")} onClose={onClose} width="32rem">
      <div className="flex flex-col gap-5 p-5">
        <header className="flex items-start gap-3">
          <span aria-hidden className={`flex size-9 shrink-0 items-center justify-center rounded-full border ${KIND_DOT[kind]}`}>
            <Icon className="size-4" />
          </span>
          <div className="min-w-0">
            <Badge tone={KIND_TONE[kind]}>{kindLabel(r)}</Badge>
            <h3 className={`type-heading mt-1 text-fg ${isCurrent(r) ? "" : "line-through decoration-fg-muted"}`}>{e.summary}</h3>
          </div>
        </header>

        {r.withdrawnBy && (
          <p className="rounded-md bg-warn-soft px-3 py-2 text-sm text-fg">
            {t("wlWithdrawnBy", { who: r.withdrawnBy.actor, when: formatDateTime(r.withdrawnBy.at, { dateStyle: "medium", timeStyle: "short" }), reason: r.withdrawnBy.summary })}
          </p>
        )}
        {r.correctedBy && (
          <p className="rounded-md bg-surface-2 px-3 py-2 text-sm text-fg">
            {t("wlCorrectedBy", { who: r.correctedBy.actor, when: formatDateTime(r.correctedBy.at, { dateStyle: "medium", timeStyle: "short" }) })}{" "}
            <button type="button" className="text-link hover:underline" onClick={() => onSelect(r.correctedBy!.id)}>
              {t("wlOpenNewer")}
            </button>
          </p>
        )}

        {canWrite && isCurrent(r) && (
          <div className="flex gap-2">
            <Button size="sm" onClick={() => onCorrect(e)}>
              <Pencil aria-hidden className="size-4" />
              {t("wlCorrect")}
            </Button>
            <Button size="sm" onClick={() => onWithdraw(e)}>
              <Undo2 aria-hidden className="size-4" />
              {t("wlWithdraw")}
            </Button>
          </div>
        )}

        <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-2.5 text-sm">
          {r.entry.object_type === "site" && !r.place && <Row label={t("wlConcerns")}>{r.concern ? r.concern.label : t("wlWholePlace")}</Row>}
          {r.concern && r.entry.object_type === "asset" && <Row label={t("wlConcerns")}>{r.concern.label}</Row>}
          {r.place !== null && <Row label={t("wlAt")}>{r.place.id ? r.place.label : t("wlNoPlace")}</Row>}
          <Row label={t("wlWhen")}>
            {full(r.when)}
            <span className="block text-xs text-fg-muted">{formatRelative(r.when)}</span>
          </Row>
          <Row label={t("wlBy")}>{e.performed_by || e.actor}</Row>
          <Row label={t("wlRecorded")}>
            {t("wlRecordedFull", { who: e.actor, when: full(e.at) })}
          </Row>
        </dl>

        {e.detail && (
          <section>
            <h4 className="mb-1 text-xs font-semibold text-fg-muted">{t("detail")}</h4>
            <p className="whitespace-pre-wrap text-sm text-fg">{e.detail}</p>
          </section>
        )}

        {r.files.length > 0 && (
          <section>
            <h4 className="mb-2 text-xs font-semibold text-fg-muted">{t("wlFilesCount", { count: r.files.length })}</h4>
            <ul className="grid grid-cols-4 gap-2">
              {r.files.map((f, i) => (
                <li key={f.id}>
                  <button type="button" onClick={() => setViewing(i)} title={f.filename} aria-label={t("galleryOpen", { name: f.filename })} className="block rounded-md hover:ring-2 hover:ring-accent focus-visible:outline-2 focus-visible:outline-accent">
                    <FileThumb file={f} size={96} />
                  </button>
                  <span className="mt-1 block truncate text-xs text-fg-muted">{f.filename}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {versions.length > 1 && (
          <section>
            <h4 className="mb-2 text-xs font-semibold text-fg-muted">{t("wlVersions", { count: versions.length })}</h4>
            <ol className="flex flex-col gap-1.5">
              {versions.map((v, i) => (
                <li key={v.entry.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(v.entry.id)}
                    aria-current={v.entry.id === id}
                    className="w-full rounded-md border border-line px-3 py-2 text-left text-sm hover:bg-surface-2 aria-[current=true]:border-accent aria-[current=true]:bg-accent-soft"
                  >
                    <span className="flex items-center justify-between gap-2 text-xs text-fg-muted">
                      <span>{t("wlVersion", { n: i + 1 })}</span>
                      <span>{t("wlRecordedFull", { who: v.entry.actor, when: formatDateTime(v.entry.at, { dateStyle: "medium", timeStyle: "short" }) })}</span>
                    </span>
                    <span className={`block text-fg ${isCurrent(v) ? "" : "line-through decoration-fg-muted"}`}>{v.entry.summary}</span>
                  </button>
                </li>
              ))}
            </ol>
          </section>
        )}

        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer">{t("wlIntegrity")}</summary>
          <p className="mt-2">{t("wlIntegrityBody")}</p>
          <dl className="mt-2 grid grid-cols-[5rem_1fr] gap-1 font-mono">
            <dt>{t("wlHash")}</dt>
            <dd className="break-all">{e.hash}</dd>
            <dt>{t("wlPrevHash")}</dt>
            <dd className="break-all">{e.prev_hash || "—"}</dd>
          </dl>
        </details>
      </div>
      {viewing !== null && <Viewer items={r.files} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} canDelete={false} />}
    </Drawer>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-fg">{children}</dd>
    </>
  );
}
