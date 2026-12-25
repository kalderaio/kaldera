import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Megaphone } from "lucide-react";
import { buttonClass, EmptyState, ErrorState, Loading, PageHeader, Pager, Select, usePaged } from "@openkaldera/ui";
import { useBroadcasts } from "../api/hooks";
import { PRIORITIES, type Broadcast, type BroadcastStatus } from "../api/schemas";
import { deliveryRate } from "../model/delivery";
import { CELL, HEAD, ListPanel, SearchBox, StageFilter } from "../shared/list";
import { usePerms } from "../shared/perms";
import { BroadcastStatusBadge, ChannelIcons, DeliveryBar, DeliveryLegend, PriorityBadge } from "../shared/ui";
import { fmt, useBT } from "../text";

const LANES: { key: string; statuses: BroadcastStatus[]; tone?: "warn" | "bad" }[] = [
  { key: "draft", statuses: ["draft"] },
  { key: "pending_approval", statuses: ["pending_approval", "approved"], tone: "warn" },
  { key: "scheduled", statuses: ["scheduled"] },
  { key: "sending", statuses: ["sending"] },
  { key: "sent", statuses: ["sent"] },
  { key: "failed", statuses: ["failed", "cancelled"], tone: "bad" },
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
        <ListPanel
          label={t("broadcastsTitle")}
          stages={
            <StageFilter
              label={t("lifecycle")}
              all={all.length}
              value={status}
              onChange={(v) => set("status", v)}
              stages={LANES.map((l) => ({ key: l.key, label: t(`lane_${l.key as "draft"}`), count: all.filter((b) => l.statuses.includes(b.status)).length, tone: l.tone }))}
            />
          }
          filters={
            <>
              <SearchBox label={t("searchBroadcasts")} value={q} onChange={(v) => set("q", v)} />
              <Select width="auto" aria-label={t("fPriority")} value={priority} onChange={(e) => set("priority", e.target.value)} options={[{ value: "", label: t("anyPriority") }, ...PRIORITIES.map((p) => ({ value: p, label: t(`pr_${p}`) }))]} />
              <div className="ms-auto max-lg:hidden">
                <DeliveryLegend />
              </div>
            </>
          }
        >
          {list.length === 0 ? (
            <EmptyState icon={Megaphone} title={all.length ? t("noMatchingBroadcasts") : t("noBroadcastsYet")} description={all.length ? t("noMatchingContactsBody") : t("noBroadcastsBody")} />
          ) : (
            <div className="relative overflow-x-auto">
              <table aria-label={t("broadcastsTitle")} className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD}>{t("colBroadcast")}</th>
                    <th scope="col" className={clsx(HEAD, "max-lg:hidden")}>{t("fPriority")}</th>
                    <th scope="col" className={HEAD}>{t("statusLabel")}</th>
                    <th scope="col" className={clsx(HEAD, "max-xl:hidden")}>{t("sumChannels")}</th>
                    <th scope="col" className={clsx(HEAD, "max-md:hidden")}>{t("colWhen")}</th>
                    <th scope="col" className={clsx(HEAD, "w-[26%] max-md:hidden")}>{t("colDelivery")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((b) => (
                    <tr key={b.id} className="hover:bg-surface-2/60">
                      <th scope="row" className={clsx(CELL, "min-w-52")}>
                        <Link to={`/broadcast/broadcasts/${b.id}`} className="font-medium text-link hover:underline">
                          {b.title}
                        </Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                          <span className="lg:hidden"><PriorityBadge priority={b.priority} /></span>
                          <span>{b.created_by}</span>
                          <span className="md:hidden">{fmt.dateTime(whenOf(b))}</span>
                        </div>
                      </th>
                      <td className={clsx(CELL, "max-lg:hidden")}><PriorityBadge priority={b.priority} /></td>
                      <td className={clsx(CELL, "md:whitespace-nowrap")}><BroadcastStatusBadge status={b.status} /></td>
                      <td className={clsx(CELL, "max-xl:hidden")}><ChannelIcons channels={b.channels} /></td>
                      <td className={clsx(CELL, "whitespace-nowrap tabular-nums text-fg-muted max-md:hidden")}>{fmt.dateTime(whenOf(b))}</td>
                      <td className={clsx(CELL, "max-md:hidden")}>
                        <Delivery b={b} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list.length > 0 && <Pager {...pager} noun={t("broadcastsNoun")} />}
        </ListPanel>
      )}
    </>
  );
}

function Delivery({ b }: { b: Broadcast }) {
  const t = useBT();
  if (b.totals.total <= b.totals.cancelled)
    return <span className="text-xs text-fg-muted">{b.status === "pending_approval" ? t("waitingFor", { who: b.submitted_by }) : b.status === "cancelled" ? t("cancelledBeforeSending") : t("notSentYet")}</span>;
  return (
    <div className="flex flex-col gap-1">
      <DeliveryBar stats={b.totals} label={b.title} />
      <div className="flex flex-wrap justify-between gap-x-3 text-xs tabular-nums text-fg-muted">
        <span>
          {t("deliveredOf", { delivered: fmt.num(b.totals.delivered), total: fmt.num(b.totals.total - b.totals.cancelled) })} · {fmt.pct(deliveryRate(b.totals))}%
        </span>
        <span>
          {b.totals.failed > 0 && <span className="text-bad">{t("failedN", { count: b.totals.failed })}</span>}
          {b.totals.failed > 0 && b.request_ack && " · "}
          {b.request_ack && t("acksN", { count: b.acknowledged })}
        </span>
      </div>
    </div>
  );
}
