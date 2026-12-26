import { useMemo, useState } from "react";
import { Link } from "react-router";
import { clsx } from "clsx";
import { AlertTriangle, CalendarClock, Check, Circle, Minus, Play, Square, X, type LucideIcon } from "lucide-react";
import { formatDateTime, formatRelative } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, EmptyState, ErrorState, errorSummary, Field, Flashbar, Input, Loading, Select, Toggle, useNow } from "@openkaldera/ui";
import { useDrills, useSaveDrillSchedule, useStartDrill, useStopDrill, type DrillInput, type DrillScheduleInput } from "../api/client";
import { SEVERITIES, SOURCES, type Drill, type DrillSchedule, type DrillStep, type Severity } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { AlarmsFrame, useAlarmPermissions, useAT, type AT } from "../shared/frame";
import { dayHhmm, fmtDuration, SEV, SeverityBadge, sourceLabel, targetLabel, usePeople } from "../shared/ui";

type Key = Parameters<AT>[0];

export function DrillsPage() {
  const t = useAT();
  const can = useAlarmPermissions().can("alarms.drills.run");
  const q = useDrills();
  const [starting, setStarting] = useState(false);
  const running = q.data?.drills.some((d) => d.result === "running");
  const blocked = q.data?.blocked ? t(running ? "drillBlockedRunning" : "drillBlockedCritical") : "";
  return (
    <AlarmsFrame
      title={t("drillsTitle")}
      description={t("drillsDescription")}
      actions={can && q.data ? <Button variant="primary" disabled={!!blocked} title={blocked || undefined} onClick={() => setStarting(true)}><Play aria-hidden className="size-4" />{t("drillStart")}</Button> : undefined}
    >
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data ? <Loading label={t("loading")} /> : (
        <Drills drills={q.data.drills} schedule={q.data.schedule} blocked={running ? "" : blocked} can={can} />
      )}
      {starting && q.data && <StartDialog initial={q.data.schedule} onClose={() => setStarting(false)} />}
    </AlarmsFrame>
  );
}

function Drills({ drills, schedule, blocked, can }: { drills: Drill[]; schedule: DrillSchedule; blocked: string; can: boolean }) {
  const t = useAT();
  const [chosen, setChosen] = useState("");
  const latest = drills[0];
  const shown = drills.find((d) => d.id === chosen) ?? latest;
  return (
    <div className="flex flex-col gap-6">
      {blocked && <Flashbar tone="warn" title={blocked} />}
      {shown ? <DrillDetail drill={shown} latest={shown === latest} can={can} /> : <EmptyState icon={Play} title={t("drillNone")} description={t("drillNoneBody")} headingLevel={2} />}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {drills.length > 1 && <History drills={drills} shown={shown?.id} onChoose={setChosen} />}
        <Schedule schedule={schedule} can={can} />
      </div>
    </div>
  );
}

const RESULT: Record<Drill["result"], { key: Key; tone: string }> = {
  running: { key: "drillRunning", tone: "bg-info-soft text-info" },
  passed: { key: "drillPassed", tone: "bg-ok-soft text-ok" },
  failed: { key: "drillFailed", tone: "bg-bad-soft text-bad" },
  stopped: { key: "drillStopped", tone: "bg-surface-2 text-fg-muted" },
};

function ResultBadge({ result }: { result: Drill["result"] }) {
  const t = useAT();
  return <span className={clsx("inline-flex whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-semibold", RESULT[result].tone)}>{t(RESULT[result].key)}</span>;
}

const FAILURE: Record<string, Key> = { rule: "drillFailRule", duty: "drillFailDuty", message: "drillFailMessage", acknowledge: "drillFailAcknowledge" };

function DrillDetail({ drill: d, latest, can }: { drill: Drill; latest: boolean; can: boolean }) {
  const t = useAT();
  const now = useNow(1000);
  const name = usePeople();
  const stop = useStopDrill();
  const [stopping, setStopping] = useState(false);
  const running = d.result === "running";
  return (
    <section aria-labelledby="dr-shown" className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-[1_1_24rem] flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="dr-shown" className="type-heading text-fg">{latest ? t("drillLatest") : t("drillChosen", { time: formatDateTime(d.started_at, dayHhmm) })}</h2>
            <ResultBadge result={d.result} />
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted">
            <SeverityBadge severity={d.severity} />
            <span>{sourceLabel(t, d.source)}</span>
            <span aria-hidden>·</span>
            <span>{t("drillLine", { when: formatRelative(d.started_at, now), who: d.started_by === "schedule" ? t("drillBySchedule") : name(d.started_by.replace(/^user:/, "")) })}</span>
            {d.team_name && <><span aria-hidden>·</span><span>{t("drillTeam", { team: d.team_name })}</span></>}
            {d.levels > 0 && <><span aria-hidden>·</span><span>{t("drillLevels", { n: d.levels })}</span></>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {running && <span className="text-sm font-semibold tabular-nums text-fg">{t("drillLeft", { time: fmtDuration(t, Date.parse(d.deadline) - now) })}</span>}
          <Link to={`/alarms/a/${encodeURIComponent(d.id)}`} className="text-sm text-link hover:underline">{t("drillOpenAlarm")}</Link>
          {running && can && <Button onClick={() => setStopping(true)}><Square aria-hidden className="size-4" />{t("drillStop")}</Button>}
        </div>
      </div>
      <Steps drill={d} />
      {FAILURE[d.failed_at] && <p className="mt-4 rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{t(FAILURE[d.failed_at]!)}</p>}
      <ConfirmDialog
        open={stopping}
        title={t("drillStopTitle")}
        confirmLabel={t("drillStop")}
        tone="primary"
        busy={stop.isPending}
        error={stop.error ? errorSummary(stop.error) : undefined}
        onCancel={() => setStopping(false)}
        onConfirm={() => stop.mutate(d.id, { onSuccess: () => setStopping(false) })}
      >
        {t("drillStopBody")}
      </ConfirmDialog>
    </section>
  );
}

const STEP: Record<DrillStep["step"], Key> = { source: "stepSource", rule: "stepRule", duty: "stepDuty", message: "stepMessage", acknowledge: "stepAcknowledge" };
const STATUS: Record<DrillStep["status"], { icon: LucideIcon; key: Key; tone: string; text: string }> = {
  ok: { icon: Check, key: "stOk", tone: "bg-ok-soft text-ok", text: "text-ok" },
  warning: { icon: AlertTriangle, key: "stWarning", tone: "bg-warn-soft text-warn", text: "text-warn" },
  failed: { icon: X, key: "stFailed", tone: "bg-bad-soft text-bad", text: "text-bad" },
  waiting: { icon: Circle, key: "stWaiting", tone: "bg-info-soft text-info", text: "text-fg-muted" },
  not_reached: { icon: Minus, key: "stNotReached", tone: "bg-surface-2 text-fg-muted", text: "text-fg-muted" },
  unchecked: { icon: Minus, key: "stUnchecked", tone: "bg-surface-2 text-fg-muted", text: "text-fg-muted" },
};

/** The way an alarm goes, stage by stage, with the time each took from the start of the drill. */
function Steps({ drill }: { drill: Drill }) {
  const t = useAT();
  const name = usePeople();
  const last = drill.steps.length - 1;
  const passed = (s?: DrillStep) => s?.status === "ok" || s?.status === "warning" || s?.status === "unchecked";
  return (
    <ol aria-label={t("drillSteps")} className="mt-5 flex flex-col md:flex-row md:items-start">
      {drill.steps.map((s, i) => {
        const st = STATUS[s.status];
        const Icon = st.icon;
        const line = (on: boolean) => (on ? "bg-ok" : "bg-line");
        return (
          <li key={s.step} className="flex min-w-0 flex-1 gap-3 md:flex-col md:items-center md:text-center">
            <div className="flex flex-col items-center md:w-full md:flex-row">
              <span aria-hidden className={clsx("hidden h-0.5 flex-1 md:block", i === 0 ? "invisible" : line(passed(s)))} />
              <span aria-hidden className={clsx("flex size-10 shrink-0 items-center justify-center rounded-full", st.tone, s.status === "waiting" && "animate-pulse motion-reduce:animate-none")}><Icon className="size-5" /></span>
              <span aria-hidden className={clsx("min-h-6 w-0.5 flex-1 md:h-0.5 md:min-h-0 md:w-auto", i === last ? "invisible" : line(passed(drill.steps[i + 1])))} />
            </div>
            <div className="flex min-w-0 flex-col gap-0.5 pb-4 md:items-center md:px-2">
              <span className="text-sm font-semibold text-fg">{t(STEP[s.step])}</span>
              <span className={clsx("text-xs font-medium", st.text)}>{t(st.key)}{s.step !== "source" && s.seconds != null && s.status === "ok" && ` · ${t("drillAfter", { time: fmtDuration(t, s.seconds * 1000) })}`}</span>
              {s.who && <span className="max-w-full truncate text-sm text-fg">{name(s.who.replace(/^user:/, ""))}</span>}
              <StepDetail step={s} startedAt={drill.started_at} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function StepDetail({ step: s, startedAt }: { step: DrillStep; startedAt: string }) {
  const t = useAT();
  let text = s.detail;
  if (s.step === "source") text = s.status === "unchecked" ? t("drillSourceNone") : [s.at ? t("drillHeard", { time: fmtDuration(t, Date.parse(startedAt) - Date.parse(s.at)) }) : t("drillQuiet"), s.detail].filter(Boolean).join(" · ");
  else if (s.step === "duty" && s.status === "ok") text = targetLabel(t, s.detail);
  else if (s.step === "message" && s.status === "ok") text = s.detail.startsWith("delivered: ") ? t("drillDelivered", { channel: channelText(t, s.detail.slice(11)) }) : t("drillSent");
  return text ? <span className="max-w-full break-words text-xs text-fg-muted">{text}</span> : null;
}

const CHANNEL: Record<string, Key> = { email: "chEmail", sms: "chSms", telegram: "chTelegram" };
const channelText = (t: AT, c: string) => (CHANNEL[c] ? t(CHANNEL[c]!) : c);

function History({ drills, shown, onChoose }: { drills: Drill[]; shown?: string; onChoose: (id: string) => void }) {
  const t = useAT();
  const outcome = (d: Drill) => {
    const ack = d.steps.find((s) => s.step === "acknowledge");
    if (d.result === "passed" && ack?.seconds != null) return t("drillAckIn", { time: fmtDuration(t, ack.seconds * 1000) });
    return d.failed_at ? t("drillStoppedAt", { step: t(STEP[d.failed_at as DrillStep["step"]]) }) : "";
  };
  return (
    <section aria-labelledby="dr-history" className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <h2 id="dr-history" className="type-heading mb-3 text-fg">{t("drillHistory")}</h2>
      <ul className="flex max-h-[28rem] flex-col gap-1 overflow-y-auto">
        {drills.map((d) => (
          <li key={d.id}>
            <button
              type="button"
              aria-pressed={d.id === shown}
              onClick={() => onChoose(d.id)}
              className={clsx("flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-left text-sm", d.id === shown ? "bg-accent-soft" : "hover:bg-surface-2")}
            >
              <span className="w-40 shrink-0 tabular-nums text-fg">{formatDateTime(d.started_at, dayHhmm)}</span>
              <span className="w-24 shrink-0"><ResultBadge result={d.result} /></span>
              <span className="min-w-0 flex-1 text-fg-muted">{[sourceLabel(t, d.source), outcome(d)].filter(Boolean).join(" · ")}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Day n of the week, 0 being Sunday, in the reader's language. */
const weekday = (n: number) => formatDateTime(Date.UTC(2023, 0, 1 + n, 12), { weekday: "long", timeZone: "UTC" });

function Schedule({ schedule: s, can }: { schedule: DrillSchedule; can: boolean }) {
  const t = useAT();
  const [editing, setEditing] = useState(false);
  return (
    <section aria-labelledby="dr-schedule" className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card">
      <h2 id="dr-schedule" className="type-heading text-fg">{t("drillSchedule")}</h2>
      {s.enabled ? (
        <>
          <p className="text-sm text-fg">{t("drillEvery", { n: s.every_weeks, day: weekday(s.weekday), time: s.time, zone: s.timezone })}</p>
          <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted"><SeverityBadge severity={s.severity} />{sourceLabel(t, s.source)}</p>
          {s.next_at && <p className="text-sm text-fg-muted">{t("drillNext", { time: formatDateTime(s.next_at, { ...dayHhmm, timeZone: s.timezone }) })}</p>}
        </>
      ) : (
        <p className="text-sm text-fg-muted">{t("drillScheduleOff")}</p>
      )}
      {s.skipped_at && <p className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn">{t("drillSkipped", { time: formatDateTime(s.skipped_at, { ...dayHhmm, timeZone: s.timezone }) })}</p>}
      {can && <div><Button onClick={() => setEditing(true)}><CalendarClock aria-hidden className="size-4" />{t("drillEditSchedule")}</Button></div>}
      {editing && <ScheduleDialog schedule={s} onClose={() => setEditing(false)} />}
    </section>
  );
}

const WEEKS = [1, 2, 3, 4, 6, 8, 13];
const validLimit = (n: number) => n >= 1 && n <= 240;

function DrillFields<T extends DrillInput>({ value: v, onChange }: { value: T; onChange: (v: T) => void }) {
  const t = useAT();
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("drillPlay")}>
          <Select value={v.source} onChange={(e) => onChange({ ...v, source: e.target.value })} options={SOURCES.filter((s) => s !== "drill").map((s) => ({ value: s, label: sourceLabel(t, s) }))} />
        </Field>
        <Field label={t("fieldSeverity")}>
          <Select value={v.severity} onChange={(e) => onChange({ ...v, severity: e.target.value as Severity })} options={SEVERITIES.map((k) => ({ value: k, label: `${SEV[k].short} ${t(SEV[k].key)}` }))} />
        </Field>
      </div>
      <Field label={t("drillLimit")} hint={t("drillLimitHint")}>
        <Input type="number" min={1} max={240} value={v.limit_minutes || ""} onChange={(e) => onChange({ ...v, limit_minutes: Number(e.target.value) })} />
      </Field>
    </>
  );
}

function StartDialog({ initial, onClose }: { initial: DrillInput; onClose: () => void }) {
  const t = useAT();
  const start = useStartDrill();
  const [f, setF] = useState<DrillInput>({ source: initial.source, severity: initial.severity, limit_minutes: initial.limit_minutes });
  return (
    <FormDialog open title={t("drillStartTitle")} description={t("drillStartBody")} submitLabel={t("drillStart")} pending={start.isPending} error={start.error} disabled={!validLimit(f.limit_minutes)} onClose={onClose} onSubmit={() => start.mutate(f, { onSuccess: onClose })}>
      <DrillFields value={f} onChange={setF} />
    </FormDialog>
  );
}

function ScheduleDialog({ schedule: s, onClose }: { schedule: DrillSchedule; onClose: () => void }) {
  const t = useAT();
  const save = useSaveDrillSchedule();
  const [f, setF] = useState<DrillScheduleInput>({
    enabled: s.enabled, source: s.source, severity: s.severity, limit_minutes: s.limit_minutes, every_weeks: s.every_weeks, weekday: s.weekday, time: s.time,
    timezone: s.updated_at ? s.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone || s.timezone,
  });
  const zones = useMemo(() => [...new Set(["UTC", f.timezone, ...Intl.supportedValuesOf("timeZone")])], [f.timezone]);
  return (
    <FormDialog open title={t("drillEditSchedule")} description={t("drillScheduleBody")} submitLabel={t("save")} pending={save.isPending} error={save.error} disabled={!validLimit(f.limit_minutes) || !f.time} onClose={onClose} onSubmit={() => save.mutate(f, { onSuccess: onClose })}>
      <Toggle checked={f.enabled} onChange={(enabled) => setF({ ...f, enabled })}>{t("drillEnabled")}</Toggle>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t("drillEveryField")}>
          <Select value={String(f.every_weeks)} onChange={(e) => setF({ ...f, every_weeks: Number(e.target.value) })} options={[...new Set([...WEEKS, s.every_weeks])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: t("drillWeeks", { n }) }))} />
        </Field>
        <Field label={t("drillDay")}>
          <Select value={String(f.weekday)} onChange={(e) => setF({ ...f, weekday: Number(e.target.value) })} options={[1, 2, 3, 4, 5, 6, 0].map((n) => ({ value: String(n), label: weekday(n) }))} />
        </Field>
        <Field label={t("drillTime")}><Input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
      </div>
      <Field label={t("drillZone")}><Select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} options={zones.map((z) => ({ value: z, label: z }))} /></Field>
      <DrillFields value={f} onChange={setF} />
    </FormDialog>
  );
}
