import { clsx } from "clsx";
import type { ReactNode } from "react";
import { FlaskConical } from "lucide-react";
import { Status } from "@openkaldera/ui";
import type { Channel } from "../api/schemas";
import { CHANNEL_HUE, CHANNEL_ICON } from "../shared/ui";
import { fmt, useBT } from "../text";

const STATUS_TONE = { connected: "ok", not_configured: "neutral", error: "bad" } as const;

export function ChannelStatus({ channel }: { channel: Channel }) {
  const t = useBT();
  return <Status tone={STATUS_TONE[channel.status]}>{t(`status_${channel.status}`)}</Status>;
}

/** Share of the daily quota used, turning amber past 70% and red past 90%. */
export function QuotaMeter({ channel }: { channel: Channel }) {
  const t = useBT();
  const ratio = channel.daily_quota > 0 ? Math.min(1, channel.used_today / channel.daily_quota) : 0;
  const tone = ratio >= 0.9 ? "var(--c-bad)" : ratio >= 0.7 ? "var(--c-warn)" : "var(--c-ok)";
  return (
    <div className="flex flex-col gap-1">
      <div
        role="meter"
        aria-label={t("quotaLabel", { channel: t(`ch_${channel.id}`) })}
        aria-valuemin={0}
        aria-valuemax={channel.daily_quota}
        aria-valuenow={channel.used_today}
        aria-valuetext={t("quotaToday", { used: fmt.num(channel.used_today), quota: fmt.num(channel.daily_quota) })}
        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
      >
        <div className="h-full rounded-full" style={{ width: `${ratio * 100}%`, background: tone, minWidth: channel.used_today ? 3 : 0 }} />
      </div>
      <div className="text-xs tabular-nums text-fg-muted">{t("quotaToday", { used: fmt.num(channel.used_today), quota: fmt.num(channel.daily_quota) })}</div>
    </div>
  );
}

/** The channel's messages are only simulated: nothing reaches anyone. */
export function SimulatedBadge() {
  const t = useBT();
  return (
    <span title={t("simulatedHint")} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed border-line px-2 py-0.5">
      <FlaskConical aria-hidden className="size-3" />
      {t("simulated")}
      <span className="sr-only">: {t("simulatedHint")}</span>
    </span>
  );
}

export function ChannelTile({ channel, footer, headingLevel = 3 }: { channel: Channel; footer?: ReactNode; headingLevel?: 2 | 3 }) {
  const t = useBT();
  const Icon = CHANNEL_ICON[channel.id];
  const H = `h${headingLevel}` as "h2" | "h3";
  return (
    <li
      className={clsx(
        "flex min-w-0 flex-col gap-3 rounded-xl border bg-surface p-4 shadow-card",
        channel.status === "error" ? "border-bad/50" : channel.status === "not_configured" ? "border-dashed border-line" : "border-line",
      )}
    >
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg" style={{ background: `color-mix(in srgb, ${CHANNEL_HUE[channel.id]} 14%, transparent)` }}>
          <Icon aria-hidden className="size-5" style={{ color: CHANNEL_HUE[channel.id] }} />
        </span>
        <H className="type-subheading min-w-0 flex-1 truncate text-fg">{t(`ch_${channel.id}`)}</H>
        <ChannelStatus channel={channel} />
      </div>
      <div className="-mt-1 flex min-w-0 items-center gap-2 text-xs text-fg-muted">
        <span className="min-w-0 flex-1 truncate" title={channel.sender}>
          {channel.sender || t("noSender")}
        </span>
        {channel.provider === "simulated" && <SimulatedBadge />}
      </div>
      {channel.status === "connected" ? <QuotaMeter channel={channel} /> : channel.status_detail ? <p className="text-xs text-fg-muted">{channel.status_detail}</p> : null}
      {footer}
    </li>
  );
}
