import { clsx } from "clsx";
import { useState } from "react";
import { Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { Badge, Button, ConfirmDialog, Container, Dialog, EmptyState, ErrorState, FormField, IconButton, Input, Select, Textarea, type Tone } from "@openkaldera/ui";
import { usePatchPlan } from "../api/client";
import type { Plan, Risk } from "../api/schemas";
import { RISK_STATUSES } from "../model/domain";
import { riskLevel, riskScore } from "../model/plans";
import { Avatar } from "../shared/bits";
import { usePT } from "../shared/text";
import { usePeople } from "../shared/usePlanner";

const LEVEL_TONE: Record<ReturnType<typeof riskLevel>, Tone> = { low: "ok", medium: "info", high: "warn", critical: "bad" };
const CELL: Record<ReturnType<typeof riskLevel>, string> = { low: "bg-ok-soft", medium: "bg-info-soft", high: "bg-warn-soft", critical: "bg-bad-soft" };

/** The risk register: a likelihood × impact matrix over the open risks, then each risk with its mitigation and owner. */
export function Risks({ plan, canEdit }: { plan: Plan; canEdit: boolean }) {
  const t = usePT();
  const patch = usePatchPlan();
  const [editing, setEditing] = useState<Risk | "new" | null>(null);
  const [removing, setRemoving] = useState<Risk | null>(null);
  const open = plan.risks.filter((r) => r.status !== "closed");
  const sorted = [...plan.risks].sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || riskScore(b) - riskScore(a));
  const save = (risks: Risk[], done: () => void) => patch.mutate({ id: plan.id, patch: { risks } }, { onSuccess: done });

  return (
    <div className="grid gap-5 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <Container title={t("riskMatrix")} description={t("riskMatrixHint")}>
        <table className="w-full table-fixed border-separate border-spacing-1 text-xs">
          <caption className="sr-only">{t("riskMatrixCaption", { count: open.length })}</caption>
          <thead>
            <tr>
              <th scope="col" className="w-8"><span className="sr-only">{t("likelihood")}</span></th>
              {[1, 2, 3, 4, 5].map((i) => (
                <th key={i} scope="col" className="font-medium text-fg-muted" aria-label={t("impactN", { n: i })}>
                  {i}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[5, 4, 3, 2, 1].map((l) => (
              <tr key={l}>
                <th scope="row" className="font-medium text-fg-muted" aria-label={t("likelihoodN", { n: l })}>
                  {l}
                </th>
                {[1, 2, 3, 4, 5].map((i) => {
                  const here = open.filter((r) => r.likelihood === l && r.impact === i);
                  return (
                    <td key={i} className={clsx("h-11 rounded-md text-center align-middle", CELL[riskLevel(l * i)])} title={here.map((r) => r.title).join("\n")}>
                      {here.length > 0 && <span className="inline-flex size-6 items-center justify-center rounded-full bg-surface text-xs font-semibold text-fg shadow-card">{here.length}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-2 flex justify-between text-xs text-fg-muted">
          <span>{t("likelihoodAxis")}</span>
          <span>{t("impactAxis")}</span>
        </div>
      </Container>
      <Container
        title={t("riskRegister")}
        description={t("riskCount", { count: plan.risks.length, open: open.length })}
        actions={canEdit && <Button size="sm" onClick={() => setEditing("new")}><Plus aria-hidden className="size-4" />{t("addRisk")}</Button>}
        flush
      >
        {sorted.length === 0 ? (
          <EmptyState icon={ShieldCheck} title={t("noRisksTitle")} description={t("noRisksBody")} />
        ) : (
          <ul className="divide-y divide-line">
            {sorted.map((r) => {
              const level = riskLevel(riskScore(r));
              return (
                <li key={r.id} className={clsx("flex gap-3 px-5 py-3", r.status === "closed" && "opacity-60")}>
                  <span className="flex w-14 shrink-0 flex-col items-center gap-1">
                    <span className="type-figure text-lg text-fg">{riskScore(r)}</span>
                    <Badge tone={LEVEL_TONE[level]}>{t(`riskLevel_${level}`)}</Badge>
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-fg">{r.title}</p>
                    <p className="text-xs text-fg-muted">{t("riskLI", { l: r.likelihood, i: r.impact })} · {t(`riskStatus_${r.status}`)}</p>
                    {r.mitigation && <p className="mt-1 text-sm text-fg-muted">{r.mitigation}</p>}
                  </div>
                  {r.owner && <Avatar email={r.owner} />}
                  {canEdit && (
                    <span className="flex shrink-0 items-start gap-1">
                      <IconButton variant="ghost" size="sm" icon={Pencil} label={t("editRisk", { title: r.title })} onClick={() => setEditing(r)} />
                      <IconButton variant="ghost" size="sm" icon={Trash2} label={t("removeRisk", { title: r.title })} onClick={() => setRemoving(r)} />
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Container>
      {editing && (
        <RiskDialog
          risk={editing === "new" ? null : editing}
          team={plan.team.map((m) => m.email)}
          busy={patch.isPending}
          error={patch.error}
          onClose={() => setEditing(null)}
          onSave={(r) => save(editing === "new" ? [...plan.risks, r] : plan.risks.map((x) => (x.id === r.id ? r : x)), () => setEditing(null))}
        />
      )}
      <ConfirmDialog
        open={!!removing}
        title={t("removeRiskTitle", { title: removing?.title ?? "" })}
        confirmLabel={t("delete")}
        busy={patch.isPending}
        error={patch.error}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && save(plan.risks.filter((x) => x.id !== removing.id), () => setRemoving(null))}
      />
    </div>
  );
}

function RiskDialog({ risk, team, busy, error, onClose, onSave }: { risk: Risk | null; team: string[]; busy: boolean; error: Error | null; onClose: () => void; onSave: (r: Risk) => void }) {
  const t = usePT();
  const people = usePeople();
  const [r, setR] = useState<Risk>(risk ?? { id: "", title: "", likelihood: 3, impact: 3, mitigation: "", owner: "", status: "open" });
  const [tried, setTried] = useState(false);
  const scale = [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: t(`scale_${n}` as "scale_1") }));
  const owners = [...new Set([...team, ...people.list.map((p) => p.email)])];
  return (
    <Dialog
      open
      title={risk ? t("editRiskTitle") : t("addRisk")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" loading={busy} onClick={() => (setTried(true), r.title.trim() && onSave({ ...r, title: r.title.trim() }))}>{t("save")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <FormField label={t("riskTitle")} errorText={tried && !r.title.trim() ? t("errTitle") : null} stretch>
          <Input value={r.title} onChange={(e) => setR({ ...r, title: e.target.value })} maxLength={300} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label={t("likelihood")} stretch>
            <Select value={String(r.likelihood)} onChange={(e) => setR({ ...r, likelihood: Number(e.target.value) })} options={scale} />
          </FormField>
          <FormField label={t("impact")} stretch>
            <Select value={String(r.impact)} onChange={(e) => setR({ ...r, impact: Number(e.target.value) })} options={scale} />
          </FormField>
          <FormField label={t("fieldStatus")} stretch>
            <Select value={r.status} onChange={(e) => setR({ ...r, status: e.target.value as Risk["status"] })} options={RISK_STATUSES.map((s) => ({ value: s, label: t(`riskStatus_${s}`) }))} />
          </FormField>
        </div>
        <p className="text-sm text-fg-muted">{t("riskScoreIs", { score: riskScore(r), level: t(`riskLevel_${riskLevel(riskScore(r))}`) })}</p>
        <FormField label={t("mitigation")} stretch>
          <Textarea value={r.mitigation} onChange={(e) => setR({ ...r, mitigation: e.target.value })} rows={3} maxLength={2000} />
        </FormField>
        <FormField label={t("riskOwner")} stretch>
          <Select value={r.owner} onChange={(e) => setR({ ...r, owner: e.target.value })} options={[{ value: "", label: t("noOwner") }, ...owners.map((e) => ({ value: e, label: people.nameOf(e) }))]} />
        </FormField>
        {error && <ErrorState error={error} />}
      </div>
    </Dialog>
  );
}
