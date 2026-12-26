import { useState } from "react";
import { Link, useParams } from "react-router";
import { clsx } from "clsx";
import { Check, CheckCheck, Clock, MessageSquarePlus, PauseCircle, PlayCircle } from "lucide-react";
import { formatDateTime, formatRelative } from "@openkaldera/app-sdk";
import { Button, ErrorState, Field, Loading, Select, Textarea, useNow } from "@openkaldera/ui";
import { useAcknowledge, useAddNote, useAlarm, useResolve, useShelve, useUnshelve } from "../api/client";
import type { Alarm, Entry } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { AlarmsFrame, useAlarmPermissions, useAT, type AT } from "../shared/frame";
import { dayHhmm, DrillBadge, kindLabel, SEV, SeverityBadge, sourceLabel, StateBadge, usePeople } from "../shared/ui";
import { Ladder } from "./Ladder";

type Action = "acknowledge" | "shelve" | "unshelve" | "resolve" | "note";

export function AlarmPage() {
  const t = useAT();
  const { id = "" } = useParams();
  const q = useAlarm(id);
  return (
    <AlarmsFrame title={q.data?.title ?? t("alarmTitle")} actions={q.data ? <Actions alarm={q.data} /> : undefined}>
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data ? <Loading label={t("loading")} /> : <Detail alarm={q.data} />}
    </AlarmsFrame>
  );
}

function Actions({ alarm: a }: { alarm: Alarm }) {
  const t = useAT();
  const perms = useAlarmPermissions();
  const [open, setOpen] = useState<Action | null>(null);
  if (!perms.can("alarms.alarms.respond")) return null;
  const live = a.state === "raised" || a.state === "acknowledged";
  return (
    <div className="flex flex-wrap gap-2">
      {a.state === "raised" && <Button variant="primary" onClick={() => setOpen("acknowledge")}><Check aria-hidden className="size-4" />{t("acknowledge")}</Button>}
      {live && !a.shelved && !a.drill && <Button onClick={() => setOpen("shelve")}><PauseCircle aria-hidden className="size-4" />{t("shelve")}</Button>}
      {a.shelved && <Button onClick={() => setOpen("unshelve")}><PlayCircle aria-hidden className="size-4" />{t("unshelve")}</Button>}
      {live && <Button onClick={() => setOpen("resolve")}><CheckCheck aria-hidden className="size-4" />{t("resolve")}</Button>}
      <Button variant="ghost" onClick={() => setOpen("note")}><MessageSquarePlus aria-hidden className="size-4" />{t("addNote")}</Button>
      {open && <ActionDialog alarm={a} action={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Whether a source names a page of this console; "//name" is a resource's full name. */
const consolePath = (ref: string) => /^\/[^/\\]/.test(ref);

const SHELF_MINUTES = [15, 60, 240, 480, 1440, 4320] as const;

function ActionDialog({ alarm, action, onClose }: { alarm: Alarm; action: Action; onClose: () => void }) {
  const t = useAT();
  const ack = useAcknowledge();
  const shelve = useShelve();
  const unshelve = useUnshelve();
  const resolve = useResolve();
  const note = useAddNote();
  const [text, setText] = useState("");
  const [minutes, setMinutes] = useState(60);
  const m = { acknowledge: ack, shelve, unshelve, resolve, note }[action];
  const needsText = action === "shelve" || action === "resolve" || action === "note";
  const copy = {
    acknowledge: { title: t("ackTitle"), body: t("ackBody"), submit: t("acknowledge"), field: t("fieldNoteOptional") },
    shelve: { title: t("shelveTitle"), body: t("shelveBody"), submit: t("shelve"), field: t("fieldReason") },
    unshelve: { title: t("unshelveTitle"), body: t("unshelveBody"), submit: t("unshelve"), field: t("fieldNoteOptional") },
    resolve: { title: t("resolveTitle"), body: alarm.active ? t("resolveBodyActive") : t("resolveBody"), submit: t("resolve"), field: t("fieldNote") },
    note: { title: t("noteTitle"), body: t("noteBody"), submit: t("addNote"), field: t("fieldNote") },
  }[action];
  const submit = () => {
    const done = { onSuccess: onClose };
    const n = text.trim();
    if (action === "shelve") shelve.mutate({ id: alarm.id, minutes, reason: n }, done);
    else if (action === "acknowledge") ack.mutate({ id: alarm.id, note: n }, done);
    else if (action === "unshelve") unshelve.mutate({ id: alarm.id, note: n }, done);
    else if (action === "resolve") resolve.mutate({ id: alarm.id, note: n }, done);
    else note.mutate({ id: alarm.id, note: n }, done);
  };
  return (
    <FormDialog open title={copy.title} description={copy.body} submitLabel={copy.submit} pending={m.isPending} error={m.error} disabled={needsText && !text.trim()} onClose={onClose} onSubmit={submit}>
      {action === "shelve" && (
        <Field label={t("fieldShelveFor")}>
          <Select value={String(minutes)} onChange={(e) => setMinutes(Number(e.target.value))} options={SHELF_MINUTES.map((v) => ({ value: String(v), label: shelfText(t, v) }))} />
        </Field>
      )}
      <Field label={copy.field}>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={2000} required={needsText} />
      </Field>
    </FormDialog>
  );
}

const shelfText = (t: AT, m: number) => (m < 60 ? t("forMinutes", { n: m }) : m < 1440 ? t("forHours", { n: m / 60 }) : t("forDays", { n: m / 1440 }));

function Detail({ alarm: a }: { alarm: Alarm }) {
  const t = useAT();
  const now = useNow(1000);
  const name = usePeople();
  const who = (by: string) => (by.startsWith("user:") ? name(by.slice(5)) : by.includes("@") ? name(by) : byText(t, by));
  return (
    <div className="flex flex-col gap-6">
      <section aria-label={t("alarmFacts")} className="relative overflow-hidden rounded-xl border border-line bg-surface p-4 shadow-card">
        <span aria-hidden className="absolute inset-y-0 left-0 w-1.5" style={{ background: SEV[a.severity].stroke }} />
        <div className="flex flex-wrap items-center gap-2 pl-2">
          {a.drill && <DrillBadge />}
          <SeverityBadge severity={a.severity} />
          <StateBadge alarm={a} />
          {a.active ? <span className="text-xs font-medium text-bad">{t("conditionActive")}</span> : <span className="text-xs text-ok">{t("conditionClear")}</span>}
        </div>
        {a.detail && <p className="mt-2 whitespace-pre-line pl-2 text-sm text-fg">{a.detail}</p>}
        {a.drill && <Link to="/alarms/drills" className="mt-2 ml-2 inline-block text-sm text-link hover:underline">{t("openDrills")}</Link>}
        {consolePath(a.source_ref) && <Link to={a.source_ref} className="mt-2 ml-2 inline-block text-sm text-link hover:underline">{t("openAbout")}</Link>}
        {a.shelf && a.shelved && (
          <p className="mt-2 ml-2 flex items-center gap-2 rounded-md bg-info-soft px-3 py-2 text-sm text-info">
            <Clock aria-hidden className="size-4 shrink-0" />
            {t("shelvedUntil", { time: formatDateTime(a.shelf.until, dayHhmm), who: who(a.shelf.by), reason: a.shelf.reason })}
          </p>
        )}
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 pl-2 text-sm md:grid-cols-4">
          <Fact label={t("factSource")}>{sourceLabel(t, a.source)}</Fact>
          <Fact label={t("factSubject")}>{a.subject.id ? `${kindLabel(t, a.subject.kind)} · ${a.subject.label || a.subject.id}` : "—"}</Fact>
          <Fact label={t("factRaised")}>{formatDateTime(a.raised_at, dayHhmm)} ({formatRelative(a.raised_at, now)})</Fact>
          <Fact label={t("factLastSeen")}>{formatRelative(a.last_seen, now)}</Fact>
          <Fact label={t("factTeam")}>{a.team_name || t("unrouted")}</Fact>
          <Fact label={t("factAssignee")}>{a.assignee ? name(a.assignee) : "—"}</Fact>
          <Fact label={t("factCount")}>{t("seenTimes", { n: a.count })}{a.flaps > 0 && ` · ${t("flapsShort", { n: a.flaps })}`}</Fact>
          <Fact label={t("factAcknowledged")}>{a.acknowledged_at ? `${who(a.acknowledged_by)} · ${formatRelative(a.acknowledged_at, now)}` : "—"}</Fact>
        </dl>
        <p className="mt-3 break-all pl-2 font-mono text-xs text-fg-muted">{a.name}</p>
      </section>
      <Ladder alarm={a} now={now} />
      <section aria-labelledby="al-timeline" className="rounded-xl border border-line bg-surface p-4 shadow-card">
        <h2 id="al-timeline" className="type-heading mb-3 text-fg">{t("timelineTitle")}</h2>
        <ol className="relative flex flex-col gap-3 border-l-2 border-line pl-5">
          {[...a.timeline].reverse().map((e, i) => (
            <li key={`${e.at}-${i}`} className="relative">
              <span aria-hidden className={clsx("absolute -left-[1.6rem] top-1 size-3 rounded-full ring-2 ring-surface", DOT[e.kind] ?? "bg-fg-subtle")} />
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-sm font-semibold text-fg">{entryText(t, e, name)}</span>
                <span className="text-xs text-fg-muted">{who(e.by)} · <time dateTime={e.at}>{formatDateTime(e.at, dayHhmm)}</time></span>
              </div>
              {e.note && !QUIET_NOTE.has(e.kind) && <p className="text-sm text-fg-muted">{e.note}</p>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="min-w-0 break-words text-fg">{children}</dd>
    </div>
  );
}

/** These notes repeat what the entry already says (the rung's target, the Broadcast id). */
const QUIET_NOTE = new Set(["paging", "escalated", "paged"]);

const DOT: Record<string, string> = {
  raised: "bg-bad", reraised: "bg-bad", severity: "bg-warn", paging: "bg-warn", escalated: "bg-warn", paged: "bg-info", page_failed: "bg-bad",
  acknowledged: "bg-ok", resolved: "bg-ok", cleared: "bg-ok", shelved: "bg-info", unshelved: "bg-info", routed: "bg-accent",
};

const ENTRY_KEY: Record<string, Parameters<AT>[0]> = {
  raised: "evRaised", reraised: "evReraised", severity: "evSeverity", cleared: "evCleared", returned: "evReturned", routed: "evRouted", unrouted: "evUnrouted",
  acknowledged: "evAcknowledged", shelved: "evShelved", unshelved: "evUnshelved", resolved: "evResolved", note: "evNote", paging: "evPaging", escalated: "evEscalated",
  paged: "evPaged", page_failed: "evPageFailed",
};

function entryText(t: AT, e: Entry, name: (email: string) => string): string {
  const key = ENTRY_KEY[e.kind];
  if (!key) return e.kind;
  return t(key, { who: e.email ? name(e.email) : "—", level: (e.level ?? 0) + 1 });
}

function byText(t: AT, by: string): string {
  if (by === "system" || by === "rules" || by === "escalation" || by === "broadcast" || by === "schedule") return t(({ system: "bySystem", rules: "byRules", escalation: "byEscalation", broadcast: "byBroadcast", schedule: "drillBySchedule" } as const)[by]);
  if (by.startsWith("source:")) return sourceLabel(t, by.slice(7));
  if (by.startsWith("service:")) return sourceLabel(t, by.slice(8));
  return by;
}
