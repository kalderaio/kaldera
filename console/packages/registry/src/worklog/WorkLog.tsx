import { useState } from "react";
import { Plus, Wrench } from "lucide-react";
import { format, formatDateTime, formatRelative, useT } from "@openkaldera/i18n";
import { Button, Container, EmptyState, Select } from "@openkaldera/ui";
import { addEvent } from "../api";
import { DeleteDialog } from "../forms";
import { registryMessages } from "../messages";
import type { NetworkDocument } from "../schema";
import { assetMilestones, concernOptions, filterRecords, isCurrent, timeline, workRecords, WORK_KINDS, type Entry, type WorkFilter, type WorkKind, type WorkRecord } from "./model";
import { MilestoneItem } from "./MilestoneItem";
import { RecordCard } from "./RecordCard";
import { RecordDetail } from "./RecordDetail";
import { WorkRecordDialog } from "./WorkRecordDialog";

/**
 * The work log timeline, grouped by day. Records are never edited; corrected and withdrawn originals
 * stay, marked, behind "Show corrected and withdrawn".
 */
export function WorkLog({ doc, objectType, objectId, canWrite, description }: { doc: NetworkDocument; objectType: string; objectId: string; canWrite: boolean; description?: string }) {
  const t = useT(registryMessages);
  const [filter, setFilter] = useState<WorkFilter>({ kind: "", concern: "", showReplaced: false });
  const [dialog, setDialog] = useState<{ correcting?: Entry } | null>(null);
  const [withdrawing, setWithdrawing] = useState<Entry | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const all = workRecords(doc, objectType, objectId);
  // An asset's state changes sit between its work records; they are not filtered by kind or subject.
  const milestones = objectType === "asset" && !filter.kind ? assetMilestones(doc, objectId) : [];
  const current = all.filter(isCurrent);
  const shown = filterRecords(all, filter);
  const replaced = all.length - current.length;
  const options = concernOptions(doc, objectId);
  const last = (k: WorkKind) => current.find((r) => r.entry.kind === k);

  return (
    <>
      <div className={`mb-6 grid gap-4 ${objectType === "site" ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        <LastTile label={t("wlLastMaintenance")} record={last("maintenance")} />
        {objectType === "site" && <LastTile label={t("wlLastVisit")} record={last("visit")} />}
        <div className="rounded-xl border border-line bg-surface p-4">
          <div className="type-eyebrow">{t("wlThisYear")}</div>
          <div className="type-figure mt-1 text-2xl text-fg">{current.filter((r) => r.when.slice(0, 4) === new Date().toISOString().slice(0, 4)).length}</div>
          <div className="text-xs text-fg-muted">{t("wlThisYearHint")}</div>
        </div>
      </div>

      <Container
        title={objectType === "asset" ? t("wlTitleAsset") : t("wlTitle")}
        description={description ?? t("wlDescription")}
        actions={
          canWrite ? (
            <Button variant="primary" onClick={() => setDialog({})}>
              <Plus aria-hidden className="size-4" />
              {t("wlAdd")}
            </Button>
          ) : undefined
        }
        flush
      >
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-5 py-2.5">
          <div role="group" aria-label={t("type")} className="flex flex-wrap gap-1">
            {(["", ...WORK_KINDS] as const).map((k) => (
              <button
                key={k || "all"}
                type="button"
                aria-pressed={filter.kind === k}
                onClick={() => setFilter({ ...filter, kind: k })}
                className="rounded-md px-2.5 py-1 text-sm text-fg-muted hover:bg-surface-2 hover:text-fg aria-pressed:bg-accent-soft aria-pressed:font-medium aria-pressed:text-fg"
              >
                {k ? t(`wlKinds_${k}`) : t("wlAll")} <span className="tabular-nums text-fg-subtle">{k ? current.filter((r) => r.entry.kind === k).length : current.length}</span>
              </button>
            ))}
          </div>
          {options.length > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <span className="text-fg-muted">{t("wlConcerns")}</span>
              <Select
                width="auto"
                value={filter.concern}
                onChange={(e) => setFilter({ ...filter, concern: e.target.value })}
                options={[{ value: "", label: t("wlAnything") }, { value: "place", label: t("wlWholePlace") }, ...options.map((o) => ({ value: o.id, label: o.label }))]}
                className="max-w-[16rem]"
              />
            </label>
          )}
          {replaced > 0 && (
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              <input type="checkbox" className="size-4 accent-accent" checked={filter.showReplaced} onChange={(e) => setFilter({ ...filter, showReplaced: e.target.checked })} />
              {t("wlShowReplaced", { count: replaced })}
            </label>
          )}
        </div>

        {shown.length === 0 && milestones.length === 0 ? (
          <EmptyState
            icon={Wrench}
            title={all.length === 0 ? t("noEntries") : t("wlNoneMatch")}
            description={all.length === 0 ? (objectType === "asset" ? t("wlEmptyBodyAsset") : t("wlEmptyBody")) : t("wlNoneMatchBody")}
          />
        ) : (
          <div className="px-5 py-4">
            {timeline(shown, milestones).map((g) => (
              <section key={g.day} aria-label={dayLabel(g.day)} className="mb-2">
                <h3 className="sticky top-0 z-[1] -mx-5 bg-surface/95 px-5 py-2 text-xs font-semibold uppercase tracking-wide text-fg-muted backdrop-blur">{dayLabel(g.day)}</h3>
                <ol className="relative ms-4 border-s border-line">
                  {g.items.map((i) =>
                    i.type === "record" ? (
                      <RecordCard key={i.r.entry.id} r={i.r} selected={open === i.r.entry.id} onOpen={() => setOpen(i.r.entry.id)} />
                    ) : (
                      <MilestoneItem key={i.m.id} m={i.m} />
                    ),
                  )}
                </ol>
              </section>
            ))}
          </div>
        )}
      </Container>

      {open && all.some((r) => r.entry.id === open) && (
        <RecordDetail
          records={all}
          id={open}
          canWrite={canWrite}
          onSelect={setOpen}
          onClose={() => setOpen(null)}
          onCorrect={(e) => setDialog({ correcting: e })}
          onWithdraw={(e) => setWithdrawing(e)}
        />
      )}
      {/* A correction is written where the record is: on the place or on the asset, whichever page shows it. */}
      {dialog && (
        <WorkRecordDialog
          key={dialog.correcting?.id ?? "new"}
          open
          onClose={() => setDialog(null)}
          doc={doc}
          objectType={dialog.correcting?.object_type ?? objectType}
          objectId={dialog.correcting?.object_id ?? objectId}
          correcting={dialog.correcting}
        />
      )}
      <DeleteDialog
        open={withdrawing !== null}
        title={t("wlWithdrawTitle")}
        body={withdrawing ? t("wlWithdrawBody", { summary: withdrawing.summary }) : ""}
        confirmLabel={t("wlWithdraw")}
        onClose={() => setWithdrawing(null)}
        run={(reason) => addEvent(withdrawing!.object_type, withdrawing!.object_id, { kind: "withdrawn", summary: reason, corrects: withdrawing!.id })}
      />
    </>
  );
}

function dayLabel(day: string): string {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  if (day === today) return format(registryMessages, "wlToday");
  if (day === yesterday) return format(registryMessages, "wlYesterday");
  return formatDateTime(`${day}T00:00:00Z`, { dateStyle: "full", timeZone: "UTC" });
}

function LastTile({ label, record }: { label: string; record: WorkRecord | undefined }) {
  const t = useT(registryMessages);
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="type-eyebrow">{label}</div>
      {record ? (
        <>
          <div className="type-figure mt-1 text-2xl text-fg">{formatRelative(record.when)}</div>
          <div className="truncate text-xs text-fg-muted" title={record.entry.summary}>
            {record.entry.summary}
          </div>
        </>
      ) : (
        <>
          <div className="type-figure mt-1 text-2xl text-fg-subtle">—</div>
          <div className="text-xs text-fg-muted">{t("wlNoneYet")}</div>
        </>
      )}
    </div>
  );
}
