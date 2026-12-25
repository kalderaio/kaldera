import { Link } from "react-router";
import { clsx } from "clsx";
import { CheckCircle2, Clock, Inbox, Megaphone, PlugZap, Send, ShieldCheck, Upload, type LucideIcon } from "lucide-react";
import { BarList, buttonClass, Container, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { useBroadcasts, useChannels, useDuplicates, useGroups, useSummary } from "../api/hooks";
import type { Broadcast, Summary } from "../api/schemas";
import { ChannelTile } from "../channels/ChannelTile";
import { deliveryRate } from "../model/delivery";
import { usePerms } from "../shared/perms";
import { BroadcastStatusBadge, ChannelIcons, DeliveryBar, Figure, PriorityBadge } from "../shared/ui";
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
        <div className="flex flex-col gap-6">
          <Attention summary={summary.data} broadcasts={broadcasts.data} notReady={channels.data.filter((c) => c.status !== "connected").length} />
          <section aria-labelledby="ch-health">
            <h2 id="ch-health" className="type-heading mb-3 text-fg">
              {t("channelsHealth")}
            </h2>
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {channels.data.map((c) => (
                <ChannelTile key={c.id} channel={c} />
              ))}
            </ul>
          </section>
          <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Recent broadcasts={broadcasts.data} />
            <div className="flex min-w-0 flex-col gap-6">
              <Activity summary={summary.data} />
              <Container title={t("audienceByGroup")} actions={<Link to="/broadcast/groups" className="text-sm text-link hover:underline">{t("viewAll")}</Link>}>
                <BarList
                  label={t("audienceByGroupLabel")}
                  items={[...groups.data].sort((a, b) => b.member_count - a.member_count).map((g) => ({ key: g.id, label: g.display_name, count: g.member_count }))}
                />
              </Container>
              <Quality summary={summary.data} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Attention({ summary, broadcasts, notReady }: { summary: Summary; broadcasts: Broadcast[]; notReady: number }) {
  const t = useBT();
  const sending = broadcasts.filter((b) => b.status === "sending").length;
  const scheduled = broadcasts.filter((b) => b.status === "scheduled").length;
  const items: { key: string; icon: LucideIcon; text: string; to: string; tone: "warn" | "info" | "bad" }[] = [];
  if (summary.pending_approval) items.push({ key: "a", icon: ShieldCheck, text: t("attApprovals", { count: summary.pending_approval }), to: "/broadcast/broadcasts?status=pending_approval", tone: "warn" });
  if (summary.unhandled_replies) items.push({ key: "r", icon: Inbox, text: t("attReplies", { count: summary.unhandled_replies }), to: "/broadcast/replies", tone: "info" });
  if (sending) items.push({ key: "s", icon: Send, text: t("attSending", { count: sending }), to: "/broadcast/broadcasts?status=sending", tone: "info" });
  if (scheduled) items.push({ key: "sc", icon: Clock, text: t("attScheduled", { count: scheduled }), to: "/broadcast/broadcasts?status=scheduled", tone: "info" });
  if (notReady) items.push({ key: "c", icon: PlugZap, text: t("attChannels", { count: notReady }), to: "/broadcast/channels", tone: "bad" });
  if (items.length === 0)
    return (
      <p role="status" className="flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-fg">
        <CheckCircle2 aria-hidden className="size-5 text-ok" />
        {t("allClear")}
      </p>
    );
  return (
    <section aria-label={t("attention")}>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
        {items.map((i) => (
          <li key={i.key}>
            <Link
              to={i.to}
              className={clsx(
                "flex h-full items-center gap-3 rounded-xl border px-4 py-3 text-sm font-medium text-fg shadow-card hover:bg-surface-2",
                i.tone === "warn" ? "border-warn/40 bg-warn-soft" : i.tone === "bad" ? "border-bad/40 bg-bad-soft" : "border-line bg-surface",
              )}
            >
              <i.icon aria-hidden className={clsx("size-5 shrink-0", i.tone === "warn" ? "text-warn" : i.tone === "bad" ? "text-bad" : "text-info")} />
              {i.text}
            </Link>
          </li>
        ))}
      </ul>
    </section>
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
            <li key={b.id} className="flex flex-col gap-2 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <PriorityBadge priority={b.priority} />
                <Link to={`/broadcast/broadcasts/${b.id}`} className="min-w-0 flex-1 truncate font-medium text-link hover:underline">
                  {b.title}
                </Link>
                <BroadcastStatusBadge status={b.status} />
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
                <ChannelIcons channels={b.channels} />
                <span>{b.sent_at ? fmt.dateTime(b.scheduled_at ?? b.sent_at) : t("notSentYet")}</span>
                {b.totals.total > 0 && (
                  <span className="tabular-nums">
                    {t("deliveredOf", { delivered: fmt.num(b.totals.delivered), total: fmt.num(b.totals.total - b.totals.cancelled) })} · {fmt.pct(deliveryRate(b.totals))}%
                  </span>
                )}
              </div>
              {b.totals.total > 0 && <DeliveryBar stats={b.totals} label={b.title} />}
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
          <li key={r.key} className="flex items-center gap-3 px-5 py-2.5 text-sm">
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
