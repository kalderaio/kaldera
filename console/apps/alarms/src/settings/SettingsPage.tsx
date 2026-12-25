import { useState } from "react";
import { clsx } from "clsx";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { formatRelative } from "@openkaldera/app-sdk";
import { Button, Checkbox, ConfirmDialog, ErrorState, Field, IconButton, Input, Loading, Select, Textarea, Toggle, useNow } from "@openkaldera/ui";
import { useDeleteRule, useDeleteTeam, useRules, useSaveRule, useSaveTeam, useSummary, useTeams, type RuleInput, type TeamInput } from "../api/client";
import { PAGE_CHANNELS, SEVERITIES, SHIFT_HOURS, SOURCES, SUBJECT_KINDS, TARGETS, type Level, type Rule, type Severity, type Team } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { AlarmsFrame, useAlarmPermissions, useAT, type AT } from "../shared/frame";
import { fmtDuration, kindLabel, Person, SEV, sourceLabel, targetLabel } from "../shared/ui";

export function SettingsPage() {
  const t = useAT();
  return (
    <AlarmsFrame title={t("settingsTitle")} description={t("settingsDescription")} need="alarms.rota.read">
      <div className="flex flex-col gap-8">
        <Teams />
        <Rules />
        <Sources />
      </div>
    </AlarmsFrame>
  );
}

const CHANNEL_KEY = { email: "chEmail", sms: "chSms", telegram: "chTelegram" } as const;

function Teams() {
  const t = useAT();
  const perms = useAlarmPermissions();
  const q = useTeams();
  const del = useDeleteTeam();
  const [edit, setEdit] = useState<Team | "new" | null>(null);
  const [removing, setRemoving] = useState<Team | null>(null);
  const can = perms.can("alarms.settings.update");
  return (
    <section aria-labelledby="st-teams" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="st-teams" className="type-heading text-fg">{t("teamsTitle")}</h2>
        {can && <Button size="sm" onClick={() => setEdit("new")}><Plus aria-hidden className="size-4" />{t("newTeam")}</Button>}
      </div>
      {q.error ? <ErrorState error={q.error} /> : !q.data ? <Loading label={t("loading")} /> : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {q.data.map((tm) => (
            <li key={tm.id} className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="type-subheading text-fg">{tm.display_name}</h3>
                  {tm.description && <p className="text-xs text-fg-muted">{tm.description}</p>}
                </div>
                {can && (
                  <div className="flex shrink-0">
                    <IconButton label={t("editTeam", { team: tm.display_name })} icon={Pencil} onClick={() => setEdit(tm)} />
                    <IconButton label={t("deleteTeam", { team: tm.display_name })} icon={Trash2} onClick={() => setRemoving(tm)} />
                  </div>
                )}
              </div>
              <ul aria-label={t("membersLabel")} className="flex flex-wrap gap-x-4 gap-y-2">
                {tm.members.map((m) => (
                  <li key={m.email} className="flex items-center gap-1">
                    <Person email={m.email} name={m.display_name} size="sm" />
                    {m.email === tm.head && <span className="text-xs text-fg-muted">({t("targetHead")})</span>}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-fg-muted">{t("shiftsOf", { n: tm.rotation.shift_hours })} · {tm.channels.map((c) => t(CHANNEL_KEY[c as keyof typeof CHANNEL_KEY] ?? "chEmail")).join(", ")}</p>
              <MiniLadder t={t} levels={tm.escalation} />
            </li>
          ))}
        </ul>
      )}
      {edit && <TeamDialog team={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog
        open={removing !== null}
        title={t("deleteTeamTitle")}
        description={removing ? t("deleteTeamBody", { team: removing.display_name }) : ""}
        confirmLabel={t("delete")}
        tone="destructive"
        onCancel={() => { del.reset(); setRemoving(null); }}
        onConfirm={() => removing && del.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
        busy={del.isPending}
        error={del.error}
      />
    </section>
  );
}

/** A team's escalation as a row of steps with the wait before each. */
function MiniLadder({ t, levels }: { t: AT; levels: Level[] }) {
  return (
    <ol aria-label={t("escalationLabel")} className="flex flex-wrap items-center gap-1 text-xs">
      {levels.map((l, i) => (
        <li key={i} className="flex items-center gap-1">
          {i > 0 && <span aria-hidden className="text-fg-subtle">→</span>}
          <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-fg">
            <span className="font-semibold">{i + 1}</span> {targetLabel(t, l.target)} · {l.after_minutes === 0 ? t("rungAtOnce") : fmtDuration(t, l.after_minutes * 60_000)}
          </span>
        </li>
      ))}
    </ol>
  );
}

const localInput = (iso: string) => {
  const ms = Date.parse(iso);
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

function TeamDialog({ team, onClose }: { team: Team | null; onClose: () => void }) {
  const t = useAT();
  const save = useSaveTeam();
  const [name, setName] = useState(team?.display_name ?? "");
  const [description, setDescription] = useState(team?.description ?? "");
  const [members, setMembers] = useState((team?.rotation.order ?? []).map((e) => `${e}, ${team?.members.find((m) => m.email === e)?.display_name ?? ""}`).concat((team?.members ?? []).filter((m) => !team?.rotation.order.includes(m.email)).map((m) => `${m.email}, ${m.display_name}`)).join("\n"));
  const [head, setHead] = useState(team?.head ?? "");
  const [shift, setShift] = useState(String(team?.rotation.shift_hours ?? 12));
  const [anchor, setAnchor] = useState(localInput(team?.rotation.anchor ?? new Date(new Date().setHours(0, 0, 0, 0)).toISOString()));
  const [levels, setLevels] = useState<Level[]>(team?.escalation ?? [{ after_minutes: 0, target: "primary" }, { after_minutes: 10, target: "secondary" }, { after_minutes: 20, target: "head" }]);
  const [channels, setChannels] = useState<string[]>(team?.channels ?? ["email", "sms"]);
  const parsed = members.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const [email = "", ...rest] = l.split(",");
    return { email: email.trim(), display_name: rest.join(",").trim() || email.trim().split("@")[0]! };
  });
  const headOpts = [{ value: "", label: t("chooseHead") }, ...parsed.map((m) => ({ value: m.email, label: m.display_name }))];
  const body: TeamInput = {
    display_name: name.trim(), description: description.trim(), members: parsed, head,
    rotation: { anchor: new Date(anchor).toISOString(), shift_hours: Number(shift), order: parsed.map((m) => m.email) },
    escalation: levels, channels,
  };
  return (
    <FormDialog
      open
      title={team ? t("editTeam", { team: team.display_name }) : t("newTeam")}
      submitLabel={t("save")}
      pending={save.isPending}
      error={save.error}
      disabled={!name.trim() || parsed.length === 0 || !head}
      onClose={onClose}
      onSubmit={() => save.mutate({ id: team?.id, body }, { onSuccess: onClose })}
    >
      <Field label={t("fieldTeamName")}><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
      <Field label={t("fieldDescription")}><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
      <Field label={t("fieldMembers")} hint={t("fieldMembersHint")}><Textarea value={members} onChange={(e) => setMembers(e.target.value)} rows={4} /></Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t("targetHead")}><Select value={head} onChange={(e) => setHead(e.target.value)} options={headOpts} /></Field>
        <Field label={t("fieldShiftHours")}><Select value={shift} onChange={(e) => setShift(e.target.value)} options={SHIFT_HOURS.map((h) => ({ value: String(h), label: t("hoursShort", { n: h }) }))} /></Field>
        <Field label={t("fieldAnchor")}><Input type="datetime-local" value={anchor} onChange={(e) => setAnchor(e.target.value)} /></Field>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-xs font-medium text-fg">{t("escalationLabel")}</legend>
        {levels.map((l, i) => (
          <div key={i} className="flex items-end gap-2">
            <span className="pb-2 text-sm font-semibold text-fg-muted">{i + 1}</span>
            <Field label={t("fieldAfterMinutes")}>
              <Input type="number" min={0} step={0.25} value={l.after_minutes} onChange={(e) => setLevels(levels.map((x, j) => (j === i ? { ...x, after_minutes: Number(e.target.value) } : x)))} />
            </Field>
            <Field label={t("fieldTarget")}>
              <Select value={l.target} onChange={(e) => setLevels(levels.map((x, j) => (j === i ? { ...x, target: e.target.value as Level["target"] } : x)))} options={TARGETS.map((x) => ({ value: x, label: targetLabel(t, x) }))} />
            </Field>
            <IconButton label={t("removeLevel", { n: i + 1 })} icon={X} disabled={levels.length === 1} onClick={() => setLevels(levels.filter((_, j) => j !== i))} />
          </div>
        ))}
        {levels.length < 6 && (
          <Button size="sm" variant="ghost" onClick={() => setLevels([...levels, { after_minutes: (levels.at(-1)?.after_minutes ?? 0) + 10, target: "head" }])}>
            <Plus aria-hidden className="size-4" />{t("addLevel")}
          </Button>
        )}
      </fieldset>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-1 text-xs font-medium text-fg">{t("fieldChannels")}</legend>
        {PAGE_CHANNELS.map((c) => (
          <Checkbox key={c} checked={channels.includes(c)} onChange={(v) => setChannels(v ? [...channels, c] : channels.filter((x) => x !== c))}>{t(CHANNEL_KEY[c])}</Checkbox>
        ))}
      </fieldset>
    </FormDialog>
  );
}

function Rules() {
  const t = useAT();
  const perms = useAlarmPermissions();
  const q = useRules();
  const teams = useTeams();
  const del = useDeleteRule();
  const [edit, setEdit] = useState<Rule | "new" | null>(null);
  const can = perms.can("alarms.settings.update");
  const teamName = (id: string) => teams.data?.find((x) => x.id === id)?.display_name ?? id;
  return (
    <section aria-labelledby="st-rules" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="st-rules" className="type-heading text-fg">{t("rulesTitle")}</h2>
          <p className="text-xs text-fg-muted">{t("rulesBody")}</p>
        </div>
        {can && <Button size="sm" onClick={() => setEdit("new")}><Plus aria-hidden className="size-4" />{t("newRule")}</Button>}
      </div>
      {q.error ? <ErrorState error={q.error} /> : !q.data ? <Loading label={t("loading")} /> : (
        <ol className="flex flex-col gap-2">
          {q.data.map((r) => (
            <li key={r.id} className={clsx("flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface p-3", !r.enabled && "opacity-60")}>
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs font-semibold text-fg">{r.order}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-fg">{r.display_name}{!r.enabled && ` · ${t("disabled")}`}</p>
                <p className="text-xs text-fg-muted">
                  {[
                    r.sources.length ? r.sources.map((s) => sourceLabel(t, s)).join(", ") : t("anySource"),
                    r.subject_kinds.length ? r.subject_kinds.map((k) => kindLabel(t, k)).join(", ") : null,
                    r.subject_ids.length ? r.subject_ids.join(", ") : null,
                    t("fromSeverity", { sev: `${SEV[r.min_severity].short} ${t(SEV[r.min_severity].key)}` }),
                  ].filter(Boolean).join(" · ")}
                </p>
              </div>
              <span className="text-sm text-fg">→ {teamName(r.team_id)}</span>
              <span className={clsx("rounded-md px-1.5 py-0.5 text-xs", r.notify ? "bg-accent-soft text-accent" : "bg-surface-2 text-fg-muted")}>{r.notify ? t("pages") : t("boardOnly")}</span>
              {can && (
                <span className="flex">
                  <IconButton label={t("editRule", { rule: r.display_name })} icon={Pencil} onClick={() => setEdit(r)} />
                  <IconButton label={t("deleteRule", { rule: r.display_name })} icon={Trash2} onClick={() => del.mutate(r.id)} />
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {edit && <RuleDialog rule={edit === "new" ? null : edit} teams={teams.data ?? []} onClose={() => setEdit(null)} />}
    </section>
  );
}

function RuleDialog({ rule, teams, onClose }: { rule: Rule | null; teams: Team[]; onClose: () => void }) {
  const t = useAT();
  const save = useSaveRule();
  const [f, setF] = useState<RuleInput>(
    rule ?? { display_name: "", order: 50, sources: [], subject_kinds: [], subject_ids: [], min_severity: "medium", team_id: teams[0]?.id ?? "", notify: true, enabled: true },
  );
  const [ids, setIds] = useState((rule?.subject_ids ?? []).join(", "));
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
  const body = { ...f, display_name: f.display_name.trim(), subject_ids: ids.split(",").map((s) => s.trim()).filter(Boolean) };
  return (
    <FormDialog
      open
      title={rule ? t("editRule", { rule: rule.display_name }) : t("newRule")}
      description={t("ruleDialogBody")}
      submitLabel={t("save")}
      pending={save.isPending}
      error={save.error}
      disabled={!body.display_name || !f.team_id}
      onClose={onClose}
      onSubmit={() => save.mutate({ id: rule?.id, body }, { onSuccess: onClose })}
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
        <Field label={t("fieldRuleName")}><Input value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} maxLength={120} /></Field>
        <Field label={t("fieldOrder")}><Input type="number" min={0} max={10000} value={f.order} onChange={(e) => setF({ ...f, order: Number(e.target.value) })} /></Field>
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
        <legend className="mb-1 text-xs font-medium text-fg">{t("fieldSources")}</legend>
        {SOURCES.map((s) => <Checkbox key={s} checked={f.sources.includes(s)} onChange={(v) => setF({ ...f, sources: toggle(f.sources, s, v) })}>{sourceLabel(t, s)}</Checkbox>)}
      </fieldset>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
        <legend className="mb-1 text-xs font-medium text-fg">{t("fieldKinds")}</legend>
        {SUBJECT_KINDS.map((k) => <Checkbox key={k} checked={f.subject_kinds.includes(k)} onChange={(v) => setF({ ...f, subject_kinds: toggle(f.subject_kinds, k, v) })}>{kindLabel(t, k)}</Checkbox>)}
      </fieldset>
      <Field label={t("fieldSubjectIds")} hint={t("fieldSubjectIdsHint")}><Input value={ids} onChange={(e) => setIds(e.target.value)} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("fieldMinSeverity")}>
          <Select value={f.min_severity} onChange={(e) => setF({ ...f, min_severity: e.target.value as Severity })} options={SEVERITIES.map((k) => ({ value: k, label: `${SEV[k].short} ${t(SEV[k].key)}` }))} />
        </Field>
        <Field label={t("fieldTeam")}><Select value={f.team_id} onChange={(e) => setF({ ...f, team_id: e.target.value })} options={teams.map((x) => ({ value: x.id, label: x.display_name }))} /></Field>
      </div>
      <Toggle checked={f.notify} onChange={(v) => setF({ ...f, notify: v })}>{t("fieldNotify")}</Toggle>
      <Toggle checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })}>{t("fieldEnabled")}</Toggle>
    </FormDialog>
  );
}

const MODE_KEY = { poll: "modePoll", kafka: "modeKafka", push: "modePush" } as const;

function Sources() {
  const t = useAT();
  const q = useSummary();
  const now = useNow(10_000);
  return (
    <section aria-labelledby="st-sources" className="flex flex-col gap-3">
      <div>
        <h2 id="st-sources" className="type-heading text-fg">{t("sourcesTitle")}</h2>
        <p className="text-xs text-fg-muted">{t("sourcesBody")}</p>
      </div>
      {!q.data ? <Loading label={t("loading")} /> : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {q.data.sources.map((s) => {
            const ok = !s.error_at || (s.last_ok && s.last_ok > s.error_at);
            return (
              <li key={s.source} className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-fg">{sourceLabel(t, s.source)}</span>
                  <span className={clsx("inline-flex items-center gap-1 text-xs font-medium", ok ? "text-ok" : "text-bad")}>
                    <span aria-hidden className={clsx("size-2 rounded-full", ok ? "bg-ok" : "bg-bad")} />
                    {ok ? t("sourceOk") : t("sourceFailing")}
                  </span>
                </div>
                <span className="text-xs text-fg-muted">{t(MODE_KEY[s.mode as keyof typeof MODE_KEY] ?? "modePoll")}{s.last_ok && ` · ${t("lastOk", { when: formatRelative(s.last_ok, now) })}`}</span>
                {!ok && s.last_error && <span className="break-words text-xs text-bad">{s.last_error}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
