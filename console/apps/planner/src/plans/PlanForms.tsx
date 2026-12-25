import { clsx } from "clsx";
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { useAppNavigate, useNotify } from "@openkaldera/app-sdk";
import { Button, Dialog, ErrorState, FormField, IconButton, Input, Select, Textarea } from "@openkaldera/ui";
import { useCreatePlan, usePatchPlan, useTemplates } from "../api/client";
import type { Plan, TeamMember } from "../api/schemas";
import { addDays, daysBetween } from "../model/dates";
import { PLAN_KINDS, TEAM_ROLES, type PlanKind } from "../model/domain";
import { ChipSelect } from "../shared/ChipSelect";
import { PersonLabel } from "../shared/bits";
import { usePT } from "../shared/text";
import { useMe, usePeople, useStations, useToday } from "../shared/usePlanner";

/** A new plan, blank or from a template that brings its tasks, dependencies, equipment and risks. */
export function NewPlanDialog({ onClose, initialTemplate = "" }: { onClose: () => void; initialTemplate?: string }) {
  const t = usePT();
  const todayDay = useToday();
  const templates = useTemplates();
  const stations = useStations();
  const create = useCreatePlan();
  const notify = useNotify();
  const navigate = useAppNavigate();
  const [template, setTemplate] = useState(initialTemplate);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<PlanKind>("gnss");
  const [start, setStart] = useState(addDays(todayDay, 14));
  const [end, setEnd] = useState(addDays(todayDay, 21));
  const [targets, setTargets] = useState<string[]>([]);
  const [tried, setTried] = useState(false);
  const tpl = templates.data?.find((x) => x.id === template);
  const pick = (id: string) => {
    setTemplate(id);
    const x = templates.data?.find((y) => y.id === id);
    if (x) {
      setKind(x.kind);
      setEnd(addDays(start, x.duration_days));
      if (!title) setTitle(x.title);
    }
  };
  const errors = { title: !title.trim() ? t("errTitle") : null, end: !start || !end ? t("errDates") : end < start ? t("errEndBeforeStart") : null };
  const submit = () => {
    setTried(true);
    if (errors.title || errors.end) return;
    create.mutate(
      { title: title.trim(), kind, start, end, stations: targets, ...(template ? { template_id: template } : {}) },
      {
        onSuccess: (p) => {
          notify({ type: "success", header: t("planCreated", { title: p.title }) });
          navigate(`plans/${encodeURIComponent(p.id)}`);
        },
      },
    );
  };
  return (
    <Dialog
      open
      title={t("newPlanTitle")}
      description={t("newPlanBody")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" loading={create.isPending} onClick={submit}>{t("createPlan")}</Button>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex flex-col gap-4"
      >
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-fg">{t("startFrom")}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {[{ id: "", title: t("blankPlan"), description: t("blankPlanBody"), tasks: 0 }, ...(templates.data ?? []).map((x) => ({ id: x.id, title: x.title, description: x.description, tasks: x.tasks.length }))].map((x) => (
              <label key={x.id || "blank"} className={clsx("flex cursor-pointer gap-3 rounded-lg border p-3 text-sm", template === x.id ? "border-accent bg-accent-soft/60" : "border-line hover:bg-surface-2/60")}>
                <input type="radio" name="template" className="mt-0.5 accent-accent" checked={template === x.id} onChange={() => pick(x.id)} />
                <span className="min-w-0">
                  <span className="block font-medium text-fg">{x.title}</span>
                  <span className="line-clamp-2 text-xs text-fg-muted">{x.description}</span>
                  {x.tasks > 0 && <span className="mt-1 block text-xs text-fg-subtle">{t("templateTasks", { count: x.tasks })}</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <FormField label={t("fieldTitle")} errorText={tried ? errors.title : null} stretch>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label={t("fieldKind")} stretch>
            <Select value={kind} onChange={(e) => setKind(e.target.value as PlanKind)} options={PLAN_KINDS.map((k) => ({ value: k, label: t(`planKind_${k}`) }))} />
          </FormField>
          <FormField label={t("fieldStart")} stretch>
            <Input type="date" value={start} onChange={(e) => {
              const d = e.target.value;
              if (d && start && end) setEnd(addDays(d, Math.max(0, daysBetween(start, end))));
              setStart(d);
            }} />
          </FormField>
          <FormField label={t("fieldEnd")} errorText={tried ? errors.end : null} stretch>
            <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </FormField>
        </div>
        <ChipSelect label={t("targetStations")} addLabel={t("addStation")} value={targets} onChange={setTargets} options={stations.codes.map((c) => ({ value: c, label: stations.label(c) }))} />
        {tpl && <p className="text-xs text-fg-muted">{t("templateNote", { count: tpl.tasks.length, equipment: tpl.equipment.length, risks: tpl.risks.length })}</p>}
        {create.isError && <ErrorState error={create.error} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

export function EditPlanDialog({ plan, onClose }: { plan: Plan; onClose: () => void }) {
  const t = usePT();
  const me = useMe();
  const people = usePeople();
  const stations = useStations();
  const patch = usePatchPlan();
  const notify = useNotify();
  const [title, setTitle] = useState(plan.title);
  const [kind, setKind] = useState<PlanKind>(plan.kind);
  const [start, setStart] = useState(plan.start);
  const [end, setEnd] = useState(plan.end);
  const [objectives, setObjectives] = useState(plan.objectives);
  const [logistics, setLogistics] = useState(plan.logistics);
  const [team, setTeam] = useState<TeamMember[]>(plan.team.length ? plan.team : [{ email: me, role: "lead" }]);
  const [targets, setTargets] = useState(plan.stations);
  const [tried, setTried] = useState(false);
  const errors = { title: !title.trim() ? t("errTitle") : null, end: !start || !end ? t("errDates") : end < start ? t("errEndBeforeStart") : null, team: new Set(team.map((m) => m.email)).size !== team.length ? t("errTeamTwice") : null };
  const valid = !errors.title && !errors.end && !errors.team;
  const submit = () => {
    setTried(true);
    if (!valid) return;
    patch.mutate(
      { id: plan.id, patch: { title: title.trim(), kind, start, end, objectives, logistics, team, stations: targets } },
      {
        onSuccess: () => {
          notify({ type: "success", header: t("planSaved") });
          onClose();
        },
      },
    );
  };
  const free = people.list.filter((p) => !team.some((m) => m.email === p.email));
  return (
    <Dialog
      open
      title={t("editPlanTitle")}
      description={plan.baseline_end ? t("editPlanBaseline") : undefined}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" loading={patch.isPending} onClick={submit}>{t("save")}</Button>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex flex-col gap-4"
      >
        <FormField label={t("fieldTitle")} errorText={tried ? errors.title : null} stretch>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label={t("fieldKind")} stretch>
            <Select value={kind} onChange={(e) => setKind(e.target.value as PlanKind)} options={PLAN_KINDS.map((k) => ({ value: k, label: t(`planKind_${k}`) }))} />
          </FormField>
          <FormField label={t("fieldStart")} stretch>
            <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </FormField>
          <FormField label={t("fieldEnd")} errorText={tried ? errors.end : null} stretch>
            <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </FormField>
        </div>
        <FormField label={t("objectives")} stretch>
          <Textarea value={objectives} onChange={(e) => setObjectives(e.target.value)} rows={3} />
        </FormField>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-fg">{t("team")}</legend>
          {team.map((m, i) => (
            <div key={m.email} className="flex items-center gap-2">
              <span className="flex min-w-0 flex-1 text-sm text-fg"><PersonLabel email={m.email} /></span>
              <Select width="auto" aria-label={t("roleOf", { name: people.nameOf(m.email) })} value={m.role} onChange={(e) => setTeam(team.map((x, j) => (j === i ? { ...x, role: e.target.value as TeamMember["role"] } : x)))} options={TEAM_ROLES.map((r) => ({ value: r, label: t(`role_${r}`) }))} />
              <IconButton variant="ghost" size="sm" icon={X} label={t("removeItem", { item: people.nameOf(m.email) })} onClick={() => setTeam(team.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Plus aria-hidden className="size-4 text-fg-subtle" />
            <Select aria-label={t("addMember")} value="" placeholder={t("addMember")} disabled={free.length === 0} options={free.map((p) => ({ value: p.email, label: `${p.display_name} · ${p.team || p.title}` }))} onChange={(e) => e.target.value && setTeam([...team, { email: e.target.value, role: "surveyor" }])} />
          </div>
          {tried && errors.team && <p role="alert" className="text-xs font-medium text-bad">{errors.team}</p>}
        </fieldset>
        <ChipSelect label={t("targetStations")} addLabel={t("addStation")} value={targets} onChange={setTargets} options={stations.codes.map((c) => ({ value: c, label: stations.label(c) }))} />
        <FormField label={t("logistics")} stretch>
          <Textarea value={logistics} onChange={(e) => setLogistics(e.target.value)} rows={3} />
        </FormField>
        {patch.isError && <ErrorState error={patch.error} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
