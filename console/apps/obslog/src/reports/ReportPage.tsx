/**
 * One periodic report. With a template it is written on its own page; without one it is the period's data, then a
 * narrative and recommendations. Both go through drafting, signing by a second person, publishing and correction.
 */
import { useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { ArrowLeft, MoreHorizontal, Printer, Trash2 } from "lucide-react";
import { useNotify, useShell } from "@openkaldera/app-sdk";
import { useRecordVolcano } from "@openkaldera/registry";
import { AssistantDraftNotice, useAssistantDraft } from "@openkaldera/sdk";
import { Alert, Badge, Button, buttonClass, Card, CardHeader, ErrorState, errorSummary, FormField, Loading, PageHeader, Textarea, useNow, usePageTitle } from "@openkaldera/ui";
import { useReport, useUpdateReport } from "../api/hooks";
import type { Report } from "../api/schemas";
import { todos } from "../document/fill";
import { Menu } from "@openkaldera/ui";
import { op } from "../shared/paths";
import { usePerms } from "../shared/perms";
import { fmt, useOT } from "../text";
import { textFromDraft } from "./assistantDraft";
import { HistoryCard, PeriodData, PublicationCard, Standing, useReportFlow, useWorkflow, Workflow } from "./flow";
import { needsData, ReportDesk } from "./ReportDesk";
import { periodText, statusTone } from "./ReportsPage";
import { useAutosave } from "./useAutosave";

export function ReportPage() {
  const t = useOT();
  const { id = "" } = useParams();
  const q = useReport(id);
  useRecordVolcano(q.data?.volcano);
  const assistant = useAssistantDraft("obslog_report");
  // The draft fills only the first view of a draft report on its volcano, not one that comes back to draft later.
  const [epoch, setEpoch] = useState(0);
  const filledKey = useRef<string | null>(null);
  if (q.isPending || assistant.loading) return <div className="p-4"><Loading label={t("loading")} /></div>;
  if (q.isError) return <div className="p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const key = `${q.data.id}-${q.data.status}`;
  const d = assistant.draft;
  if (d && filledKey.current === null && q.data.status === "draft" && (typeof d.fields.volcano !== "string" || d.fields.volcano === q.data.volcano)) filledKey.current = key;
  const filled = !!d && filledKey.current === key;
  if (q.data.document)
    return (
      <TemplatedReport
        key={`${key}-${epoch}`}
        r={q.data}
        prefill={filled ? textFromDraft(d.fields) : {}}
        notice={assistant.id && (filled || !d) ? <AssistantDraftNotice state={assistant} /> : null}
        onReload={() => void q.refetch().then(() => setEpoch((e) => e + 1))}
      />
    );
  return (
    <ReportView
      key={key}
      r={q.data}
      prefill={filled ? textFromDraft(d.fields) : {}}
      notice={assistant.id && (filled || !d) ? <AssistantDraftNotice state={assistant} /> : null}
    />
  );
}

function useMine(r: Report) {
  const user = useShell().user;
  const perms = usePerms();
  const now = useNow(60_000);
  const actor = (user?.principal ?? "").replace(/^user:/, "") || (user?.subject ?? "");
  const canWrite = perms.can("obslog.reports.write");
  return { perms, canWrite, editing: r.status === "draft" && canWrite, ownWork: !!actor && (actor === r.created_by || actor === r.submitted_by), ended: Date.parse(r.period_end) <= now };
}

type ViewProps = { r: Report; prefill: ReturnType<typeof textFromDraft>; notice: ReactNode };

function TemplatedReport({ r, prefill, notice, onReload }: ViewProps & { onReload: () => void }) {
  const t = useOT();
  const notify = useNotify();
  const { perms, canWrite, editing, ownWork, ended } = useMine(r);
  const [start] = useState(() => r.document!.blocks.map((b) => (b.fill === "write" && prefill.texts?.[b.id] ? { ...b, text: prefill.texts[b.id]! } : b)));
  const [doc, setDoc] = useState(r.document!);
  const [dataKey, setDataKey] = useState(0);
  const asked = useRef("");
  const update = useUpdateReport();
  const [note, setNote] = useState(r.correction_note);
  const flowRef = useRef<ReturnType<typeof useReportFlow>>(null);
  const x = useAutosave(r, start, (next) => {
    const needs = needsData(next.document!.blocks, next.document!);
    if (needs && needs !== asked.current) {
      asked.current = needs;
      void flowRef.current?.run("refresh");
    }
  });
  const noteDirty = note !== r.correction_note;
  const flush = async () => {
    if (!(await x.flush())) return false;
    if (!noteDirty) return true;
    return update.mutateAsync({ id: r.id, input: { correction_note: note } }).then((next) => (x.adopt(next), true), (e: Error) => (notify({ type: "error", header: t("actionFailed"), content: errorSummary(e) }), false));
  };
  const flow = useReportFlow(r, {
    dirty: x.dirty || noteDirty,
    saving: x.state === "saving" || update.isPending,
    saveError: x.error ?? update.error,
    save: flush,
    onDone: (next) => {
      if (!next.document) return;
      x.adopt(next);
      setDoc(next.document);
      setDataKey((k) => k + 1);
    },
  });
  flowRef.current = flow;
  const todo = todos(x.blocks, doc.values);
  const { buttons } = useWorkflow({
    r, perms, canWrite, ownWork, ended, templated: true, dirty: x.dirty, busy: flow.busy,
    textMissing: todo.length ? t("todoCount", { count: todo.length }) : undefined,
    noteEmpty: !!r.corrects && !note.trim(),
    onSave: () => void flush(),
    onRefresh: () => void flow.run("refresh", undefined, t("refreshedToast")),
    onAsk: flow.open,
    onRetry: () => void flow.run("deliveries/retry", undefined, t("retriedToast")),
  });
  const period = periodText(t, r);
  const shown = { ...r, document: { ...r.document!, ...doc } };
  usePageTitle(t("reportTitle", { kind: t(`rkind_${r.kind}`), period }));
  const notices = !!(notice || prefill.narrative || r.corrected_by || r.corrects || (r.status === "draft" && r.return_comment));
  return (
    <>
      <ReportDesk
        r={shown}
        editing={editing}
        blocks={x.blocks}
        saved={x.saved}
        saveState={x.state === "saved" && x.dirty ? "waiting" : x.state}
        dataKey={dataKey}
        title={t("reportTitle", { kind: t(`rkind_${r.kind}`), period })}
        printName={t("pdfName", { volcano: r.volcano_name || r.volcano, kind: t(`rkind_${r.kind}`), period })}
        meta={
          <>
            <Badge tone={statusTone(r)}>{t(`rstatus_${r.status}`)}</Badge>
            {r.version > 1 && <Badge tone="warn">{t("versionN", { n: r.version })}</Badge>}
            <span>{r.volcano_name || r.volcano}</span>
          </>
        }
        actions={
          <>
            <Button size="sm" onClick={() => window.print()} title={t("pdfHint")}>
              <Printer aria-hidden className="size-4" />
              {t("openPdf")}
            </Button>
            {buttons}
            {editing && (
              <Menu label={t("moreActions")} className="flex size-8 items-center justify-center rounded-control text-fg-muted hover:bg-surface-2 hover:text-fg" items={[{ key: "del", icon: Trash2, label: t("deleteReport"), danger: true, onSelect: () => flow.open({ step: "delete" }) }]}>
                <MoreHorizontal aria-hidden className="size-4" />
              </Menu>
            )}
          </>
        }
        notice={notices && (
          <>
            {notice}
            <Standing r={r} />
            {prefill.narrative && (
              <Alert type="info" header={t("draftNotPlaced")}>
                <p className="whitespace-pre-wrap">{[prefill.narrative, prefill.recommendations].filter(Boolean).join("\n\n")}</p>
              </Alert>
            )}
          </>
        )}
        extra={r.corrects && (
          <FormField label={t("fCorrectionNote")} description={t("correctionNoteHint")}>
            <Textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => noteDirty && void flush()} />
          </FormField>
        )}
        data={<PeriodData r={r} />}
        history={<>{r.publication && <PublicationCard r={r} />}<HistoryCard r={r} /></>}
        onChange={x.change}
        onSave={() => void flush()}
        onReload={onReload}
      />
      {flow.dialog}
    </>
  );
}

function ReportView({ r, prefill, notice }: ViewProps) {
  const t = useOT();
  const notify = useNotify();
  const { perms, canWrite, editing, ownWork, ended } = useMine(r);
  const update = useUpdateReport();
  const [narrative, setNarrative] = useState(prefill.narrative ?? r.narrative);
  const [recs, setRecs] = useState(prefill.recommendations ?? r.recommendations);
  const [note, setNote] = useState(r.correction_note);
  const tz = r.timezone;
  const dirty = narrative !== r.narrative || recs !== r.recommendations || note !== r.correction_note;
  const save = () => update.mutateAsync({ id: r.id, input: { narrative, recommendations: recs, ...(r.corrects ? { correction_note: note } : {}) } }).then(() => true, () => false);
  const flow = useReportFlow(r, { dirty, saving: update.isPending, saveError: update.error, save });
  return (
    <div className="p-4 lg:p-6">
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
            {t("printView")}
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
        <Standing r={r} />
      </div>

      <Workflow
        r={r}
        perms={perms}
        canWrite={canWrite}
        ownWork={ownWork}
        ended={ended}
        dirty={dirty}
        busy={flow.busy}
        textMissing={narrative.trim() ? undefined : t("needNarrative")}
        templated={false}
        noteEmpty={!!r.corrects && !note.trim()}
        onSave={() => void save().then((ok) => ok && notify({ type: "success", header: t("reportSaved") }))}
        onRefresh={() => void flow.run("refresh", undefined, t("refreshedToast"))}
        onAsk={flow.open}
        onRetry={() => void flow.run("deliveries/retry", undefined, t("retriedToast"))}
      />

      <div className="mt-4 flex flex-col gap-4">
        <PeriodData r={r} />

        <Card>
          <CardHeader title={t("narrativeTitle")} description={editing ? t("narrativeHint") : undefined} />
          <div className="flex flex-col gap-3 p-4">
            {editing ? (
              <>
                {r.corrects && (
    <FormField label={t("fCorrectionNote")} description={t("correctionNoteHint")}>
                    <Textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
                  </FormField>
                )}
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
        </Card>

        {r.publication && <PublicationCard r={r} />}

        <HistoryCard r={r} />
      </div>

      {flow.dialog}
    </div>
  );
}
