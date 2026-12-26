import { useMemo, useState } from "react";
import { Lock, Plus, Save, Undo2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { ApiError } from "@openkaldera/sdk";
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, Loading, Textarea } from "@openkaldera/ui";
import { useCriteria, useCriteriaInputs, useCriteriaState, usePutCriteria } from "../api/client";
import type { CriteriaEntry, CriteriaInputs, Criterion, Place } from "../api/schemas";
import { FcPage, type FT, Panel, RULES_READ, RULES_WRITE, shortInZone, useFcPermissions, useFT, useRulesVolcano } from "../shared/frame";
import { cleanRule, newRule, ruleProblems, type Problem } from "../shared/rules";
import { RuleTile } from "../visual/RuleTile";
import { Backtest } from "./Backtest";
import { History } from "./History";
import { RuleDiagram } from "./RuleDiagram";
import { RuleEditor } from "./RuleEditor";

export function RulesPage() {
  const t = useFT();
  const { volcano } = useRulesVolcano();
  const perms = useFcPermissions();
  return (
    <FcPage rules title={t("rulesTitle")} description={volcano ? t("rulesDescription", { volcano: volcano.display_name }) : undefined}>
      {volcano &&
        (perms.pending ? (
          <Loading label={t("loading")} />
        ) : !perms.can(RULES_READ) ? (
          <EmptyState icon={Lock} title={t("rulesNoAccessTitle")} description={t("rulesNoAccess")} headingLevel={2} />
        ) : (
          <Rules key={volcano.id} volcano={volcano} canWrite={perms.can(RULES_WRITE)} />
        ))}
    </FcPage>
  );
}

function Rules({ volcano, canWrite }: { volcano: Place; canWrite: boolean }) {
  const t = useFT();
  const doc = useCriteria(volcano.id);
  const inputs = useCriteriaInputs(volcano.id);
  if (doc.error) return <ErrorState error={doc.error} onRetry={() => void doc.refetch()} />;
  if (inputs.error) return <ErrorState error={inputs.error} onRetry={() => void inputs.refetch()} />;
  if (!doc.data || !inputs.data) return <Loading label={t("loading")} />;
  return <Workbench volcano={volcano} entry={doc.data} inputs={inputs.data} canWrite={canWrite} reload={() => void doc.refetch()} />;
}

function problemText(t: FT, p: Problem, rule: string): string {
  const what = "n" in p ? t("problemInCondition", { n: p.n, problem: t(`problem_${p.key}`, { n: p.n }) }) : t(`problem_${p.key}`, { n: 0 });
  return `${rule}: ${what}`;
}

function Workbench({ volcano, entry, inputs, canWrite, reload }: { volcano: Place; entry: CriteriaEntry; inputs: CriteriaInputs; canWrite: boolean; reload: () => void }) {
  const t = useFT();
  const notify = useNotify();
  const saved = useMemo(() => entry.doc?.rules ?? [], [entry]);
  const savedItems = useMemo(() => saved.map((rule) => ({ rule, fresh: false })), [saved]);
  const [draft, setDraft] = useState<{ rule: Criterion; fresh: boolean }[] | null>(null);
  const items = draft ?? savedItems;
  const rules = items.map((x) => x.rule);
  const [sel, setSel] = useState(0);
  const [saving, setSaving] = useState(false);
  const [del, setDel] = useState(false);
  const state = useCriteriaState(volcano.id);
  const put = usePutCriteria();
  const unitOf = (kind: string) => inputs.kinds.find((k) => k.kind === kind)?.unit ?? "";
  const rule = rules[Math.min(sel, rules.length - 1)];
  const idx = Math.min(sel, rules.length - 1);
  const problemsOf = (r: Criterion, i: number) => ruleProblems(r, inputs.kinds, rules.filter((_, j) => j !== i).map((x) => x.id));
  const allProblems = rules.flatMap((r, i) => problemsOf(r, i).map((p) => problemText(t, p, r.display_name || r.id)));
  const ruleProblemsNow = rule ? problemsOf(rule, idx) : [];
  const liveOf = (id: string) => (draft ? undefined : state.data?.rules.find((s) => s.rule.id === id));
  const edit = (r: Criterion) => setDraft(items.map((x, i) => (i === idx ? { ...x, rule: r } : x)));
  const add = () => {
    const next = [...items, { rule: newRule(inputs.kinds, rules.map((r) => r.id), t("newRuleName", { n: rules.length + 1 })), fresh: true }];
    setDraft(next);
    setSel(next.length - 1);
  };
  const conflict = put.error instanceof ApiError && put.error.status === 409;
  const saveReason = !canWrite ? t("saveNoRight") : !draft ? t("saveNothing") : allProblems.length ? t("saveInvalid", { n: allProblems.length }) : undefined;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
        <span>{entry.version ? t("versionLine", { v: entry.version, who: entry.updated_by, when: shortInZone(entry.updated_at) }) : t("versionNone")}</span>
        {draft && <Badge tone="warn">{t("unsaved")}</Badge>}
        <span className="ms-auto flex flex-wrap gap-2">
          {draft && (
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              <Undo2 aria-hidden className="size-4" />
              {t("discard")}
            </Button>
          )}
          <Button size="sm" variant="primary" onClick={() => setSaving(true)} disabled={!!saveReason} disabledReason={saveReason}>
            <Save aria-hidden className="size-4" />
            {t("saveRules")}
          </Button>
        </span>
      </div>
      {draft && allProblems.length > 0 && (
        <ul className="rounded-lg border border-bad/40 bg-bad-soft px-3 py-2 text-xs text-bad" aria-label={t("problemsLabel")}>
          {allProblems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="grid items-start gap-3 xl:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <Panel id="fc-rule-list" title={t("rulesListTitle", { n: rules.length })} actions={<Button size="sm" onClick={add} disabled={rules.length >= 50} disabledReason={rules.length >= 50 ? t("maxRules") : undefined}><Plus aria-hidden className="size-4" />{t("newRule")}</Button>}>
            {rules.length === 0 ? (
              <p className="text-sm text-fg-muted">{t("noRulesBody")}</p>
            ) : (
              <ul className="flex flex-col gap-2" aria-label={t("rulesListLabel", { n: rules.length })}>
                {rules.map((r, i) => {
                  const live = liveOf(r.id);
                  return (
                    <li key={`${i}-${r.id}`}>
                      <RuleTile rule={r} states={live?.conditions} firing={live?.firing} incomplete={live?.incomplete} lastFiredAt={live?.last_fired_at} unitOf={unitOf} selected={i === idx} onSelect={() => setSel(i)} />
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
          <Panel id="fc-history" title={t("historyTitle")}>
            <History volcano={volcano.id} current={entry.version} canWrite={canWrite} dirty={!!draft} />
          </Panel>
        </div>
        {rule ? (
          <div className="flex min-w-0 flex-col gap-3">
            <div className="grid items-start gap-3 min-[110rem]:grid-cols-2">
              <Panel id="fc-rule-diagram" title={t("diagramTitle")} className="min-[110rem]:order-2">
                <RuleDiagram rule={rule} states={liveOf(rule.id)?.conditions} unitOf={unitOf} />
              </Panel>
              <Panel id="fc-rule-editor" title={t("editorTitle", { name: rule.display_name || rule.id })}>
                <RuleEditor
                  rule={rule}
                  onChange={edit}
                  inputs={inputs}
                  pairs={inputs.pairs}
                  idEditable={!!items[idx]?.fresh}
                  problems={ruleProblemsNow}
                  onDelete={() => setDel(true)}
                />
              </Panel>
            </div>
            <Panel id="fc-backtest" title={t("backtestTitle")}>
              <Backtest
                volcano={volcano.id}
                rule={cleanRule(rule, inputs.kinds)}
                unitOf={unitOf}
                blocked={ruleProblemsNow.length ? t("btBlocked", { n: ruleProblemsNow.length }) : undefined}
              />
            </Panel>
          </div>
        ) : (
          <EmptyState title={t("noRulesTitle")} description={t("noRulesBuild")} headingLevel={2} action={<Button variant="primary" onClick={add}><Plus aria-hidden className="size-4" />{t("newRule")}</Button>} />
        )}
      </div>
      <Dialog
        open={saving}
        title={t("saveTitle", { volcano: volcano.display_name })}
        description={t("saveBody", { n: rules.length, v: entry.version + 1 })}
        onClose={() => {
          setSaving(false);
          put.reset();
        }}
        footer={
          <>
            <Button onClick={() => setSaving(false)}>{t("cancel")}</Button>
            {conflict ? (
              <Button
                variant="primary"
                onClick={() => {
                  setSaving(false);
                  setDraft(null);
                  put.reset();
                  reload();
                }}
              >
                {t("reloadDiscard")}
              </Button>
            ) : (
              <Button form="fc-save-rules" type="submit" variant="primary" loading={put.isPending}>
                {t("saveRules")}
              </Button>
            )}
          </>
        }
      >
        <SaveForm
          onSave={(note) =>
            put.mutate(
              { volcano: volcano.id, version: entry.version, doc: { rules: rules.map((r) => cleanRule(r, inputs.kinds)) }, note },
              {
                onSuccess: (e) => {
                  notify({ type: "success", header: t("rulesSaved", { v: e.version }) });
                  setDraft(null);
                  setSaving(false);
                },
              },
            )
          }
        />
        {put.error ? <div className="mt-3">{conflict ? <p className="text-sm text-bad" role="alert">{t("saveConflict")}</p> : <ErrorState error={put.error} />}</div> : null}
      </Dialog>
      <ConfirmDialog
        open={del}
        title={t("deleteRuleTitle", { name: rule?.display_name ?? "" })}
        description={items[idx]?.fresh ? t("deleteRuleBody") : t("deleteRuleBodySaved")}
        confirmLabel={t("deleteRule")}
        onCancel={() => setDel(false)}
        onConfirm={() => {
          setDraft(items.filter((_, i) => i !== idx));
          setSel(Math.max(0, idx - 1));
          setDel(false);
        }}
      />
    </div>
  );
}

function SaveForm({ onSave }: { onSave: (note: string) => void }) {
  const t = useFT();
  const [note, setNote] = useState("");
  return (
    <form
      id="fc-save-rules"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(note.trim());
      }}
    >
      <Field label={t("saveNote")} hint={t("saveNoteHint")}>
        <Textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </form>
  );
}
