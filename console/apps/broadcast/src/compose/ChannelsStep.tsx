import { clsx } from "clsx";
import { Container, ErrorState, Loading, Toggle } from "@openkaldera/ui";
import { useAudiencePreview, useChannels } from "../api/hooks";
import { CHANNEL_KINDS, EXCLUSION_REASONS, type AudiencePreview, type BroadcastInput, type ChannelKind } from "../api/schemas";
import { ChannelStatus } from "../channels/ChannelTile";
import { CHANNEL_HUE, CHANNEL_ICON } from "../shared/ui";
import { fmt, useBT } from "../text";

const EX_COLOR = { no_address: "var(--c-surface-2)", opted_out: "var(--c-bad)", no_opt_in: "color-mix(in srgb, var(--c-warn) 55%, var(--c-surface))", suppressed: "var(--c-fg-subtle)" } as const;

export function ChannelsStep({ draft, onChange }: { draft: BroadcastInput; onChange: (d: BroadcastInput) => void }) {
  const t = useBT();
  const channels = useChannels();
  // Reach on every channel, chosen or not, so the choice is made seeing what each would reach.
  const all = useAudiencePreview({ audience: draft.audience, channels: [...CHANNEL_KINDS], content: draft.content, language_mode: draft.language_mode });
  const preview: AudiencePreview | null = all.data ?? null;
  if (channels.isPending) return <Loading />;
  if (channels.isError) return <ErrorState error={channels.error} onRetry={() => channels.refetch()} />;
  const toggle = (c: ChannelKind) => onChange({ ...draft, channels: draft.channels.includes(c) ? draft.channels.filter((x) => x !== c) : CHANNEL_KINDS.filter((k) => k === c || draft.channels.includes(k)) });
  const total = preview?.contacts ?? 0;
  return (
    <div className="flex flex-col gap-6">
      <fieldset>
        <legend className="sr-only">{t("step_channels")}</legend>
        <ul className="grid gap-4 md:grid-cols-2">
          {channels.data.map((ch) => {
            const on = draft.channels.includes(ch.id);
            const ready = ch.status === "connected";
            const Icon = CHANNEL_ICON[ch.id];
            const r = preview?.channels[ch.id];
            return (
              <li key={ch.id}>
                <label className={clsx("flex h-full flex-col gap-3 rounded-xl border p-4 shadow-card", !ready ? "cursor-not-allowed border-dashed border-line opacity-70" : on ? "cursor-pointer border-accent bg-accent-soft/40 ring-1 ring-accent" : "cursor-pointer border-line bg-surface hover:bg-surface-2")}>
                  <span className="flex items-center gap-3">
                    <input type="checkbox" className="size-4 accent-accent" checked={on} disabled={!ready && !on} onChange={() => toggle(ch.id)} />
                    <Icon aria-hidden className="size-5" style={{ color: CHANNEL_HUE[ch.id] }} />
                    <span className="flex-1 font-semibold text-fg">{t(`ch_${ch.id}`)}</span>
                    <ChannelStatus channel={ch} />
                  </span>
                  {ready && (
                    <>
                      {r ? (
                        <>
                          <span className="flex items-baseline gap-2">
                            <span className="type-figure text-2xl text-fg">{fmt.num(r.reachable)}</span>
                            <span className="text-sm text-fg-muted">{t("reachableOf", { total })}</span>
                          </span>
                          <span role="img" aria-label={t("reachBarLabel", { channel: t(`ch_${ch.id}`), reachable: r.reachable, total })} className="flex h-2 overflow-hidden rounded-full bg-surface-2">
                            {total > 0 && <span style={{ width: `${(100 * r.reachable) / total}%`, background: CHANNEL_HUE[ch.id] }} />}
                            {EXCLUSION_REASONS.map((x) => (r[x] ? <span key={x} style={{ width: `${(100 * r[x]) / total}%`, background: EX_COLOR[x] }} /> : null))}
                          </span>
                          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted">
                            {EXCLUSION_REASONS.filter((x) => r[x] > 0).map((x) => (
                              <li key={x} className="inline-flex items-center gap-1" title={t(`exd_${x}`)}>
                                <span aria-hidden className="inline-block size-2 rounded-sm border border-line" style={{ background: EX_COLOR[x] }} />
                                {t(`ex_${x}`)} {r[x]}
                              </li>
                            ))}
                          </ul>
                          <span className="text-xs text-fg-muted">
                            {t("quotaLeft", { left: fmt.num(r.quota_remaining) })} · {ch.cost_per_message ? t("costEach", { cost: fmt.money(ch.cost_per_message, ch.currency) }) : t("free")}
                            {ch.requires_opt_in && ` · ${t("optInRequired")}`}
                          </span>
                        </>
                      ) : (
                        <span className="text-sm text-fg-muted">{t("pickAudienceFirst")}</span>
                      )}
                    </>
                  )}
                  {!ready && <span className="text-sm text-fg-muted">{t("channelNotReady")}</span>}
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>
      <Container title={t("deliveryOptions")}>
        <div className="flex flex-col gap-4">
          <div>
            <Toggle checked={draft.fallback_sms} disabled={!draft.channels.some((c) => c === "whatsapp" || c === "telegram")} onChange={(v) => onChange({ ...draft, fallback_sms: v })}>
              {t("fallbackSms")}
            </Toggle>
            <p className="mt-1 text-xs text-fg-muted">{t("fallbackSmsHint")}</p>
          </div>
          <div>
            <Toggle checked={draft.request_ack} onChange={(v) => onChange({ ...draft, request_ack: v })}>
              {t("requestAck")}
            </Toggle>
            <p className="mt-1 text-xs text-fg-muted">{t("requestAckHint")}</p>
          </div>
        </div>
      </Container>
    </div>
  );
}
