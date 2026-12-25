/**
 * Writing and reviewing a report. The same page serves the author (draft), the reviewer (in review:
 * return or publish) and anyone reading a published or withdrawn report.
 */
import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { useRecordVolcano } from "@openkaldera/registry";
import { AssistantDraftNotice, useAssistantDraft } from "@openkaldera/sdk";
import { Card, CardHeader, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { useAssessment, useEventTypes, useLevels, type Step } from "../api/assessments";
import { useAssessmentStream } from "../api/stream";
import { LevelBadge } from "../levels/LevelBadge";
import { LEVEL_META } from "../levels/levels";
import { assessmentMessages } from "../messages";
import { textFromDraft } from "../shared/assistantDraft";
import { useAppPath, useRights, useVolcano } from "../shared/context";
import { periodText } from "../shared/format";
import { KIND_KEY } from "../shared/pills";
import { Evidence } from "./evidence/Evidence";
import { TextPanel } from "./text/TextPanel";
import { useEditor } from "./useEditor";
import { actionsFor, publishProblem, submitProblem } from "./workflow/actions";
import { ConflictDialog } from "./workflow/ConflictDialog";
import { History } from "./workflow/History";
import { StepDialog } from "./workflow/StepDialog";
import { WorkflowBar } from "./workflow/WorkflowBar";

export function EditorPage() {
  const t = useT(assessmentMessages);
  const locale = useLocale();
  const path = useAppPath();
  const { id = "" } = useParams();
  const q = useAssessment(id);
  const a = q.data;
  const { volcano } = useVolcano();
  useRecordVolcano(a?.volcano);
  const levels = useLevels(a?.volcano ?? null);
  const types = useEventTypes();
  const rights = useRights();
  const ed = useEditor(a);
  const [dialog, setDialog] = useState<Step | null>(null);
  useAssessmentStream(a?.volcano ?? null);
  const assistant = useAssistantDraft("assessment");
  const [filled, setFilled] = useState<string | null>(null);
  // An assistant draft fills the unsaved text of a draft report once, for a report on the draft's volcano; saving stays the person's.
  useEffect(() => {
    const d = assistant.draft;
    if (!d || !a || !ed.text || filled || rights.pending || !actionsFor(a, rights).edit) return;
    if (typeof d.fields.volcano === "string" && d.fields.volcano !== a.volcano) return;
    const next = textFromDraft(d.fields, ed.text);
    for (const k of Object.keys(next) as (keyof typeof next)[]) ed.setField(k, next[k]);
    setFilled(a.id);
  }, [assistant.draft, a, ed.text, rights]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!a || !ed.text) return <Loading />;

  const tz = a.timezone;
  const actions = actionsFor(a, rights);
  const current = a.status === "published" || a.status === "withdrawn" ? a.level_before : (levels.data?.current?.level ?? a.level_before);
  const problem =
    a.status === "in_review" && actions.publish ? (publishProblem(a, current) ? t("needReason") : null) : actions.submit && submitProblem(ed.text) ? t("needSummary") : null;
  const levelName = (l: NonNullable<typeof current>) => `${LEVEL_META[l].numeral} ${LEVEL_META[l].name}`;
  const publishSummary = a.level && a.level !== current ? t("publishChangesLevel", { from: current ? levelName(current) : t("levelNone"), to: levelName(a.level) }) : t("publishKeepsLevel");

  const onStep = (s: Step) => {
    if (s === "refresh") void ed.run("refresh");
    else setDialog(s);
  };

  return (
    <>
      <PageHeader
        title={t("editorTitle", { kind: t(KIND_KEY[a.kind]), period: periodText(a, locale) })}
        description={t("editorDescription", { volcano: volcano?.display_name ?? a.volcano, zone: zoneLabel(tz), author: a.author || "–" })}
        actions={a.level ? <LevelBadge level={a.level} /> : undefined}
      />
      {assistant.id && (filled === a.id || !assistant.draft) && (
        <div className="mb-4">
          <AssistantDraftNotice state={assistant} />
        </div>
      )}
      {a.status === "withdrawn" && (
        <p role="status" className="mb-4 rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
          <strong className="font-semibold">{t("withdrawnBanner")}</strong> {a.withdraw_reason}
        </p>
      )}
      {a.status === "in_review" && !actions.publish && !actions.return && <p className="mb-4 rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg-muted">{t("inReviewNote")}</p>}
      {ed.error ? <div className="mb-4"><ErrorState error={ed.error} /></div> : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(22rem,2fr)]">
        <section aria-label={t("evidenceTitle")}>
          {a.snapshot ? (
            <Evidence s={a.snapshot} tz={tz} volcano={volcano} types={types.data} canRefresh={actions.refresh} refreshing={ed.busy === "refresh"} onRefresh={() => onStep("refresh")} frozen={a.status === "published" || a.status === "withdrawn"} period={{ volcano: a.volcano, from: a.period_start, to: a.period_end }} />
          ) : (
            <p className="text-sm text-fg-muted">{t("evidenceMissing")}</p>
          )}
        </section>
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title={t("textTitle")} description={actions.edit ? t("textDescription") : t("textReadOnly")} />
            <div className="p-4">
              <TextPanel text={ed.text} onField={ed.setField} readOnly={!actions.edit} currentLevel={current} />
            </div>
          </Card>
          <Card>
            <CardHeader title={t("historyTitle")} />
            <div className="p-4">
              <History items={a.transitions} tz={tz} />
            </div>
          </Card>
        </div>
      </div>

      <WorkflowBar
        a={a}
        actions={actions}
        dirty={ed.dirty}
        busy={ed.busy}
        onSave={() => void ed.run("save")}
        onStep={onStep}
        printHref={path(`reports/${a.id}/print`)}
        problem={problem}
      />

      <StepDialog
        step={dialog}
        open={!!dialog}
        busy={!!ed.busy}
        onClose={() => setDialog(null)}
        summary={dialog === "publish" ? `${publishSummary}${actions.selfPublish ? ` ${t("selfPublishNote")}` : ""}` : undefined}
        onConfirm={(comment) => {
          const s = dialog!;
          setDialog(null);
          void ed.run(s, comment);
        }}
      />
      <ConflictDialog current={ed.conflict?.current ?? null} tz={tz} onLoad={ed.loadTheirs} onOverwrite={ed.overwrite} onClose={ed.dismissConflict} />
    </>
  );
}
