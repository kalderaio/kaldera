/** The steps of a report after its writing: submitting, signing by a second person, publishing and correcting, and what each asks first. */
import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { CheckCircle2, FilePenLine, RefreshCw, Send, Trash2, Undo2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, errorSummary, FormField, Textarea } from "@openkaldera/ui";
import { useCorrectReport, useDeleteReport, useDeliveries, useReportStep, usePosts, type ReportStep } from "../api/hooks";
import type { Report } from "../api/schemas";
import { op } from "../shared/paths";
import type { usePerms } from "../shared/perms";
import { fmt, useOT } from "../text";
import { PeriodStrip } from "../visual/PeriodStrip";
import { AviationSection, DeformationSection, LaharSection, LevelSection, ObservationsSection, SeismicSection } from "./Sections";

export type Ask = { step: ReportStep | "correct" | "delete"; needs?: "comment" | "note" } | null;

/** `save` puts the text away first and says whether it worked; `onDone` gets the report after a step. */
export function useReportFlow(r: Report, { dirty, saving, saveError, save, onDone }: { dirty: boolean; saving: boolean; saveError: Error | null; save: () => Promise<boolean>; onDone?: (r: Report) => void }) {
  const t = useOT();
  const notify = useNotify();
  const navigate = useNavigate();
  const step = useReportStep();
  const correct = useCorrectReport();
  const del = useDeleteReport();
  const [ask, setAsk] = useState<Ask>(null);
  const [text, setText] = useState("");
  const run = async (st: ReportStep, comment?: string, done?: string) => {
    if (dirty && (st === "submit" || st === "refresh") && !(await save())) return;
    step.mutate(
      { id: r.id, step: st, comment },
      {
        onSuccess: (next) => {
          setAsk(null);
          onDone?.(next);
          if (done) notify({ type: "success", header: done });
        },
        onError: (e) => {
          if (!ask) notify({ type: "error", header: t("actionFailed"), content: errorSummary(e) });
        },
      },
    );
  };
  const confirm = () => {
    if (!ask) return;
    if (ask.step === "delete") return del.mutate(r.id, { onSuccess: () => navigate(op("reports")) });
    if (ask.step === "correct") return correct.mutate({ id: r.id, note: text }, { onSuccess: (c) => navigate(op(`reports/${encodeURIComponent(c.id)}`)) });
    const done: Partial<Record<ReportStep, string>> = { submit: t("submittedToast"), return: t("returnedToast"), sign: t("signedToast"), publish: t("publishedToast") };
    void run(ask.step, ask.needs ? text : undefined, done[ask.step]);
  };
  const busy = step.isPending || correct.isPending || del.isPending || saving;
  const askError = ask?.step === "delete" ? del.error : ask?.step === "correct" ? correct.error : step.error ?? saveError;
  const open = (a: NonNullable<Ask>) => {
    step.reset();
    correct.reset();
    del.reset();
    setText("");
    setAsk(a);
  };
  const dialog = (
      <ConfirmDialog
        open={!!ask}
        tone={ask?.step === "delete" ? "destructive" : "primary"}
        title={ask ? t(`ask_${ask.step === "deliveries/retry" ? "retry" : ask.step}_title` as "ask_sign_title") : ""}
        description={ask ? t(`ask_${ask.step === "deliveries/retry" ? "retry" : ask.step}_body` as "ask_sign_body") : undefined}
        confirmLabel={ask ? t(`ask_${ask.step === "deliveries/retry" ? "retry" : ask.step}_ok` as "ask_sign_ok") : ""}
        cancelLabel={t("cancel")}
        busy={busy}
        error={askError}
        confirmDisabledReason={ask?.needs && !text.trim() ? t(ask.needs === "note" ? "needNote" : "needComment") : undefined}
        onCancel={() => setAsk(null)}
        onConfirm={confirm}
      >
        {ask?.needs && (
          <FormField label={t(ask.needs === "note" ? "fCorrectionNote" : "fReturnComment")}>
            <Textarea rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
          </FormField>
        )}
      </ConfirmDialog>
  );
  return { open, run, busy, refreshing: step.isPending && step.variables?.step === "refresh", dialog };
}

export type WorkflowProps = {
  r: Report;
  perms: ReturnType<typeof usePerms>;
  canWrite: boolean;
  ownWork: boolean;
  ended: boolean;
  dirty: boolean;
  busy: boolean;
  textMissing?: string;
  templated: boolean;
  noteEmpty: boolean;
  onSave: () => void;
  onRefresh: () => void;
  onAsk: (a: NonNullable<Ask>) => void;
  onRetry: () => void;
};

/** What this person can do with the report now. */
export function useWorkflow(p: WorkflowProps): { hint: string; buttons: ReactNode[] } {
  const t = useOT();
  const size = p.templated ? "sm" : "md";
  const { r, perms } = p;
  const buttons: ReactNode[] = [];
  if (r.status === "draft" && p.canWrite) {
    if (!p.templated) buttons.push(
      <Button size={size} key="save" onClick={p.onSave} disabled={!p.dirty || p.busy} disabledReason={!p.dirty ? t("nothingChanged") : undefined}>
        {t("saveText")}
      </Button>,
    );
    buttons.push(
      <Button size={size} key="refresh" onClick={p.onRefresh} loading={p.busy}>
        <RefreshCw aria-hidden className="size-4" />
        {t("refreshData")}
      </Button>,
      <Button size={size} key="submit" variant="primary" onClick={() => p.onAsk({ step: "submit" })} disabled={!!p.textMissing || p.noteEmpty} disabledReason={p.textMissing ? p.textMissing : p.noteEmpty ? t("needNote") : undefined}>
        <Send aria-hidden className="size-4" />
        {t("submitReport")}
      </Button>,
    );
    if (!p.templated) buttons.push(
      <Button size={size} key="delete" variant="danger" onClick={() => p.onAsk({ step: "delete" })}>
        <Trash2 aria-hidden className="size-4" />
        {t("deleteReport")}
      </Button>,
    );
  }
  if (r.status === "submitted" && perms.can("obslog.reports.sign")) {
    buttons.push(
      <Button size={size} key="return" onClick={() => p.onAsk({ step: "return", needs: "comment" })}>
        <Undo2 aria-hidden className="size-4" />
        {t("returnReport")}
      </Button>,
      <Button size={size} key="sign" variant="primary" onClick={() => p.onAsk({ step: "sign" })} disabled={p.ownWork || !p.ended} disabledReason={p.ownWork ? t("twoPersonRule") : !p.ended ? t("periodNotEnded") : undefined}>
        <CheckCircle2 aria-hidden className="size-4" />
        {t("signReport")}
      </Button>,
    );
  }
  if (r.status === "signed") {
    if (perms.can("obslog.reports.publish") && !r.publication && !r.corrected_by)
      buttons.push(
        <Button size={size} key="publish" variant="primary" onClick={() => p.onAsk({ step: "publish" })}>
          <Send aria-hidden className="size-4" />
          {t("publishReport")}
        </Button>,
      );
    if (perms.can("obslog.reports.publish") && r.publication?.retryable)
      buttons.push(
        <Button size={size} key="retry" onClick={p.onRetry} loading={p.busy}>
          <RefreshCw aria-hidden className="size-4" />
          {t("retryPublish")}
        </Button>,
      );
    if (p.canWrite && !r.corrected_by)
      buttons.push(
        <Button size={size} key="correct" onClick={() => p.onAsk({ step: "correct", needs: "note" })}>
          <FilePenLine aria-hidden className="size-4" />
          {t("correctReport")}
        </Button>,
      );
  }
  const hint = r.status === "draft" ? t(p.templated ? "hintDraftTemplate" : "hintDraft") : r.status === "submitted" ? t("hintSubmitted") : r.corrected_by ? t("hintSuperseded") : t("hintSigned");
  return { hint, buttons };
}

export function Workflow(p: WorkflowProps) {
  const { hint, buttons } = useWorkflow(p);
  return (
    <Card className="flex flex-wrap items-center gap-3 p-3">
      <p className="min-w-0 flex-1 basis-64 text-sm text-fg-muted">{hint}</p>
      {buttons.length > 0 && <div className="flex flex-wrap gap-2">{buttons}</div>}
    </Card>
  );
}

export function PublicationCard({ r }: { r: Report }) {
  const t = useOT();
  const pub = r.publication!;
  const d = useDeliveries(r.id, pub.status !== "failed");
  const totals = d.data?.publication?.totals ?? pub.totals;
  return (
    <Card>
      <CardHeader title={t("publicationTitle")} description={t("publishedBy", { who: pub.published_by, time: fmt.dateTime(pub.published_at, r.timezone) })} />
      <div className="flex flex-col gap-2 p-4 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          <Badge tone={pub.status === "sent" ? "ok" : pub.status === "failed" ? "bad" : "warn"}>{t(`pub_${pub.status}`)}</Badge>
          <span className="text-fg-muted">{t("groupsList", { groups: pub.groups.join(", ") })}</span>
        </p>
        {pub.reason && <p className="text-fg-muted">{pub.reason}</p>}
        {d.data?.broadcast_status === "scheduled" && <p className="text-fg-muted">{t("heldByBroadcast")}</p>}
        {totals.total > 0 && (
          <>
            <div className="flex h-3 overflow-hidden rounded-sm bg-surface-2" role="img" aria-label={t("deliveryTotals", { delivered: totals.delivered, pending: totals.pending, failed: totals.failed, total: totals.total })}>
              <span style={{ width: `${(totals.delivered / totals.total) * 100}%`, background: "var(--c-ok)" }} />
              <span style={{ width: `${(totals.pending / totals.total) * 100}%`, background: "var(--c-fg-subtle)" }} />
              <span style={{ width: `${(totals.failed / totals.total) * 100}%`, background: "var(--c-bad)" }} />
            </div>
            <p className="text-xs text-fg-muted">{t("deliveryTotals", { delivered: totals.delivered, pending: totals.pending, failed: totals.failed, total: totals.total })}</p>
          </>
        )}
        {pub.broadcast_id && (
          <Link to={`/broadcast/broadcasts/${encodeURIComponent(pub.broadcast_id)}`} className="font-medium text-link hover:underline">
            {t("openBroadcast")}
          </Link>
        )}
      </div>
    </Card>
  );
}

/** Whether the report corrects another, was corrected, or came back. */
export function Standing({ r }: { r: Report }) {
  const t = useOT();
  return (
    <>
        {r.corrected_by && (
          <Alert type="warning" header={t("supersededTitle")}>
            <Link to={op(`reports/${encodeURIComponent(r.corrected_by)}`)} className="font-medium text-link hover:underline">
              {t("openCorrection")}
            </Link>
          </Alert>
        )}
        {r.corrects && (
          <Alert type="info" header={t("correctsTitle", { n: r.version - 1 })}>
            {r.correction_note && <p>{r.correction_note}</p>}
            <Link to={op(`reports/${encodeURIComponent(r.corrects)}`)} className="font-medium text-link hover:underline">
              {t("openCorrected")}
            </Link>
          </Alert>
        )}
        {r.status === "draft" && r.return_comment && (
          <Alert type="warning" header={t("returnedTitle")}>
            {r.return_comment}
          </Alert>
        )}
    </>
  );
}

export function PeriodData({ r }: { r: Report }) {
  const t = useOT();
  const posts = usePosts(r.volcano);
  const s = r.data;
  const tz = r.timezone;
  if (!s)
    return (
      <Card className="p-4">
        <p className="text-sm text-fg-muted">{t("noSnapshot")}</p>
      </Card>
    );
  return (
    <>
            <Card>
              <CardHeader title={t("stripTitle")} description={t("computedAt", { time: fmt.dateTime(s.computed_at, tz) })} />
              <div className="p-4">
                <PeriodStrip s={s} tz={tz} />
              </div>
            </Card>
            <ObservationsSection s={s} posts={posts.data ?? []} tz={tz} />
            <div className="grid gap-4 xl:grid-cols-2">
              <LevelSection s={s} tz={tz} />
              <SeismicSection s={s} />
              <DeformationSection s={s} tz={tz} />
              <LaharSection s={s} tz={tz} />
              <AviationSection s={s} tz={tz} />
            </div>
    </>
  );
}

export function HistoryCard({ r }: { r: Report }) {
  const t = useOT();
  const tz = r.timezone;
  return (
        <Card>
          <CardHeader title={t("historyTitle")} />
          <ol className="divide-y divide-line">
            {r.history.map((h, i) => (
              <li key={i} className="flex flex-wrap gap-x-3 px-4 py-2 text-sm">
                <span className="tabular-nums text-fg-muted">{fmt.dateTime(h.at, tz)}</span>
                <span className="font-medium">{t(`act_${h.action}` as "act_created", {})}</span>
                <span className="text-fg-muted">{h.by}</span>
                {h.comment && <span className="w-full text-fg-muted">{h.comment}</span>}
              </li>
            ))}
          </ol>
        </Card>
  );
}
