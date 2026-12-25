import { useMemo } from "react";
import { BarList, Container } from "@openkaldera/ui";
import type { Broadcast, Recipient } from "../api/schemas";
import { CHANNEL_KINDS } from "../api/schemas";
import { deliveryRate } from "../model/delivery";
import { CHANNEL_HUE, CHANNEL_ICON, Figure } from "../shared/ui";
import { fmt, useBT } from "../text";

export function KeyFigures({ b }: { b: Broadcast }) {
  const t = useBT();
  const s = b.totals;
  const denom = Math.max(1, s.total - s.cancelled);
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-line bg-surface px-5 py-4 shadow-card sm:grid-cols-3 lg:grid-cols-6">
      <Figure label={t("kRecipients")} value={fmt.num(s.total)} hint={s.excluded ? t("kLeftOut", { count: s.excluded }) : undefined} />
      <Figure label={t("kDelivered")} value={`${fmt.pct(deliveryRate(s))}%`} tone={deliveryRate(s) >= 0.9 ? "ok" : s.total ? "warn" : undefined} hint={fmt.num(s.delivered)} />
      <Figure label={t("kRead")} value={`${fmt.pct(s.read / denom)}%`} hint={fmt.num(s.read)} />
      <Figure label={t("kFailed")} value={fmt.num(s.failed)} tone={s.failed ? "bad" : undefined} />
      <Figure label={t("kQueued")} value={fmt.num(s.queued + (s.sent - s.delivered - s.failed))} tone={s.queued ? "info" : undefined} />
      <Figure label={t("kAcknowledged")} value={b.request_ack ? fmt.num(b.acknowledged) : "—"} hint={b.request_ack ? t("kReplies", { count: b.replies }) : t("kNoAck")} />
    </div>
  );
}

/** For each channel: how many were sent, delivered and read, out of all its recipients, with failures beside. */
export function Funnel({ b }: { b: Broadcast }) {
  const t = useBT();
  const rows = CHANNEL_KINDS.filter((c) => b.stats[c] && b.stats[c]!.total > 0);
  if (!rows.length) return null;
  const steps = ["total", "sent", "delivered", "read"] as const;
  return (
    <Container title={t("funnelTitle")} description={t("funnelHint")}>
      <div className="flex flex-col gap-5">
        {rows.map((c) => {
          const s = b.stats[c]!;
          const Icon = CHANNEL_ICON[c];
          return (
            <div key={c} className="grid gap-3 lg:grid-cols-[8rem_minmax(0,1fr)]">
              <div className="flex items-center gap-2 text-sm font-medium text-fg">
                <Icon aria-hidden className="size-4" style={{ color: CHANNEL_HUE[c] }} />
                {t(`ch_${c}`)}
              </div>
              <ol aria-label={t("funnelOf", { channel: t(`ch_${c}`) })} className="grid grid-cols-5 gap-2">
                {steps.map((k, i) => (
                  <FunnelStep key={k} label={k === "total" ? t("fnTotal") : k === "read" && c === "email" ? t("rs_read_email") : t(`rs_${k}`)} value={s[k]} of={s.total} color={CHANNEL_HUE[c]} strength={1 - i * 0.2} na={k === "read" && c === "sms"} />
                ))}
                <FunnelStep label={t("rs_failed")} value={s.failed} of={s.total} color="var(--c-bad)" strength={1} />
              </ol>
            </div>
          );
        })}
      </div>
    </Container>
  );
}

function FunnelStep({ label, value, of, color, strength, na }: { label: string; value: number; of: number; color: string; strength: number; na?: boolean }) {
  const t = useBT();
  const pct = of ? value / of : 0;
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <span className="truncate text-xs text-fg-muted">{label}</span>
      <span className="relative h-10 overflow-hidden rounded-md bg-surface-2">
        <span className="absolute inset-x-0 bottom-0" style={{ height: `${na ? 0 : pct * 100}%`, background: `color-mix(in srgb, ${color} ${Math.round(strength * 100)}%, var(--c-surface))` }} />
      </span>
      <span className="text-sm tabular-nums text-fg">{na ? <span className="text-xs text-fg-muted">{t("noReadReceipts")}</span> : fmt.num(value)}</span>
    </li>
  );
}

/** Cumulative delivered, read and failed messages over time since the broadcast started. */
export function DeliveryOverTime({ recipients, start }: { recipients: Recipient[]; start: number }) {
  const t = useBT();
  const series = useMemo(() => {
    const ev = { delivered: [] as number[], read: [] as number[], failed: [] as number[] };
    for (const r of recipients)
      for (const e of r.events) {
        if (e.status === "delivered" || e.status === "read" || e.status === "failed") ev[e.status].push(Date.parse(e.at));
      }
    for (const k of Object.keys(ev) as (keyof typeof ev)[]) ev[k].sort((a, b) => a - b);
    const end = Math.max(start + 60_000, ...ev.delivered, ...ev.read, ...ev.failed);
    return { ev, end };
  }, [recipients, start]);
  const total = recipients.length;
  if (!total || series.ev.delivered.length + series.ev.failed.length === 0) return null;
  const W = 600;
  const H = 160;
  const x = (ms: number) => ((ms - start) / (series.end - start)) * W;
  const y = (n: number) => H - (n / total) * H;
  const path = (times: number[]) => {
    let d = `M0,${H}`;
    times.forEach((tm, i) => (d += ` L${x(tm).toFixed(1)},${y(i).toFixed(1)} L${x(tm).toFixed(1)},${y(i + 1).toFixed(1)}`));
    return d + ` L${W},${y(times.length).toFixed(1)}`;
  };
  const lines = [
    { key: "delivered", color: "var(--c-ok)", label: t("rs_delivered"), n: series.ev.delivered.length },
    { key: "read", color: "var(--c-accent)", label: t("rs_read"), n: series.ev.read.length },
    { key: "failed", color: "var(--c-bad)", label: t("rs_failed"), n: series.ev.failed.length },
  ] as const;
  const span = series.end - start;
  return (
    <Container title={t("overTimeTitle")} description={t("overTimeHint", { total })}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-40 w-full overflow-visible" role="img" aria-label={t("overTimeLabel", { delivered: series.ev.delivered.length, read: series.ev.read.length, failed: series.ev.failed.length, total, span: fmt.num(Math.round(span / 60_000)) })} preserveAspectRatio="none">
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <line key={f} x1={0} x2={W} y1={H - f * H} y2={H - f * H} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        {lines.map((l) => (
          <path key={l.key} d={path(series.ev[l.key])} fill="none" stroke={l.color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <div className="mt-1 flex justify-between text-xs tabular-nums text-fg-muted">
        <span>{fmt.time(start)}</span>
        <span>{t("minutesAfter", { n: fmt.num(Math.round(span / 60_000)) })}</span>
      </div>
      <ul aria-hidden className="mt-2 flex flex-wrap gap-4 text-xs text-fg-muted">
        {lines.map((l) => (
          <li key={l.key} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4" style={{ background: l.color }} />
            {l.label} {fmt.num(l.n)}
          </li>
        ))}
      </ul>
    </Container>
  );
}

export function FailureReasons({ recipients }: { recipients: Recipient[] }) {
  const t = useBT();
  const counts = new Map<string, number>();
  for (const r of recipients) if (r.status === "failed") counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
  if (counts.size === 0) return null;
  return (
    <Container title={t("failuresTitle")} description={t("failuresHint")}>
      <BarList label={t("failuresTitle")} items={[...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, label: t(`fail_${k as "unreachable"}`), count: n }))} />
    </Container>
  );
}

