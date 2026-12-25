import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Megaphone, Search } from "lucide-react";
import { buttonClass, EmptyState, ErrorState, inputClass, Loading, PageHeader, Pager, Select, usePaged } from "@openkaldera/ui";
import { useBroadcasts } from "../api/hooks";
import { BROADCAST_STATUSES, PRIORITIES, type Broadcast, type BroadcastStatus } from "../api/schemas";
import { deliveryRate } from "../model/delivery";
import { usePerms } from "../shared/perms";
import { BroadcastStatusBadge, ChannelIcons, DeliveryBar, DeliveryLegend, PriorityBadge } from "../shared/ui";
import { fmt, useBT } from "../text";

const LANES: { key: string; statuses: BroadcastStatus[]; tone: string }[] = [
  { key: "draft", statuses: ["draft"], tone: "border-line" },
  { key: "pending_approval", statuses: ["pending_approval", "approved"], tone: "border-warn/50" },
  { key: "scheduled", statuses: ["scheduled"], tone: "border-info/50" },
  { key: "sending", statuses: ["sending"], tone: "border-accent/60" },
  { key: "sent", statuses: ["sent"], tone: "border-ok/50" },
  { key: "failed", statuses: ["failed", "cancelled"], tone: "border-bad/40" },
];

export const whenOf = (b: Broadcast) => b.scheduled_at ?? b.sent_at ?? b.updated_at;

export function BroadcastsPage() {
  const t = useBT();
  const perms = usePerms();
  const broadcasts = useBroadcasts();
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const priority = params.get("priority") ?? "";
  const q = params.get("q") ?? "";
  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        return n;
      },
      { replace: true },
    );
  const all = broadcasts.data ?? [];
  const lane = LANES.find((l) => l.key === status);
  const list = all
    .filter((b) => (!status || (lane ? lane.statuses.includes(b.status) : b.status === status)) && (!priority || b.priority === priority) && (!q.trim() || b.title.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => Date.parse(whenOf(b)) - Date.parse(whenOf(a)));
  const { rows, pager } = usePaged(list, `${status}|${priority}|${q}`, 25);
  return (
    <>
      <PageHeader
        title={t("broadcastsTitle")}
        description={t("broadcastsDescription")}
        actions={
          perms.can("broadcast.messages.create") && (
            <Link to="/broadcast/compose" className={buttonClass("primary")}>
              <Megaphone aria-hidden className="size-4" />
              {t("newBroadcast")}
            </Link>
          )
        }
      />
      {broadcasts.isPending ? (
        <Loading />
      ) : broadcasts.isError ? (
        <ErrorState error={broadcasts.error} onRetry={() => broadcasts.refetch()} />
      ) : (
        <div className="flex flex-col gap-6">
          <ol aria-label={t("lifecycle")} className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {LANES.map((l) => {
              const n = all.filter((b) => l.statuses.includes(b.status)).length;
              const on = status === l.key;
              return (
                <li key={l.key}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => set("status", on ? "" : l.key)}
                    className={clsx("flex w-full flex-col gap-1 rounded-xl border-2 bg-surface p-3 text-start shadow-card hover:bg-surface-2", on ? "border-accent" : l.tone)}
                  >
                    <span className="text-xs font-medium text-fg-muted">{t(`lane_${l.key as "draft"}`)}</span>
                    <span className="type-figure text-2xl text-fg">{fmt.num(n)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          <section aria-label={t("broadcastsTitle")} className="rounded-xl border border-line bg-surface shadow-card">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
              <div className="relative min-w-48 flex-1 md:max-w-md">
                <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
                <input type="search" aria-label={t("searchBroadcasts")} placeholder={t("searchBroadcasts")} value={q} onChange={(e) => set("q", e.target.value)} className={clsx(inputClass, "ps-9")} />
              </div>
              <Select width="auto" aria-label={t("fPriority")} value={priority} onChange={(e) => set("priority", e.target.value)} options={[{ value: "", label: t("anyPriority") }, ...PRIORITIES.map((p) => ({ value: p, label: t(`pr_${p}`) }))]} />
              <Select width="auto" aria-label={t("statusLabel")} value={lane ? "" : status} onChange={(e) => set("status", e.target.value)} options={[{ value: "", label: t("anyStatus") }, ...BROADCAST_STATUSES.map((s) => ({ value: s, label: t(`st_${s}`) }))]} />
              <div className="ms-auto max-md:hidden">
                <DeliveryLegend />
              </div>
            </div>
            {list.length === 0 ? (
              <EmptyState icon={Megaphone} title={all.length ? t("noMatchingBroadcasts") : t("noBroadcastsYet")} description={all.length ? t("noMatchingContactsBody") : t("noBroadcastsBody")} />
            ) : (
              <ul className="divide-y divide-line">
                {rows.map((b) => (
                  <li key={b.id} className="grid gap-x-6 gap-y-2 px-4 py-3.5 md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)]">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <PriorityBadge priority={b.priority} />
                        <Link to={`/broadcast/broadcasts/${b.id}`} className="min-w-0 truncate font-medium text-link hover:underline">
                          {b.title}
                        </Link>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                        <BroadcastStatusBadge status={b.status} />
                        <ChannelIcons channels={b.channels} />
                        <span>{b.status === "scheduled" ? t("scheduledFor", { when: fmt.dateTime(whenOf(b)) }) : fmt.dateTime(whenOf(b))}</span>
                        <span>{b.created_by}</span>
                      </div>
                    </div>
                    <div className="flex min-w-0 flex-col justify-center gap-1.5">
                      {b.totals.total > b.totals.cancelled ? (
                        <>
                          <DeliveryBar stats={b.totals} label={b.title} />
                          <div className="flex flex-wrap justify-between gap-x-3 text-xs tabular-nums text-fg-muted">
                            <span>{t("deliveredOf", { delivered: fmt.num(b.totals.delivered), total: fmt.num(b.totals.total - b.totals.cancelled) })}</span>
                            <span>
                              {fmt.pct(deliveryRate(b.totals))}%{b.totals.failed > 0 && ` · ${t("failedN", { count: b.totals.failed })}`}
                              {b.request_ack && ` · ${t("acksN", { count: b.acknowledged })}`}
                            </span>
                          </div>
                        </>
                      ) : (
                        <span className="text-xs text-fg-muted">{b.status === "pending_approval" ? t("waitingFor", { who: b.submitted_by }) : b.status === "cancelled" ? t("cancelledBeforeSending") : t("notSentYet")}</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {list.length > 0 && <Pager {...pager} noun={t("broadcastsNoun")} />}
          </section>
        </div>
      )}
    </>
  );
}
