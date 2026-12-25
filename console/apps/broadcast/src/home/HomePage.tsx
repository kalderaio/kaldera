import { Link } from "react-router";
import { clsx } from "clsx";
import { Clock, Inbox, Megaphone, PlugZap, Send, ShieldCheck, Upload, type LucideIcon } from "lucide-react";
import { BarList, buttonClass, Container, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { useBroadcasts, useChannels, useDuplicates, useGroups, useSummary } from "../api/hooks";
import type { Broadcast, Channel, Summary } from "../api/schemas";
import { ChannelStatus, QuotaMeter } from "../channels/ChannelTile";
import { deliveryRate } from "../model/delivery";
import { usePerms } from "../shared/perms";
import { BroadcastStatusBadge, ChannelIcons, ChannelName, DeliveryBar, Figure, PriorityBadge } from "../shared/ui";
import { fmt, useBT } from "../text";

export function HomePage() {
  const t = useBT();
  const perms = usePerms();
  const summary = useSummary();
  const channels = useChannels();
  const broadcasts = useBroadcasts();
  const groups = useGroups();
  const failed = [summary, channels, broadcasts, groups].find((q) => q.isError);
  return (
    <>
      <PageHeader
        title={t("appName")}
        description={t("homeDescription")}
        actions={
          <>
            {perms.can("broadcast.contacts.update") && (
              <Link to="/broadcast/contacts/import" className={buttonClass("secondary")}>
                <Upload aria-hidden className="size-4" />
                {t("importContacts")}
              </Link>
            )}
            {perms.can("broadcast.messages.create") && (
              <Link to="/broadcast/compose" className={buttonClass("primary")}>
                <Megaphone aria-hidden className="size-4" />
                {t("newBroadcast")}
              </Link>
            )}
          </>
        }
      />
      {failed ? (
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      ) : !summary.data || !channels.data || !broadcasts.data || !groups.data ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-5">
          <Attention summary={summary.data} broadcasts={broadcasts.data} notReady={channels.data.filter((c) => c.status !== "connected").length} />
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Recent broadcasts={broadcasts.data} />
            <div className="flex min-w-0 flex-col gap-5">
              <Channels channels={channels.data} />
              <Quality summary={summary.data} />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Activity summary={summary.data} />
            <Container title={t("audienceByGroup")} actions={<Link to="/broadcast/groups" className="text-sm text-link hover:underline">{t("viewAll")}</Link>}>
              <BarList
                label={t("audienceByGroupLabel")}
                items={[...groups.data].sort((a, b) => b.member_count - a.member_count).map((g) => ({ key: g.id, label: g.display_name, count: g.member_count }))}
              />
            </Container>
          </div>
        </div>
      )}
    </>
  );
}

/** What waits on the operator, always in the same place: a zero is muted, not hidden. */
function Attention({ summary, broadcasts, notReady }: { summary: Summary; broadcasts: Broadcast[]; notReady: number }) {
  const t = useBT();
  const count = (s: Broadcast["status"]) => broadcasts.filter((b) => b.status === s).length;
  const items: { key: string; icon: LucideIcon; n: number; label: string; name: string; to: string; tone: "warn" | "info" | "bad" }[] = [
    { key: "a", icon: ShieldCheck, n: summary.pending_approval, label: t("lblApprovals"), name: t("attApprovals", { count: summary.pending_approval }), to: "/broadcast/broadcasts?status=pending_approval", tone: "warn" },
    { key: "r", icon: Inbox, n: summary.unhandled_replies, label: t("lblReplies"), name: t("attReplies", { count: summary.unhandled_replies }), to: "/broadcast/replies", tone: "warn" },
    { key: "s", icon: Send, n: count("sending"), label: t("lblSending"), name: t("attSending", { count: count("sending") }), to: "/broadcast/broadcasts?status=sending", tone: "info" },
    { key: "sc", icon: Clock, n: count("scheduled"), label: t("lblScheduled"), name: t("attScheduled", { count: count("scheduled") }), to: "/broadcast/broadcasts?status=scheduled", tone: "info" },
    { key: "c", icon: PlugZap, n: notReady, label: t("lblChannels"), name: t("attChannels", { count: notReady }), to: "/broadcast/channels", tone: "bad" },
  ];
  return (
    <section aria-label={t("attention")} className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <ul className="-mb-px -me-px grid grid-cols-[repeat(2,minmax(0,1fr))] sm:grid-cols-3 lg:grid-cols-5">
        {items.map((i) => (
          <li key={i.key} className="border-b border-e border-line">
            <Link to={i.to} aria-label={i.name} className="flex h-full items-center gap-3 px-4 py-3 hover:bg-surface-2 focus-visible:-outline-offset-2">
              <i.icon aria-hidden className={clsx("size-5 shrink-0", i.n === 0 ? "text-fg-subtle" : TONE[i.tone])} />
              <span className="min-w-0">
                <span className={clsx("type-figure block text-xl leading-6", i.n === 0 ? "text-fg-muted" : TONE[i.tone])}>{fmt.num(i.n)}</span>
                <span className="block text-xs text-fg-muted">{i.label}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const TONE = { warn: "text-warn", info: "text-info", bad: "text-bad" };

function Channels({ channels }: { channels: Channel[] }) {
  const t = useBT();
  return (
    <Container title={t("channelsHealth")} flush actions={<Link to="/broadcast/channels" className="text-sm text-link hover:underline">{t("viewAll")}</Link>}>
      <ul className="divide-y divide-line">
        {channels.map((c) => (
          <li key={c.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm sm:grid-cols-[7rem_minmax(0,1fr)_auto]">
            <ChannelName channel={c.id} className="font-medium text-fg" />
            <div className="min-w-0 max-sm:order-last max-sm:col-span-2">
              {c.status === "connected" ? <QuotaMeter channel={c} /> : <span className="text-xs text-fg-muted">{c.status_detail || t("noSender")}</span>}
            </div>
            <span className="flex flex-col items-end gap-0.5">
              <ChannelStatus channel={c} />
              {c.provider === "simulated" && (
                <span className="text-xs text-fg-muted" title={t("simulatedHint")}>
                  {t("simulated")}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Container>
  );
}

function Recent({ broadcasts }: { broadcasts: Broadcast[] }) {
  const t = useBT();
  const list = [...broadcasts].sort((a, b) => Date.parse(b.sent_at ?? b.updated_at) - Date.parse(a.sent_at ?? a.updated_at)).slice(0, 7);
  return (
    <Container title={t("recentBroadcasts")} flush actions={<Link to="/broadcast/broadcasts" className="text-sm text-link hover:underline">{t("viewAll")}</Link>}>
      {list.length === 0 ? (
        <EmptyState icon={Megaphone} title={t("noBroadcastsYet")} description={t("noBroadcastsBody")} />
      ) : (
        <ul className="divide-y divide-line">
          {list.map((b) => (
            <li key={b.id} className="grid gap-x-5 gap-y-1.5 px-5 py-2.5 md:grid-cols-[minmax(0,1fr)_12rem] md:items-center">
              <div className="min-w-0">
                <Link to={`/broadcast/broadcasts/${b.id}`} className="block truncate text-sm font-medium text-link hover:underline">
                  {b.title}
                </Link>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                  <PriorityBadge priority={b.priority} />
                  <ChannelIcons channels={b.channels} />
                  {b.sent_at && <span className="tabular-nums">{fmt.dateTime(b.scheduled_at ?? b.sent_at)}</span>}
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="flex flex-wrap items-center justify-between gap-x-2">
                  <BroadcastStatusBadge status={b.status} />
                  {b.totals.total > b.totals.cancelled && <span className="text-xs tabular-nums text-fg-muted">{fmt.pct(deliveryRate(b.totals))}%</span>}
                </span>
                {b.totals.total > b.totals.cancelled && (
                  <>
                    <DeliveryBar stats={b.totals} label={b.title} height="h-1.5" />
                    <span className="text-xs tabular-nums text-fg-muted">{t("deliveredOf", { delivered: fmt.num(b.totals.delivered), total: fmt.num(b.totals.total - b.totals.cancelled) })}</span>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Container>
  );
}

function Activity({ summary }: { summary: Summary }) {
  const t = useBT();
  const max = Math.max(1, ...summary.daily.map((d) => d.sent));
  const sent = summary.daily.reduce((n, d) => n + d.sent, 0);
  const failed = summary.daily.reduce((n, d) => n + d.failed, 0);
  return (
    <Container title={t("messages14d")}>
      <div className="mb-4 grid grid-cols-2 gap-4">
        <Figure label={t("contactsFigure")} value={fmt.num(summary.contacts)} hint={t("orgsHint", { count: summary.organisations })} />
        <Figure label={t("deliveryRate")} value={`${fmt.pct(summary.delivery_rate_30d)}%`} tone={summary.delivery_rate_30d >= 0.9 ? "ok" : "warn"} hint={t("broadcasts30", { count: summary.broadcasts_30d })} />
      </div>
      <div role="img" aria-label={t("messagesChart", { sent, failed })} className="flex h-24 items-end gap-1">
        {summary.daily.map((d) => (
          <div key={d.day} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${fmt.date(d.day)}: ${d.sent}`}>
            <div className="w-full rounded-t-sm bg-bad" style={{ height: `${(100 * d.failed) / max}%` }} />
            <div className="w-full rounded-b-sm bg-accent/70" style={{ height: `${(100 * (d.sent - d.failed)) / max}%`, minHeight: d.sent ? 2 : 0 }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-fg-muted">
        <span>{fmt.date(summary.daily[0]?.day ?? Date.now())}</span>
        <span>{fmt.date(summary.daily[summary.daily.length - 1]?.day ?? Date.now())}</span>
      </div>
      <ul aria-hidden className="mt-2 flex gap-4 text-xs text-fg-muted">
        <li className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm bg-accent/70" />
          {t("sentLegend")}
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm bg-bad" />
          {t("failedLegend")}
        </li>
      </ul>
    </Container>
  );
}

function Quality({ summary }: { summary: Summary }) {
  const t = useBT();
  const dups = useDuplicates();
  const rows = [
    { key: "missing_consent", label: t("dqMissingConsent"), count: summary.missing_consent, to: "/broadcast/contacts?quality=missing_consent" },
    { key: "no_address", label: t("dqNoAddress"), count: summary.missing_address, to: "/broadcast/contacts?quality=no_address" },
    { key: "opted_out", label: t("dqOptedOut"), count: summary.opted_out, to: "/broadcast/contacts?quality=opted_out" },
    { key: "dups", label: t("dqDuplicates"), count: dups.data?.length ?? 0, to: "/broadcast/contacts/duplicates" },
  ];
  return (
    <Container title={t("dataQuality")} flush>
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-3 px-5 py-2 text-sm">
            <span className={clsx("type-figure w-10 shrink-0 text-end text-lg", r.count ? "text-warn" : "text-fg-muted")}>{fmt.num(r.count)}</span>
            <span className="min-w-0 flex-1 text-fg">{r.label}</span>
            {r.count > 0 && (
              <Link to={r.to} className="shrink-0 text-link hover:underline" aria-label={`${t("dqReview")}: ${r.label}`}>
                {t("dqReview")}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </Container>
  );
}
