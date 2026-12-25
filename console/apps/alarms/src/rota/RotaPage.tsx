import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { ArrowLeftRight, NotebookPen, Trash2, UserPlus } from "lucide-react";
import { formatDateTime, formatRelative } from "@openkaldera/app-sdk";
import { Button, EmptyState, ErrorState, Field, IconButton, Input, Loading, Select, Textarea, useNow } from "@openkaldera/ui";
import { useCreateOverride, useDeleteOverride, useOverrides, useRota, useSwap, useWriteHandover } from "../api/client";
import type { TeamRota } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { AlarmsFrame, useAlarmPermissions, useAT, useMe } from "../shared/frame";
import { dayHhmm, hhmm, initials, Person, useHue } from "../shared/ui";

const HOUR = 3_600_000;
const BEFORE = 12 * HOUR;
const AFTER = 7 * 24 * HOUR;

export function RotaPage() {
  const t = useAT();
  return (
    <AlarmsFrame title={t("rotaTitle")} description={t("rotaDescription")} need="alarms.rota.read">
      <Rota />
    </AlarmsFrame>
  );
}

function Rota() {
  const t = useAT();
  const [base] = useState(() => Math.floor(Date.now() / HOUR) * HOUR);
  const range = useMemo(() => ({ from: new Date(base - BEFORE).toISOString(), to: new Date(base + AFTER).toISOString() }), [base]);
  const q = useRota(range);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  if (q.data.teams.length === 0) return <EmptyState title={t("noTeams")} description={t("noTeamsBody")} headingLevel={2} />;
  const from = Date.parse(q.data.from);
  const to = Date.parse(q.data.to);
  return (
    <div className="flex flex-col gap-8">
      {q.data.teams.map((tm) => <TeamSection key={tm.team_id} team={tm} from={from} to={to} />)}
    </div>
  );
}

type Dialog = "override" | "swap" | "handover" | null;

function TeamSection({ team: tm, from, to }: { team: TeamRota; from: number; to: number }) {
  const t = useAT();
  const perms = useAlarmPermissions();
  const now = useNow(30_000);
  const me = useMe();
  const [dialog, setDialog] = useState<Dialog>(null);
  const name = (email: string) => tm.members.find((m) => m.email === email)?.display_name ?? email.split("@")[0]!;
  const d = tm.on_duty;
  const canEdit = perms.can("alarms.rota.update");
  const headingId = `rota-${tm.team_id}`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id={headingId} className="type-heading text-fg">{tm.display_name}</h2>
          <p className="text-xs text-fg-muted">{t("shiftsOf", { n: tm.shift_hours })} · {t("membersCount", { n: tm.members.length })}</p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setDialog("override")}><UserPlus aria-hidden className="size-4" />{t("cover")}</Button>
            <Button size="sm" onClick={() => setDialog("swap")}><ArrowLeftRight aria-hidden className="size-4" />{t("swap")}</Button>
            <Button size="sm" onClick={() => setDialog("handover")}><NotebookPen aria-hidden className="size-4" />{t("writeHandover")}</Button>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-8">
        <h3 className="type-eyebrow lg:basis-full">{t("onDutyNow")}</h3>
        {d.primary ? (
          <div className="flex items-center gap-3">
            <Person email={d.primary} name={name(d.primary)} size="lg" faceOnly label={t("targetPrimary")} />
            <div className="flex min-w-0 flex-col">
              <span className="text-base font-semibold text-fg">{name(d.primary)}{d.primary === me && ` · ${t("you")}`}</span>
              <span className="text-xs text-fg-muted">{t("targetPrimary")}{d.override_id && ` · ${t("covering")}`} · {t("untilTime", { time: formatDateTime(d.until, dayHhmm) })}</span>
            </div>
          </div>
        ) : (
          <p className="text-sm text-bad">{t("noOneOnDuty")}</p>
        )}
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {d.secondary && <Labelled label={t("targetSecondary")}><Person email={d.secondary} name={name(d.secondary)} size="sm" /></Labelled>}
          {d.head && <Labelled label={t("targetHead")}><Person email={d.head} name={name(d.head)} size="sm" /></Labelled>}
        </div>
        {tm.next_handover && (
          <div className="flex items-center gap-2 rounded-lg bg-surface-2 p-2 text-sm">
            <span className="text-xs text-fg-muted">{t("nextHandover")}</span>
            <span className="flex items-center -space-x-1">
              <Person email={tm.next_handover.from} name={name(tm.next_handover.from)} size="sm" faceOnly />
              <Person email={tm.next_handover.to} name={name(tm.next_handover.to)} size="sm" faceOnly />
            </span>
            <span className="min-w-0 text-fg">{t("handoverLine", { from: name(tm.next_handover.from), to: name(tm.next_handover.to), when: formatRelative(tm.next_handover.at, now) })}</span>
          </div>
        )}
      </div>
      <Strip team={tm} from={from} to={to} now={now} name={name} />
      <div className="grid items-start gap-4 lg:grid-cols-2 lg:[&>*:only-child]:col-span-2">
        <Handovers team={tm} name={name} />
        <Overrides team={tm} name={name} canEdit={canEdit} />
      </div>
      {dialog === "override" && <OverrideDialog team={tm} onClose={() => setDialog(null)} />}
      {dialog === "swap" && <SwapDialog team={tm} name={name} now={now} onClose={() => setDialog(null)} />}
      {dialog === "handover" && <HandoverDialog team={tm} onClose={() => setDialog(null)} />}
    </section>
  );
}

function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="flex flex-col gap-1">
      <span className="text-xs text-fg-muted">{label}</span>
      {children}
    </span>
  );
}

/** The rota as a strip of shifts: each person's colour and initials, covers hatched, day lines and a line for now. */
function Strip({ team: tm, from, to, now, name }: { team: TeamRota; from: number; to: number; now: number; name: (e: string) => string }) {
  const t = useAT();
  const hueOf = useHue();
  const span = to - from;
  const pct = (ms: number) => `${((Math.min(to, Math.max(from, ms)) - from) / span) * 100}%`;
  const days: number[] = [];
  for (let d = new Date(from); d.getTime() <= to; d.setHours(24, 0, 0, 0)) if (d.getTime() > from) days.push(d.getTime());
  const handed = new Set(tm.handovers.map((h) => h.shift));
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <h3 className="type-eyebrow mb-2">{t("calendarTitle")}</h3>
      <div className="overflow-x-auto pb-1">
        <div className="relative h-24 min-w-[56rem]">
          {days.map((d) => (
            <div key={d} className="absolute inset-y-0 border-l border-line" style={{ left: pct(d) }}>
              <span className="absolute top-0 left-1 whitespace-nowrap text-xs text-fg-muted">{formatDateTime(d, { weekday: "short", day: "numeric", month: "short" })}</span>
            </div>
          ))}
          <ol aria-label={t("calendarLabel", { team: tm.display_name })} className="absolute inset-x-0 top-6 h-12">
            {tm.segments.map((s) => {
              const a = Date.parse(s.start);
              const b = Date.parse(s.end);
              const cur = a <= now && now < b;
              const hue = hueOf(s.email);
              return (
                <li
                  key={`${s.start}-${s.email}`}
                  className={clsx("absolute inset-y-0 flex items-center overflow-hidden rounded-md border px-1.5 text-xs font-semibold text-white", cur && "ring-2 ring-fg ring-offset-1 ring-offset-surface")}
                  style={{
                    left: pct(a),
                    width: `calc(${pct(b)} - ${pct(a)} - 2px)`,
                    background: s.kind === "rotation" ? `hsl(${hue} 55% 32%)` : `repeating-linear-gradient(135deg, hsl(${hue} 55% 32%) 0 6px, hsl(${hue} 55% 25%) 6px 12px)`,
                    borderColor: `hsl(${hue} 55% 22%)`,
                    opacity: b < now ? 0.55 : 1,
                  }}
                  title={`${name(s.email)} · ${formatDateTime(a, dayHhmm)} – ${formatDateTime(b, hhmm)}`}
                >
                  <span aria-hidden className="truncate">{initials(name(s.email))}{handed.has(s.shift) && " ✎"}</span>
                  <span className="sr-only">
                    {t("segmentText", { who: name(s.email), from: formatDateTime(a, dayHhmm), to: formatDateTime(b, dayHhmm) })}
                    {s.kind !== "rotation" && ` · ${t(s.kind === "swap" ? "swapped" : "covering")}`}
                    {cur && ` · ${t("onDutyNow")}`}
                  </span>
                </li>
              );
            })}
          </ol>
          <div aria-hidden className="absolute inset-y-0 w-0.5 bg-bad" style={{ left: pct(now) }}>
            <span className="absolute -bottom-0 left-1 whitespace-nowrap text-xs font-semibold text-bad">{t("now")}</span>
          </div>
        </div>
      </div>
      <ul aria-label={t("calendarKey")} className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {tm.members.map((m) => (
          <li key={m.email} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-3 rounded-sm" style={{ background: `hsl(${hueOf(m.email)} 55% 32%)` }} />
            {m.display_name}
          </li>
        ))}
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-3 rounded-sm" style={{ background: "repeating-linear-gradient(135deg, var(--c-fg-muted) 0 3px, transparent 3px 6px)" }} />
          {t("keyCover")}
        </li>
        <li>✎ {t("keyHandover")}</li>
      </ul>
    </div>
  );
}

function Handovers({ team: tm, name }: { team: TeamRota; name: (e: string) => string }) {
  const t = useAT();
  const list = [...tm.handovers].sort((a, b) => b.start.localeCompare(a.start)).slice(0, 3);
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card">
      <h3 className="type-eyebrow">{t("handoverNotes")}</h3>
      {list.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("noHandovers")}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.map((h) => (
            <li key={h.id} className="flex gap-3">
              <Person email={h.email} name={name(h.email)} faceOnly />
              <div className="min-w-0">
                <p className="text-xs text-fg-muted">{t("handoverFrom", { who: name(h.email), from: formatDateTime(h.start, dayHhmm), to: formatDateTime(h.end, hhmm) })}</p>
                <p className="whitespace-pre-line break-words text-sm text-fg">{h.note}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Overrides({ team: tm, name, canEdit }: { team: TeamRota; name: (e: string) => string; canEdit: boolean }) {
  const t = useAT();
  const q = useOverrides(tm.team_id);
  const del = useDeleteOverride();
  const list = (q.data ?? []).filter((o) => Date.parse(o.end) > Date.now()).sort((a, b) => a.start.localeCompare(b.start));
  if (list.length === 0) return null;
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <h3 className="type-eyebrow mb-2">{t("overridesTitle")}</h3>
      <ul className="flex flex-col divide-y divide-line">
        {list.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center gap-3 py-2">
            <Person email={o.email} name={name(o.email)} size="sm" />
            <span className="text-sm text-fg-muted">
              {o.kind === "swap" ? t("swapped") : t("covering")}
              {o.replaces && ` ${t("forWhom", { who: name(o.replaces) })}`} · {formatDateTime(o.start, dayHhmm)} – {formatDateTime(o.end, dayHhmm)}
            </span>
            {o.reason && <span className="min-w-0 flex-1 truncate text-sm text-fg">{o.reason}</span>}
            {canEdit && <IconButton label={t("removeOverride")} icon={Trash2} onClick={() => del.mutate(o.id)} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

const local = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

function OverrideDialog({ team: tm, onClose }: { team: TeamRota; onClose: () => void }) {
  const t = useAT();
  const m = useCreateOverride();
  const me = useMe();
  const start0 = Math.ceil(Date.now() / HOUR) * HOUR;
  const [email, setEmail] = useState(tm.members.some((x) => x.email === me) && me !== tm.on_duty.primary ? me : tm.members.find((x) => x.email !== tm.on_duty.primary)?.email ?? "");
  const [start, setStart] = useState(local(start0));
  const [end, setEnd] = useState(local(start0 + 4 * HOUR));
  const [reason, setReason] = useState("");
  return (
    <FormDialog
      open
      title={t("coverTitle", { team: tm.display_name })}
      description={t("coverBody")}
      submitLabel={t("cover")}
      pending={m.isPending}
      error={m.error}
      disabled={!email || !start || !end || !reason.trim()}
      onClose={onClose}
      onSubmit={() => m.mutate({ team_id: tm.team_id, email, start: new Date(start).toISOString(), end: new Date(end).toISOString(), reason: reason.trim() }, { onSuccess: onClose })}
    >
      <Field label={t("fieldWho")}>
        <Select value={email} onChange={(e) => setEmail(e.target.value)} options={tm.members.map((x) => ({ value: x.email, label: x.display_name }))} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("fieldStart")}><Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label={t("fieldEnd")}><Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      <Field label={t("fieldReason")}><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>
    </FormDialog>
  );
}

function SwapDialog({ team: tm, name, now, onClose }: { team: TeamRota; name: (e: string) => string; now: number; onClose: () => void }) {
  const t = useAT();
  const m = useSwap();
  const shifts = tm.segments.filter((s) => s.kind === "rotation" && Date.parse(s.start) > now);
  const opts = shifts.map((s) => ({ value: String(s.shift), label: `${formatDateTime(s.start, dayHhmm)} · ${name(s.email)}` }));
  const [a, setA] = useState(opts[0]?.value ?? "");
  const [b, setB] = useState(opts.find((o) => shifts.find((s) => String(s.shift) === o.value)?.email !== shifts[0]?.email)?.value ?? "");
  const [reason, setReason] = useState("");
  const same = shifts.find((s) => String(s.shift) === a)?.email === shifts.find((s) => String(s.shift) === b)?.email;
  return (
    <FormDialog
      open
      title={t("swapTitle", { team: tm.display_name })}
      description={t("swapBody")}
      submitLabel={t("swap")}
      pending={m.isPending}
      error={m.error ?? (a && b && same ? new Error(t("swapSamePerson")) : null)}
      disabled={!a || !b || same || !reason.trim()}
      onClose={onClose}
      onSubmit={() => m.mutate({ team_id: tm.team_id, shift_a: Number(a), shift_b: Number(b), reason: reason.trim() }, { onSuccess: onClose })}
    >
      <Field label={t("fieldShiftA")}><Select value={a} onChange={(e) => setA(e.target.value)} options={opts} /></Field>
      <Field label={t("fieldShiftB")}><Select value={b} onChange={(e) => setB(e.target.value)} options={opts} /></Field>
      <Field label={t("fieldReason")}><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>
    </FormDialog>
  );
}

function HandoverDialog({ team: tm, onClose }: { team: TeamRota; onClose: () => void }) {
  const t = useAT();
  const m = useWriteHandover();
  const cur = tm.handovers.find((h) => h.shift === tm.on_duty.shift);
  const [note, setNote] = useState(cur?.note ?? "");
  return (
    <FormDialog
      open
      title={t("handoverTitle")}
      description={t("handoverBody", { from: formatDateTime(tm.on_duty.shift_start, dayHhmm), to: formatDateTime(tm.on_duty.shift_end, hhmm) })}
      submitLabel={t("save")}
      pending={m.isPending}
      error={m.error}
      disabled={!note.trim()}
      onClose={onClose}
      onSubmit={() => m.mutate({ team: tm.team_id, shift: tm.on_duty.shift, note: note.trim() }, { onSuccess: onClose })}
    >
      <Field label={t("fieldHandover")} hint={t("fieldHandoverHint")}>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={6} maxLength={4000} />
      </Field>
    </FormDialog>
  );
}
