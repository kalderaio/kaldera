import { clsx } from "clsx";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { CalendarOff, Plus, Trash2, Users } from "lucide-react";
import { useCurrentApp, useNotify } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, Container, Dialog, EmptyState, ErrorState, FormField, IconButton, Input, Loading, Select } from "@openkaldera/ui";
import { useAddAbsence, useDeleteAbsence, useTasks } from "../api/client";
import type { Absence, Person } from "../api/schemas";
import { addDays, daysBetween, maxDay, minDay, weekStart } from "../model/dates";
import { ABSENCE_KINDS, type AbsenceKind } from "../model/domain";
import { absenceOn, loadLevel, loadRatio, workload, type WeekLoad } from "../model/workload";
import { Avatar } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { useParam } from "../shared/useParam";
import { fmt, usePT } from "../shared/text";
import { usePeople, usePermissionsFor, useToday } from "../shared/usePlanner";

const WEEKS = 6;
const LEVEL_CELL = { free: "bg-surface-2 text-fg-muted", ok: "bg-ok-soft text-ok", full: "bg-warn-soft text-warn", over: "bg-bad-soft text-bad" } as const;
const ABSENCE_BAR: Record<AbsenceKind, string> = { leave: "bg-warn/60", field: "bg-accent/70", training: "bg-info/60", sick: "bg-bad/60" };

export function TeamPage() {
  const t = usePT();
  const [team, setTeam] = useParam("team");
  const people = usePeople();
  const tasks = useTasks();
  const perms = usePermissionsFor();
  const [adding, setAdding] = useState(false);
  const q = people.query;
  const teams = [...new Set(people.list.map((p) => p.team).filter(Boolean))].sort();
  return (
    <PlannerPage
      title={t("teamTitle")}
      description={t("teamDescription")}
      toolbar={teams.length > 1 && <Select width="auto" aria-label={t("filterTeam")} value={team} onChange={(e) => setTeam(e.target.value)} options={[{ value: "", label: t("allTeams") }, ...teams.map((x) => ({ value: x, label: x }))]} />}
      actions={
        <Button size="sm" variant="primary" onClick={() => setAdding(true)} disabled={!perms.can("planner.people.update")} disabledReason={perms.reason("planner.people.update")}>
          <CalendarOff aria-hidden className="size-4" />
          {t("addAbsence")}
        </Button>
      }
    >
      {q.isPending || tasks.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : tasks.isError ? <ErrorState error={tasks.error} onRetry={() => tasks.refetch()} /> : people.list.length === 0 ? <EmptyState headingLevel={2} icon={Users} title={t("noPeopleTitle")} description={t("noPeopleBody")} /> : <Team people={people.list} team={team} />}
      {adding && <AbsenceDialog onClose={() => setAdding(false)} />}
    </PlannerPage>
  );
}

function Team({ people, team }: { people: Person[]; team: string }) {
  const t = usePT();
  const todayDay = useToday();
  const tasks = useTasks();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const shown = people.filter((p) => (!team || p.team === team) && p.capacity_hours > 0);
  const loads = useMemo(() => workload(people, tasks.data ?? [], todayDay, WEEKS), [people, tasks.data, todayDay]);
  const thisWeek = shown.map((p) => loads.get(p.email)![0]!);
  const over = shown.filter((_, i) => loadLevel(thisWeek[i]!) === "over").length;
  const away = shown.filter((p) => absenceOn(p, todayDay) && absenceOn(p, todayDay)!.kind !== "field").length;
  const weeks = loads.get(shown[0]?.email ?? "")?.map((w) => w.week) ?? [];
  const totalHours = thisWeek.reduce((n, w) => n + w.hours, 0);
  const totalCap = thisWeek.reduce((n, w) => n + w.capacity, 0);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-fg-muted">{t("teamSummary", { hours: fmt.hours(totalHours), capacity: fmt.hours(totalCap), over, away })}</p>
      <Container title={t("workloadTitle")} description={t("workloadDescription")} flush>
        <div className="overflow-x-auto [scrollbar-width:thin]">
          <table className="w-full min-w-[46rem] table-fixed text-sm">
            <caption className="sr-only">{t("workloadCaption", { weeks: WEEKS })}</caption>
            <thead>
              <tr className="border-b border-line text-xs text-fg-muted">
                <th scope="col" className="w-56 px-4 py-1.5 text-start font-medium">{t("person")}</th>
                {weeks.map((w, i) => (
                  <th key={w} scope="col" className="px-0.5 py-1.5 text-center font-medium">{i === 0 ? t("thisWeek") : t("weekOfShort", { date: fmt.day(w) })}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((p) => (
                <tr key={p.email}>
                  <th scope="row" className="px-4 py-0.5 text-start font-normal">
                    <Link to={`${base}/tasks?assignee=${encodeURIComponent(p.email)}&status=todo&status=in_progress&status=blocked`} className="flex items-center gap-2 hover:underline">
                      <Avatar email={p.email} size="xs" />
                      <span className="min-w-0 leading-4">
                        <span className="block truncate text-fg">{p.display_name}</span>
                        <span className="block truncate text-xs text-fg-muted">{p.team}</span>
                      </span>
                    </Link>
                  </th>
                  {loads.get(p.email)!.map((w) => (
                    <td key={w.week} className="px-0.5 py-0.5">
                      <LoadCell w={w} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul aria-hidden className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-1.5 text-xs text-fg-muted">
          {(["free", "ok", "full", "over"] as const).map((l) => (
            <li key={l} className="inline-flex items-center gap-1.5">
              <span className={clsx("size-2.5 rounded-sm", LEVEL_CELL[l].split(" ")[0])} />
              {t(`loadLegend_${l}`)}
            </li>
          ))}
        </ul>
      </Container>
      <Availability people={shown} todayDay={todayDay} />
    </div>
  );
}

function LoadCell({ w }: { w: WeekLoad }) {
  const t = usePT();
  const level = loadLevel(w);
  const label = t("loadCell", { hours: fmt.hours(w.hours), capacity: fmt.hours(w.capacity), tasks: w.tasks, away: w.away });
  return (
    <span title={label} className={clsx("flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded px-1 text-xs tabular-nums", LEVEL_CELL[level])}>
      <span aria-hidden className="font-semibold">{w.hours === 0 ? "—" : w.capacity > 0 ? fmt.pct(loadRatio(w)) : t("noCapacity")}</span>
      <span aria-hidden>{t("hoursOf", { hours: fmt.hours(w.hours), capacity: fmt.hours(w.capacity) })}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Who is away, as bars over the coming weeks. */
function Availability({ people, todayDay }: { people: Person[]; todayDay: string }) {
  const t = usePT();
  const perms = usePermissionsFor();
  const del = useDeleteAbsence();
  const [removing, setRemoving] = useState<{ person: Person; absence: Absence } | null>(null);
  const from = weekStart(todayDay);
  const to = addDays(from, WEEKS * 7 - 1);
  const total = WEEKS * 7;
  const withAbsences = people.filter((p) => p.absences.some((a) => a.to >= from && a.from <= to));
  return (
    <Container title={t("availabilityTitle")} description={t("availabilityDescription", { weeks: WEEKS })}>
      {withAbsences.length === 0 ? (
        <EmptyState icon={CalendarOff} tone="ok" title={t("everyoneAvailable")} description={t("everyoneAvailableBody")} />
      ) : (
        <ul className="flex flex-col gap-1.5">
          {withAbsences.map((p) => (
            <li key={p.email} className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
              <span className="flex min-w-0 items-center gap-2 text-sm">
                <Avatar email={p.email} size="xs" />
                <span className="truncate text-fg">{p.display_name}</span>
              </span>
              <div className="relative h-7 rounded-md bg-surface-2">
                <span aria-hidden className="absolute inset-y-0 w-0.5 bg-bad" style={{ left: `${(daysBetween(from, todayDay) / total) * 100}%` }} />
                {p.absences
                  .filter((a) => a.to >= from && a.from <= to)
                  .map((a) => {
                    const s = daysBetween(from, maxDay(a.from, from));
                    const e = daysBetween(from, minDay(a.to, to)) + 1;
                    const text = t("absenceLabel", { kind: t(`absence_${a.kind}`), from: fmt.day(a.from), to: fmt.day(a.to), note: a.note });
                    return (
                      <span key={a.id} className={clsx("absolute inset-y-0.5 flex items-center gap-1 overflow-hidden rounded px-1.5 text-xs font-medium text-fg", ABSENCE_BAR[a.kind])} style={{ left: `${(s / total) * 100}%`, width: `${((e - s) / total) * 100}%` }} title={text}>
                        <span className="truncate">{t(`absence_${a.kind}`)}</span>
                        {perms.can("planner.people.update") && (
                          <IconButton variant="ghost" size="sm" icon={Trash2} label={t("removeAbsence", { text })} onClick={() => setRemoving({ person: p, absence: a })} className="ms-auto size-6 shrink-0" />
                        )}
                      </span>
                    );
                  })}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ul aria-hidden className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {ABSENCE_KINDS.map((k) => (
          <li key={k} className="inline-flex items-center gap-1.5">
            <span className={clsx("size-2.5 rounded-sm", ABSENCE_BAR[k])} />
            {t(`absence_${k}`)}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={!!removing}
        title={t("removeAbsenceTitle")}
        description={removing ? t("absenceLabel", { kind: t(`absence_${removing.absence.kind}`), from: fmt.day(removing.absence.from), to: fmt.day(removing.absence.to), note: removing.absence.note }) : undefined}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && del.mutate({ email: removing.person.email, id: removing.absence.id }, { onSuccess: () => setRemoving(null) })}
      />
    </Container>
  );
}

function AbsenceDialog({ onClose }: { onClose: () => void }) {
  const t = usePT();
  const todayDay = useToday();
  const people = usePeople();
  const add = useAddAbsence();
  const notify = useNotify();
  const [email, setEmail] = useState(people.list[0]?.email ?? "");
  const [kind, setKind] = useState<AbsenceKind>("leave");
  const [from, setFrom] = useState(todayDay);
  const [to, setTo] = useState(addDays(todayDay, 4));
  const [note, setNote] = useState("");
  const bad = !from || !to ? t("errDates") : to < from ? t("errEndBeforeStart") : null;
  return (
    <Dialog
      open
      title={t("addAbsence")}
      description={t("absenceBody")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button
            variant="primary"
            loading={add.isPending}
            disabled={!!bad || !email}
            onClick={() =>
              add.mutate(
                { email, kind, from, to, note: note.trim() },
                {
                  onSuccess: () => {
                    notify({ type: "success", header: t("absenceAdded", { name: people.nameOf(email) }) });
                    onClose();
                  },
                },
              )
            }
          >
            <Plus aria-hidden className="size-4" />
            {t("add")}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t("person")} stretch>
          <Select value={email} onChange={(e) => setEmail(e.target.value)} options={people.list.map((p) => ({ value: p.email, label: p.display_name }))} />
        </FormField>
        <FormField label={t("absenceKind")} stretch>
          <Select value={kind} onChange={(e) => setKind(e.target.value as AbsenceKind)} options={ABSENCE_KINDS.map((k) => ({ value: k, label: t(`absence_${k}`) }))} />
        </FormField>
        <FormField label={t("from")} stretch>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </FormField>
        <FormField label={t("to")} errorText={bad} stretch>
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </FormField>
        <div className="sm:col-span-2">
          <FormField label={t("note")} stretch>
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
          </FormField>
        </div>
        {add.isError && <div className="sm:col-span-2"><ErrorState error={add.error} /></div>}
      </div>
    </Dialog>
  );
}
