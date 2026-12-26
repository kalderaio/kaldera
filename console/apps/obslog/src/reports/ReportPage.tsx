/**
 * One periodic report: the period as small multiples first, then what each service recorded, the narrative and
 * recommendations, and the way through drafting, review by a second person, signing, publishing and correction.
 */
import { useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowLeft, CheckCircle2, FilePenLine, Printer, RefreshCw, Send, Trash2, Undo2 } from "lucide-react";
import { useNotify, useShell } from "@openkaldera/app-sdk";
import { useRecordVolcano } from "@openkaldera/registry";
import { AssistantDraftNotice, useAssistantDraft } from "@openkaldera/sdk";
import { Alert, Badge, Button, buttonClass, Card, CardHeader, ConfirmDialog, ErrorState, FormField, Loading, PageHeader, Textarea, useNow } from "@openkaldera/ui";
import { useCorrectReport, useDeleteReport, useDeliveries, usePosts, useReport, useReportStep, useUpdateReport, type ReportStep } from "../api/hooks";
import type { Report } from "../api/schemas";
import { DocumentEditor } from "../document/DocumentEditor";
import { applyEdits, todos, withEdit, type Edits } from "../document/fill";
import { Paper, Sheet } from "../document/Paper";
import { op } from "../shared/paths";
import { usePerms } from "../shared/perms";
import { fmt, useOT } from "../text";
import { PeriodStrip } from "../visual/PeriodStrip";
import { textFromDraft } from "./assistantDraft";
import { periodText, statusTone } from "./ReportsPage";
import { AviationSection, DeformationSection, LaharSection, LevelSection, ObservationsSection, SeismicSection } from "./Sections";

type Ask = { step: ReportStep | "correct" | "delete"; needs?: "comment" | "note" } | null;

export function ReportPage() {
  const t = useOT();
  const { id = "" } = useParams();
  const q = useReport(id);
  useRecordVolcano(q.data?.volcano);
  const assistant = useAssistantDraft("obslog_report");
  // The draft fills only the first view of a draft report on its volcano, not one that comes back to draft later.
  const filledKey = useRef<string | null>(null);
  if (q.isPending || assistant.loading) return <Loading label={t("loading")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const key = `${q.data.id}-${q.data.status}`;
  const d = assistant.draft;
  if (d && filledKey.current === null && q.data.status === "draft" && (typeof d.fields.volcano !== "string" || d.fields.volcano === q.data.volcano)) filledKey.current = key;
  const filled = !!d && filledKey.current === key;
  return (
    <ReportView
      key={key}
      r={q.data}
      prefill={filled ? textFromDraft(d.fields) : {}}
      notice={assistant.id && (filled || !d) ? <AssistantDraftNotice state={assistant} /> : null}
    />
  );
}

function ReportView({ r, prefill, notice }: { r: Report; prefill: ReturnType<typeof textFromDraft>; notice: ReactNode }) {
  const t = useOT();
  const notify = useNotify();
  const navigate = useNavigate();
  const perms = usePerms();
  const now = useNow(60_000);
  const user = useShell().user;
  const posts = usePosts(r.volcano);
  const update = useUpdateReport();
  const step = useReportStep();
  const correct = useCorrectReport();
  const del = useDeleteReport();
  const [narrative, setNarrative] = useState(prefill.narrative ?? r.narrative);
  const [recs, setRecs] = useState(prefill.recommendations ?? r.recommendations);
  const [edits, setEdits] = useState<Edits>(() => draftEdits(r, prefill.texts));
  const [note, setNote] = useState(r.correction_note);
  const [ask, setAsk] = useState<Ask>(null);
  const [text, setText] = useState("");
  const tz = r.timezone;
  const actor = (user?.principal ?? "").replace(/^user:/, "") || (user?.subject ?? "");
  const draft = r.status === "draft";
  const canWrite = perms.can("obslog.reports.write");
  const editing = draft && canWrite;
  const dirty = narrative !== r.narrative || recs !== r.recommendations || Object.keys(edits).length > 0 || note !== r.correction_note;
  const ownWork = !!actor && (actor === r.created_by || actor === r.submitted_by);
  const ended = Date.parse(r.period_end) <= now;
  const s = r.data;
  const doc = r.document && { ...r.document, blocks: applyEdits(r.document.blocks, edits) };
  const todo = doc ? todos(doc.blocks, doc.values) : [];

  const saveText = (then?: () => void) =>
    update.mutate(
      { id: r.id, input: { ...(doc ? { document: { blocks: Object.entries(edits).map(([id, e]) => ({ id, ...e })) } } : { narrative, recommendations: recs }), ...(r.corrects ? { correction_note: note } : {}) } },
      {
        onSuccess: () => {
          setEdits({});
          if (then) then();
          else notify({ type: "success", header: t("reportSaved") });
        },
        onError: (e) => {
          if (doc && !ask) notify({ type: "error", header: t("actionFailed"), content: e.message });
        },
      },
    );
  const run = (st: ReportStep, comment?: string, done?: string) =>
    step.mutate(
      { id: r.id, step: st, comment },
      {
        onSuccess: () => {
          setAsk(null);
          if (done) notify({ type: "success", header: done });
        },
        onError: (e) => {
          if (!ask) notify({ type: "error", header: t("actionFailed"), content: e.message });
        },
      },
    );

  const confirm = () => {
    if (!ask) return;
    if (ask.step === "delete") return del.mutate(r.id, { onSuccess: () => navigate(op("reports")) });
    if (ask.step === "correct") return correct.mutate({ id: r.id, note: text }, { onSuccess: (c) => navigate(op(`reports/${encodeURIComponent(c.id)}`)) });
    if (ask.step === "submit") return dirty ? saveText(() => run("submit", undefined, t("submittedToast"))) : run("submit", undefined, t("submittedToast"));
    const done: Partial<Record<ReportStep, string>> = { return: t("returnedToast"), sign: t("signedToast"), publish: t("publishedToast") };
    run(ask.step, ask.needs ? text : undefined, done[ask.step]);
  };
  const noteField = (
    <FormField label={t("fCorrectionNote")} description={t("correctionNoteHint")}>
      <Textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
    </FormField>
  );
  const busy = step.isPending || correct.isPending || del.isPending || update.isPending;
  const askError = ask?.step === "delete" ? del.error : ask?.step === "correct" ? correct.error : step.error ?? update.error;
  const open = (a: NonNullable<Ask>) => {
    step.reset();
    correct.reset();
    del.reset();
    setText("");
    setAsk(a);
  };

  return (
    <>
      <PageHeader
        title={t("reportTitle", { kind: t(`rkind_${r.kind}`), period: periodText(t, r) })}
        description={t("reportDescription", { volcano: r.volcano_name || r.volcano, tz })}
        breadcrumbs={
          <Link to={op(`reports?volcano=${encodeURIComponent(r.volcano)}`)} className="inline-flex items-center gap-1 text-link hover:underline">
            <ArrowLeft aria-hidden className="size-3.5" />
            {t("backToReports")}
          </Link>
        }
        actions={
          <Link to={op(`reports/${encodeURIComponent(r.id)}/print`)} className={buttonClass("secondary")}>
            <Printer aria-hidden className="size-4" />
            {t(doc ? "openPdf" : "printView")}
          </Link>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge tone={statusTone(r)}>{t(`rstatus_${r.status}`)}</Badge>
        {r.version > 1 && <Badge tone="warn">{t("versionN", { n: r.version })}</Badge>}
        <span className="text-sm text-fg-muted">{t("draftedBy", { who: r.created_by, time: fmt.dateTime(r.created_at, tz) })}</span>
        {r.signed_by && <span className="text-sm text-fg-muted">{t("signedBy", { who: r.signed_by, time: fmt.dateTime(r.signed_at ?? r.created_at, tz) })}</span>}
      </div>

      <div className="mb-4 flex flex-col gap-2">
        {notice}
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
        {draft && r.return_comment && (
          <Alert type="warning" header={t("returnedTitle")}>
            {r.return_comment}
          </Alert>
        )}
      </div>

      <Workflow
        r={r}
        perms={perms}
        canWrite={canWrite}
        ownWork={ownWork}
        ended={ended}
        dirty={dirty}
        busy={busy}
        textMissing={doc ? (todo.length ? t("todoCount", { count: todo.length }) : undefined) : narrative.trim() ? undefined : t("needNarrative")}
        templated={!!doc}
        noteEmpty={!!r.corrects && !note.trim()}
        onSave={() => saveText()}
        onRefresh={() => (dirty ? saveText(() => run("refresh", undefined, t("refreshedToast"))) : run("refresh", undefined, t("refreshedToast")))}
        onAsk={open}
        onRetry={() => run("deliveries/retry", undefined, t("retriedToast"))}
      />

      <div className="mt-4 flex flex-col gap-4">
        {doc && prefill.narrative && (
          <Alert type="info" header={t("draftNotPlaced")}>
            <p className="whitespace-pre-wrap">{[prefill.narrative, prefill.recommendations].filter(Boolean).join("\n\n")}</p>
          </Alert>
        )}
        {doc && (editing
          ? <DocumentEditor key={r.id} report={r} doc={doc} todo={todo} onEdit={(id, c) => setEdits((e) => withEdit(r.document!.blocks.find((b) => b.id === id)!, e, c))} extra={r.corrects ? noteField : undefined} />
          : <Sheet><Paper doc={doc} report={r} /></Sheet>)}
        {doc && <h2 className="type-subheading mt-2 text-fg">{t("periodDataTitle")}</h2>}
        {!s ? (
          <Card className="p-4">
            <p className="text-sm text-fg-muted">{t("noSnapshot")}</p>
          </Card>
        ) : (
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
        )}

        {!doc && <Card>
          <CardHeader title={t("narrativeTitle")} description={editing ? t("narrativeHint") : undefined} />
          <div className="flex flex-col gap-3 p-4">
            {editing ? (
              <>
                {r.corrects && noteField}
                <FormField label={t("fNarrative")}>
                  <Textarea rows={8} maxLength={20000} value={narrative} onChange={(e) => setNarrative(e.target.value)} />
                </FormField>
                <FormField label={t("fRecommendations")}>
                  <Textarea rows={4} maxLength={10000} value={recs} onChange={(e) => setRecs(e.target.value)} />
                </FormField>
                {update.isError && <ErrorState error={update.error} />}
              </>
            ) : (
              <>
                <h3 className="text-sm font-semibold text-fg">{t("fNarrative")}</h3>
                <p className="whitespace-pre-wrap text-sm text-fg">{r.narrative || t("noNarrative")}</p>
                <h3 className="text-sm font-semibold text-fg">{t("fRecommendations")}</h3>
                <p className="whitespace-pre-wrap text-sm text-fg">{r.recommendations || t("noRecommendations")}</p>
              </>
            )}
          </div>
        </Card>}

        {r.publication && <PublicationCard r={r} />}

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
      </div>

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
    </>
  );
}

/** An assistant's draft may fill only the paragraphs written anew each time. */
function draftEdits(r: Report, texts: Record<string, string> = {}): Edits {
  return (r.document?.blocks ?? []).reduce<Edits>((e, b) => (b.fill === "write" && texts[b.id] ? withEdit(b, e, { text: texts[b.id] }) : e), {});
}

function Workflow(p: {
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
}) {
  const t = useOT();
  const { r, perms } = p;
  const buttons: React.ReactNode[] = [];
  if (r.status === "draft" && p.canWrite) {
    buttons.push(
      <Button key="save" onClick={p.onSave} disabled={!p.dirty || p.busy} disabledReason={!p.dirty ? t("nothingChanged") : undefined}>
        {t(p.templated ? "saveReport" : "saveText")}
      </Button>,
      <Button key="refresh" onClick={p.onRefresh} loading={p.busy}>
        <RefreshCw aria-hidden className="size-4" />
        {t("refreshData")}
      </Button>,
      <Button key="submit" variant="primary" onClick={() => p.onAsk({ step: "submit" })} disabled={!!p.textMissing || p.noteEmpty} disabledReason={p.textMissing ? p.textMissing : p.noteEmpty ? t("needNote") : undefined}>
        <Send aria-hidden className="size-4" />
        {t("submitReport")}
      </Button>,
      <Button key="delete" variant="danger" onClick={() => p.onAsk({ step: "delete" })}>
        <Trash2 aria-hidden className="size-4" />
        {t("deleteReport")}
      </Button>,
    );
  }
  if (r.status === "submitted" && perms.can("obslog.reports.sign")) {
    buttons.push(
      <Button key="return" onClick={() => p.onAsk({ step: "return", needs: "comment" })}>
        <Undo2 aria-hidden className="size-4" />
        {t("returnReport")}
      </Button>,
      <Button key="sign" variant="primary" onClick={() => p.onAsk({ step: "sign" })} disabled={p.ownWork || !p.ended} disabledReason={p.ownWork ? t("twoPersonRule") : !p.ended ? t("periodNotEnded") : undefined}>
        <CheckCircle2 aria-hidden className="size-4" />
        {t("signReport")}
      </Button>,
    );
  }
  if (r.status === "signed") {
    if (perms.can("obslog.reports.publish") && !r.publication && !r.corrected_by)
      buttons.push(
        <Button key="publish" variant="primary" onClick={() => p.onAsk({ step: "publish" })}>
          <Send aria-hidden className="size-4" />
          {t("publishReport")}
        </Button>,
      );
    if (perms.can("obslog.reports.publish") && r.publication?.retryable)
      buttons.push(
        <Button key="retry" onClick={p.onRetry} loading={p.busy}>
          <RefreshCw aria-hidden className="size-4" />
          {t("retryPublish")}
        </Button>,
      );
    if (p.canWrite && !r.corrected_by)
      buttons.push(
        <Button key="correct" onClick={() => p.onAsk({ step: "correct", needs: "note" })}>
          <FilePenLine aria-hidden className="size-4" />
          {t("correctReport")}
        </Button>,
      );
  }
  const hint = r.status === "draft" ? t(p.templated ? "hintDraftTemplate" : "hintDraft") : r.status === "submitted" ? t("hintSubmitted") : r.corrected_by ? t("hintSuperseded") : t("hintSigned");
  return (
    <Card className="flex flex-wrap items-center gap-3 p-3">
      <p className="min-w-0 flex-1 basis-64 text-sm text-fg-muted">{hint}</p>
      {buttons.length > 0 && <div className="flex flex-wrap gap-2">{buttons}</div>}
    </Card>
  );
}

function PublicationCard({ r }: { r: Report }) {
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
