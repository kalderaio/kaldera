import { useEffect, useId, useState } from "react";
import { Pencil, Play, Trash2 } from "lucide-react";
import { formatNumber, useNotify } from "@openkaldera/app-sdk";
import { Button, Card, CardHeader, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, IconButton, Input, Loading, Table, Td, Textarea, Th, When } from "@openkaldera/ui";
import { useCreateRun, useDeleteRun, usePatchRun, useRuns, type ForwardRun, type SourceInput, type SourceOut } from "./api";
import { useTT } from "../shared/condition";

/** Save the current source as a run, or with a run rename it (its inputs stay as they were). */
export function RunDialog({ open, volcano, source, run, onClose }: { open: boolean; volcano: string; source: SourceInput | null; run?: ForwardRun | null; onClose: () => void }) {
  const t = useTT();
  const notify = useNotify();
  const create = useCreateRun(volcano);
  const patch = usePatchRun(volcano);
  const formId = useId();
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  useEffect(() => {
    if (!open) return;
    setTitle(run?.title ?? "");
    setNotes(run?.notes ?? "");
    create.reset();
    patch.reset();
  }, [open, run?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null;
  const empty = !title.trim();
  const save = () => {
    if (empty) return;
    const done = (r: ForwardRun) => {
      notify({ type: "success", header: run ? t("fRunRenamed") : t("fRunSaved"), content: r.title });
      onClose();
    };
    if (run) patch.mutate({ run: run.id, title: title.trim(), notes: notes.trim() }, { onSuccess: done });
    else if (source) create.mutate({ title: title.trim(), notes: notes.trim(), source }, { onSuccess: done });
  };
  return (
    <Dialog
      open
      title={run ? t("fRunEditTitle") : t("fRunSaveTitle")}
      description={run ? t("fRunEditDescription") : t("fRunSaveDescription")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" type="submit" form={formId} loading={create.isPending || patch.isPending} disabled={empty} disabledReason={empty ? t("fRunTitleRequired") : undefined}>{t("save")}</Button>
        </>
      }
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label={t("fRunTitle")}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
        </Field>
        <Field label={t("fRunNotes")}>
          <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        </Field>
        {(create.error ?? patch.error) && <ErrorState error={create.error ?? patch.error} />}
      </form>
    </Dialog>
  );
}

function sourceWords(t: ReturnType<typeof useTT>, s: SourceOut): string {
  const depth = formatNumber(s.depth_km, { maximumFractionDigits: 2 });
  if (s.kind === "mogi") return t("fRunMogi", { depth, dv: formatNumber((s.dv_m3_per_yr ?? 0) / 1e6, { maximumFractionDigits: 2 }) });
  return t("fRunOkada", { depth, strike: formatNumber(s.strike_deg ?? 0), dip: formatNumber(s.dip_deg ?? 0) });
}

/** Saved runs with their inputs and fit: load one into the form, rename it, or delete it. */
export function RunsCard({ volcano, canUpdate, onLoad }: { volcano: string; canUpdate: boolean; onLoad: (s: SourceOut) => void }) {
  const t = useTT();
  const notify = useNotify();
  const list = useRuns(volcano);
  const del = useDeleteRun(volcano);
  const [editing, setEditing] = useState<ForwardRun | null>(null);
  const [deleting, setDeleting] = useState<ForwardRun | null>(null);
  const items = list.data ?? [];
  const reason = canUpdate ? undefined : t("fRunNeedsAnalyst");
  return (
    <Card className="min-w-0">
      <CardHeader title={t("fRunsTitle")} description={t("fRunsDescription")} />
      {list.isPending ? (
        <Loading label={t("loading")} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={t("fRunsNone")} description={canUpdate ? t("fRunsNoneHint") : t("fRunsNoneViewer")} />
      ) : (
        <div className="overflow-x-auto">
          <Table label={t("fRunsTitle")}>
            <thead>
              <tr>
                <Th>{t("fRunTitle")}</Th>
                <Th>{t("fRunSource")}</Th>
                <Th align="right">{t("fMisfitWrms")}</Th>
                <Th align="right">{t("fMisfitChi")}</Th>
                <Th>{t("fRunWindow")}</Th>
                <Th>{t("fRunUpdated")}</Th>
                <Th><span className="sr-only">{t("actions")}</span></Th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => {
                const m = r.result.misfit;
                return (
                  <tr key={r.id}>
                    <Td>
                      <div className="font-medium text-fg">{r.title}</div>
                      {r.notes && <div className="max-w-xs truncate text-xs text-fg-muted">{r.notes}</div>}
                    </Td>
                    <Td><span className="text-xs">{sourceWords(t, r.result.source)}</span></Td>
                    <Td align="right"><span className="tabular-nums">{m.stations > 0 ? formatNumber(m.wrms_mm_yr, { maximumFractionDigits: 1 }) : "—"}</span></Td>
                    <Td align="right"><span className="tabular-nums">{m.stations > 0 ? formatNumber(m.chi2r, { maximumFractionDigits: 2 }) : "—"}</span></Td>
                    <Td><span className="text-xs">{t("fRunWindowDays", { days: Math.round((Date.parse(r.result.window.to) - Date.parse(r.result.window.from)) / 86_400_000) })}</span></Td>
                    <Td><When at={r.updated_at} /></Td>
                    <Td>
                      <div className="flex justify-end gap-1">
                        <IconButton icon={Play} label={t("fRunLoad", { title: r.title })} onClick={() => onLoad(r.result.source)} />
                        <IconButton icon={Pencil} label={t("fRunEdit", { title: r.title })} disabled={!canUpdate} disabledReason={reason} onClick={() => setEditing(r)} />
                        <IconButton icon={Trash2} variant="danger" label={t("fRunDelete", { title: r.title })} disabled={!canUpdate} disabledReason={reason} onClick={() => setDeleting(r)} />
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      )}
      <RunDialog open={!!editing} volcano={volcano} source={null} run={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={!!deleting}
        title={t("fRunDeleteTitle")}
        description={t("fRunDeleteBody", { title: deleting?.title ?? "" })}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting &&
          del.mutate(deleting.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("fRunDeleted"), content: deleting.title });
              setDeleting(null);
            },
          })
        }
      />
    </Card>
  );
}
