import { CornerDownRight, MapPin } from "lucide-react";
import { formatDateTime, formatRelative, useT } from "@openkaldera/i18n";
import { Badge } from "@openkaldera/ui";
import { registryMessages } from "../messages";
import { FileThumb } from "./FileThumb";
import { KIND_DOT, KIND_ICON, KIND_TONE, kindLabel } from "./kinds";
import { isCurrent, type WorkKind, type WorkRecord } from "./model";

const MAX_THUMBS = 4;

/**
 * One record on the timeline, kept short: summary, what it was on, when and by whom, two lines of detail and the
 * first files. The whole card opens the details panel, where a record is corrected or withdrawn.
 */
export function RecordCard({
  r,
  selected,
  onOpen,
}: {
  r: WorkRecord;
  selected: boolean;
  onOpen: () => void;
}) {
  const t = useT(registryMessages);
  const e = r.entry;
  const kind = e.kind as WorkKind;
  const Icon = KIND_ICON[kind];
  const replaced = !isCurrent(r);
  const more = r.files.length - MAX_THUMBS;

  return (
    <li className={`relative mb-3 ms-7 ${replaced ? "opacity-70" : ""}`}>
      <span aria-hidden className={`absolute -start-[2.65rem] top-2.5 flex size-8 items-center justify-center rounded-full border ${KIND_DOT[kind]}`}>
        <Icon className="size-4" />
      </span>
      <article className={`group relative rounded-lg border bg-surface px-4 py-3 hover:border-accent/60 hover:bg-surface-2/40 ${selected ? "border-accent ring-1 ring-accent" : "border-line"}`}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h4 className="font-semibold text-fg">
              {/* The title's button covers the card, so a click anywhere opens the details; the actions sit above it. */}
              <button type="button" onClick={onOpen} aria-expanded={selected} className={`text-left after:absolute after:inset-0 ${replaced ? "line-through decoration-fg-muted" : ""} after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-accent`}>
                {e.summary}
              </button>
            </h4>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
              <Badge tone={KIND_TONE[kind]}>{kindLabel(r)}</Badge>
              {r.concern && <span className="rounded border border-line bg-surface-2 px-1.5 py-0.5 text-fg">{r.concern.label}</span>}
              {r.place && (
                <span className="inline-flex items-center gap-1 text-fg">
                  <MapPin aria-hidden className="size-3.5 text-fg-muted" />
                  {r.place.id ? r.place.label : t("wlNoPlace")}
                </span>
              )}
              <span className="tabular-nums">{formatDateTime(r.when, { timeStyle: "short" })}</span>
              {e.performed_by && <span>· {t("wlDoneBy", { who: e.performed_by })}</span>}
              {r.withdrawnBy && <Badge tone="warn">{t("wlWithdrawn")}</Badge>}
              {r.correctedBy && <Badge tone="neutral">{t("wlCorrected")}</Badge>}
              {r.corrects && (
                <span className="inline-flex items-center gap-1" title={t("wlCorrects", { when: formatDateTime(r.corrects.at, { dateStyle: "medium", timeStyle: "short" }) })}>
                  <CornerDownRight aria-hidden className="size-3.5" />
                  {t("wlCorrection")}
                </span>
              )}
            </p>
            {e.detail && <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-sm text-fg-muted">{e.detail}</p>}
          </div>

          {r.files.length > 0 && (
            <ul aria-label={t("wlFilesCount", { count: r.files.length })} className="hidden shrink-0 items-center gap-1.5 sm:flex">
              {r.files.slice(0, MAX_THUMBS).map((f) => (
                <li key={f.id}>
                  <FileThumb file={f} size={44} />
                </li>
              ))}
              {more > 0 && <li className="text-xs text-fg-muted">+{more}</li>}
            </ul>
          )}

        </div>
        <p className="mt-1.5 text-xs text-fg-subtle">{t("wlRecordedBy", { who: e.actor, when: formatRelative(e.at) })}</p>
      </article>
    </li>
  );
}
