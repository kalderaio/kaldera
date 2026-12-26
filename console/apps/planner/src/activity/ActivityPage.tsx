import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Activity as ActivityIcon, CalendarCheck, FileText, SquareCheck, Wrench, type LucideIcon } from "lucide-react";
import { useCurrentApp, useDisplayZone, wallTime } from "@openkaldera/app-sdk";
import { EmptyState, ErrorState, Loading, Select } from "@openkaldera/ui";
import { useActivity } from "../api/client";
import type { FeedEntry } from "../api/schemas";
import { addDays } from "../model/dates";
import { Avatar } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { TaskLink } from "../shared/taskActions";
import { fmt, usePT, type PT } from "../shared/text";
import { usePeople, useToday } from "../shared/usePlanner";

const ICON: Record<FeedEntry["object_type"], LucideIcon> = { task: SquareCheck, plan: CalendarCheck, schedule: Wrench, doc: FileText };
const KINDS = ["task", "plan", "schedule", "doc"] as const;

/** Everything that changed in the planner, newest first: like a team's activity stream. */
export function ActivityPage() {
  const t = usePT();
  return (
    <PlannerPage title={t("activityTitle")} description={t("activityDescription")}>
      <ActivityFeed />
    </PlannerPage>
  );
}

const KNOWN = new Set(["created", "updated", "deleted", "status", "assignees", "due", "priority", "title", "comment", "recurred", "visit", "doc_created", "doc_updated", "doc_deleted",
  "plan_submit", "plan_approve", "plan_reject", "plan_start", "plan_complete", "plan_cancel", "plan_reopen"]);

function sentence(t: PT, e: FeedEntry) {
  const kind = KNOWN.has(e.kind) ? e.kind : "updated";
  const to = kind === "status" ? t(`status_${e.to}` as "status_done") : kind === "due" ? (e.to ? fmt.day(e.to) : "—") : e.to;
  return t(`feed_${kind}` as "feed_created", { type: t(`feedType_${e.object_type}`), to });
}

/** The feed, for the whole planner or one plan, filterable by what changed and by whom. */
export function ActivityFeed({ plan }: { plan?: string }) {
  const t = usePT();
  const q = useActivity(plan, 200);
  const people = usePeople();
  const todayDay = useToday();
  const zone = useDisplayZone();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [type, setType] = useState("");
  const [who, setWho] = useState("");
  const entries = useMemo(() => (q.data?.activity ?? []).filter((e) => (!type || e.object_type === type) && (!who || e.by === who)).sort((a, b) => b.at.localeCompare(a.at)), [q.data, type, who]);
  const days = useMemo(() => {
    const m = new Map<string, FeedEntry[]>();
    for (const e of entries) {
      const d = wallTime(Date.parse(e.at), zone).slice(0, 10);
      m.set(d, [...(m.get(d) ?? []), e]);
    }
    return [...m];
  }, [entries, zone]);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const actors = [...new Set((q.data?.activity ?? []).map((e) => e.by))].sort((a, b) => people.nameOf(a).localeCompare(people.nameOf(b)));
  const href = (e: FeedEntry) =>
    e.object_type === "task" ? `${base}/tasks/${encodeURIComponent(e.object_id)}`
      : e.object_type === "plan" ? `${base}/plans/${encodeURIComponent(e.object_id)}`
        : e.object_type === "schedule" ? `${base}/maintenance/${encodeURIComponent(e.object_id)}`
          : `${base}/plans/${encodeURIComponent(e.plan_id)}?tab=docs&doc=${encodeURIComponent(e.object_id)}`;
  const dayTitle = (d: string) => (d === todayDay ? t("today") : d === addDays(todayDay, -1) ? t("yesterday") : fmt.weekdayLong(d));
  const gone = (e: FeedEntry) => e.kind === "deleted" || e.kind === "doc_deleted";
  return (
    <div className="flex max-w-5xl flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Select width="auto" aria-label={t("activityWhat")} value={type} onChange={(e) => setType(e.target.value)} options={[{ value: "", label: t("activityAll") }, ...KINDS.map((k) => ({ value: k, label: t(`feedTypePlural_${k}`) }))]} />
        <Select width="auto" aria-label={t("activityWho")} value={who} onChange={(e) => setWho(e.target.value)} options={[{ value: "", label: t("anyone") }, ...actors.map((a) => ({ value: a, label: people.nameOf(a) }))]} />
      </div>
      {days.length === 0 ? (
        <EmptyState headingLevel={2} icon={ActivityIcon} title={t("activityEmptyTitle")} description={t("activityEmptyBody")} />
      ) : (
        <div className="rounded-xl border border-line bg-surface shadow-card">
        {days.map(([d, list]) => (
          <section key={d} aria-labelledby={`feed-${d}`} className="group/day">
            <h2 id={`feed-${d}`} className="border-b border-line bg-surface-2/60 px-4 py-1.5 text-xs font-semibold text-fg group-first/day:rounded-t-xl group-not-first/day:border-t">{dayTitle(d)}</h2>
            <ol className="divide-y divide-line">
              {list.map((e) => {
                const Icon = ICON[e.object_type];
                return (
                  <li key={e.id} className="flex items-start gap-3 px-4 py-1.5">
                    <Avatar email={e.by} size="xs" />
                    <p className="min-w-0 flex-1 text-sm text-fg">
                      <span className="font-medium">{e.by.startsWith("service:") ? t("feedPlanner") : people.nameOf(e.by)}</span> {sentence(t, e)}{" "}
                      <span className="inline-flex items-center gap-1 align-middle">
                        <Icon aria-hidden className="size-3.5 text-fg-muted" />
                        {gone(e) ? <span className="text-fg-muted line-through">{e.title}</span> : e.object_type === "task" ? <TaskLink id={e.object_id} className="font-medium text-link hover:underline">{e.title}</TaskLink> : <Link to={href(e)} className="font-medium text-link hover:underline">{e.title}</Link>}
                      </span>
                      {e.kind === "comment" && e.to && <span className="mt-0.5 block truncate text-xs text-fg-muted">“{e.to}”</span>}
                    </p>
                    <time dateTime={e.at} className="shrink-0 text-xs text-fg-subtle" title={fmt.dateTime(e.at)}>{fmt.ago(e.at)}</time>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
        </div>
      )}
    </div>
  );
}
