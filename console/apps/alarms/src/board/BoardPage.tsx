import { useState } from "react";
import { Link } from "react-router";
import { clsx } from "clsx";
import { Plus } from "lucide-react";
import { formatDateTime } from "@openkaldera/app-sdk";
import { Button, EmptyState, ErrorState, Field, Flashbar, Input, Loading, Select, Tabs, Textarea, useNow } from "@openkaldera/ui";
import { useAlarms, useDrills, useRaise, useSummary } from "../api/client";
import { SEVERITIES, type Severity, type Summary } from "../api/schemas";
import { AlarmCard } from "../shared/AlarmCard";
import { FormDialog } from "../shared/FormDialog";
import { AlarmsFrame, useAlarmPermissions, useAT, useMe } from "../shared/frame";
import { hhmm, Person, SEV, usePeople } from "../shared/ui";
import { StatusPicture } from "./StatusPicture";

type View = "active" | "mine" | "shelved" | "closed";

export function BoardPage() {
  const t = useAT();
  const perms = useAlarmPermissions();
  const [raising, setRaising] = useState(false);
  return (
    <AlarmsFrame
      title={t("boardTitle")}
      description={t("boardDescription")}
      actions={perms.can("alarms.alarms.raise") ? <Button variant="primary" onClick={() => setRaising(true)}><Plus aria-hidden className="size-4" />{t("raise")}</Button> : undefined}
    >
      <Board />
      {raising && <RaiseDialog onClose={() => setRaising(false)} />}
    </AlarmsFrame>
  );
}

function Board() {
  const t = useAT();
  const now = useNow(1000);
  const summary = useSummary();
  const active = useAlarms({ state: "active", limit: 500 });
  const drilling = useDrills().data?.drills.some((d) => d.result === "running");
  if (summary.error) return <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />;
  if (!summary.data || !active.data) return <Loading label={t("loading")} />;
  const s = summary.data;
  const total = SEVERITIES.reduce((n, k) => n + (s.active[k] ?? 0), 0);
  return (
    <div className="flex flex-col gap-[var(--d-gap-l)]">
      {drilling && <Flashbar tone="info" title={t("drillRunningBoard")}><Link to="/alarms/drills" className="underline">{t("openDrills")}</Link></Flashbar>}
      {total === 0 ? (
        <Flashbar tone="ok" title={t("allClear")}>{t("allClearBody")}</Flashbar>
      ) : (
        s.unacknowledged > 0 && <Flashbar tone="bad" title={t("needsAck", { n: s.unacknowledged })}>{s.mine > 0 ? t("needsAckMine", { n: s.mine }) : t("needsAckBody")}</Flashbar>
      )}
      <Bands s={s} />
      <StatusPicture alarms={active.data} aside={<DutyStrip s={s} now={now} />} />
      <AlarmList now={now} />
    </div>
  );
}

/** Active alarms per priority as four bands, then where they stand in their lifecycle. */
function Bands({ s }: { s: Summary }) {
  const t = useAT();
  const total = SEVERITIES.reduce((n, k) => n + (s.active[k] ?? 0), 0);
  const facts: [string, number, string][] = [
    [t("factUnack"), s.unacknowledged, s.unacknowledged ? "text-bad" : "text-fg"],
    [t("factAck"), s.acknowledged, "text-fg"],
    [t("factShelved"), s.shelved, "text-fg"],
    [t("factStanding"), s.standing, s.standing ? "text-warn" : "text-fg"],
    [t("factUnrouted"), s.unrouted, s.unrouted ? "text-warn" : "text-fg"],
    [t("factRaised24h"), s.raised_24h, "text-fg"],
  ];
  return (
    <section aria-labelledby="al-bands" className="flex flex-col gap-[var(--d-gap-s)]">
      <h2 id="al-bands" className="sr-only">{t("bandsTitle")}</h2>
      <ul className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-[var(--d-gap-s)] lg:grid-cols-4">
        {SEVERITIES.map((k) => {
          const n = s.active[k] ?? 0;
          const st = SEV[k];
          const Icon = st.icon;
          return (
            <li key={k} className={clsx("relative flex min-w-0 items-center gap-[var(--d-gap-s)] overflow-hidden rounded-xl border bg-surface p-[min(1rem,var(--d-pad))] shadow-card", n ? "border-transparent" : "border-line")} style={n ? { boxShadow: `inset 0 0 0 2px ${st.stroke}` } : undefined}>
              <span aria-hidden className={clsx("hidden size-11 shrink-0 sm:flex items-center justify-center rounded-full", n ? st.soft : "bg-surface-2")}>
                <Icon className={clsx("size-5", n ? st.text : "text-fg-subtle")} />
              </span>
              <div className="min-w-0">
                <div className="type-eyebrow">{st.short} · {t(st.key)}</div>
                <div className={clsx("type-figure text-[1.75rem] leading-9", n ? st.text : "text-fg-muted")}>{n}</div>
              </div>
            </li>
          );
        })}
      </ul>
      {total > 0 && (
        <div aria-hidden className="flex h-2 overflow-hidden rounded-full bg-surface-2">
          {SEVERITIES.map((k) => <span key={k} style={{ width: `${((s.active[k] ?? 0) / total) * 100}%`, background: SEV[k].stroke }} />)}
        </div>
      )}
      <dl className="grid grid-cols-3 gap-x-[var(--d-gap)] gap-y-2 rounded-xl border border-line bg-surface px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] sm:grid-cols-6">
        {facts.map(([label, n, tone]) => (
          <div key={label} className="flex min-w-0 flex-col">
            <dt className="text-xs text-fg-muted">{label}</dt>
            <dd className={clsx("text-lg font-semibold tabular-nums", tone)}>{n}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Each team's people on duty as faces, with when the shift hands over. */
function DutyStrip({ s, now }: { s: Summary; now: number }) {
  const t = useAT();
  const name = usePeople();
  const me = useMe();
  if (s.duty.length === 0) return null;
  return (
    <section aria-labelledby="al-duty" className="rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] shadow-card">
      <div className="mb-[var(--d-gap-s)] flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="al-duty" className="type-heading text-fg">{t("onDutyNow")}</h2>
        <Link to="/alarms/rota" className="text-sm text-link hover:underline">{t("openRota")}</Link>
      </div>
      <ul className="grid gap-[var(--d-gap-s)] md:grid-cols-2 xl:grid-cols-1">
        {s.duty.map((d) => (
          <li key={d.team_id} className="flex min-w-0 flex-col gap-2 rounded-lg bg-surface-2 p-[min(0.75rem,var(--d-pad))]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-semibold text-fg">{d.display_name}</span>
              <span className="text-xs text-fg-muted">{t("handsOverAt", { time: formatDateTime(d.on_duty.until, hhmm) })}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-2">
              {d.on_duty.primary ? (
                <span className="flex items-center gap-2">
                  <Person email={d.on_duty.primary} name={name(d.on_duty.primary)} size="lg" faceOnly label={t("targetPrimary")} />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-sm font-semibold text-fg">{name(d.on_duty.primary)}{d.on_duty.primary === me && ` · ${t("you")}`}</span>
                    <span className="text-xs text-fg-muted">{t("targetPrimary")}{d.on_duty.override_id && ` · ${t("covering")}`}</span>
                  </span>
                </span>
              ) : (
                <span className="text-sm text-bad">{t("noOneOnDuty")}</span>
              )}
              {d.on_duty.secondary && (
                <span className="flex items-center gap-2">
                  <Person email={d.on_duty.secondary} name={name(d.on_duty.secondary)} faceOnly label={t("targetSecondary")} />
                  <span className="flex flex-col">
                    <span className="text-sm text-fg">{name(d.on_duty.secondary)}</span>
                    <span className="text-xs text-fg-muted">{t("targetSecondary")}</span>
                  </span>
                </span>
              )}
              {d.on_duty.head && (
                <span className="flex items-center gap-2">
                  <Person email={d.on_duty.head} name={name(d.on_duty.head)} size="sm" faceOnly label={t("targetHead")} />
                  <span className="flex flex-col">
                    <span className="text-sm text-fg">{name(d.on_duty.head)}</span>
                    <span className="text-xs text-fg-muted">{t("targetHead")}</span>
                  </span>
                </span>
              )}
            </div>
            <div aria-hidden className="h-1 overflow-hidden rounded-full bg-surface">
              <span className="block h-full bg-accent" style={{ width: `${Math.min(100, Math.max(0, ((now - Date.parse(d.on_duty.shift_start)) / (Date.parse(d.on_duty.shift_end) - Date.parse(d.on_duty.shift_start))) * 100))}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AlarmList({ now }: { now: number }) {
  const t = useAT();
  const [view, setView] = useState<View>("active");
  const [severity, setSeverity] = useState("");
  const q = useAlarms({ state: view === "mine" ? "active" : view, mine: view === "mine", severity, limit: 200 });
  const tabs: { id: View; label: string }[] = [
    { id: "active", label: t("tabActive") },
    { id: "mine", label: t("tabMine") },
    { id: "shelved", label: t("tabShelved") },
    { id: "closed", label: t("tabClosed") },
  ];
  return (
    <section aria-labelledby="al-list" className="flex flex-col gap-[var(--d-gap-s)]">
      <div className="flex flex-wrap items-end justify-between gap-[var(--d-gap-s)]">
        <h2 id="al-list" className="type-heading text-fg">{t("listTitle")}</h2>
        <div className="w-44">
          <Field label={t("filterSeverity")}>
            <Select value={severity} onChange={(e) => setSeverity(e.target.value)} options={[{ value: "", label: t("anySeverity") }, ...SEVERITIES.map((k) => ({ value: k, label: `${SEV[k].short} ${t(SEV[k].key)}` }))]} />
          </Field>
        </div>
      </div>
      <Tabs label={t("listTitle")} tabs={tabs} value={view} onChange={setView} panelId="al-list-panel" />
      <div id="al-list-panel" role="tabpanel">
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !q.data ? (
          <Loading label={t("loading")} />
        ) : q.data.length === 0 ? (
          <EmptyState title={t(view === "closed" ? "noneClosed" : view === "shelved" ? "noneShelved" : "noneActive")} description={t(view === "closed" ? "noneClosedBody" : view === "shelved" ? "noneShelvedBody" : view === "mine" ? "noneMineBody" : "noneActiveBody")} headingLevel={3} />
        ) : (
          <ul className="flex flex-col gap-2">
            {q.data.map((a) => <AlarmCard key={a.id} alarm={a} now={now} />)}
          </ul>
        )}
      </div>
    </section>
  );
}

function RaiseDialog({ onClose }: { onClose: () => void }) {
  const t = useAT();
  const raise = useRaise();
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState<Severity>("medium");
  const [detail, setDetail] = useState("");
  return (
    <FormDialog
      open
      title={t("raiseTitle")}
      description={t("raiseBody")}
      submitLabel={t("raise")}
      pending={raise.isPending}
      error={raise.error}
      disabled={!title.trim()}
      onClose={onClose}
      onSubmit={() => raise.mutate({ title: title.trim(), severity, detail: detail.trim() }, { onSuccess: onClose })}
    >
      <Field label={t("fieldTitle")}>
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
      </Field>
      <Field label={t("fieldSeverity")}>
        <Select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)} options={SEVERITIES.map((k) => ({ value: k, label: `${SEV[k].short} ${t(SEV[k].key)}` }))} />
      </Field>
      <Field label={t("fieldDetail")}>
        <Textarea value={detail} onChange={(e) => setDetail(e.target.value)} rows={3} maxLength={2000} />
      </Field>
    </FormDialog>
  );
}
