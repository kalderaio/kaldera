import type { ReactNode } from "react";
import { clsx } from "clsx";
import type { AudiencePreview, BroadcastInput } from "../api/schemas";
import { CHANNEL_HUE, CHANNEL_ICON } from "../shared/ui";
import { fmt, useBT } from "../text";

/** The broadcast's reach at a glance, updated as the audience and channels change. */
export function SummaryStrip({ draft, preview, loading }: { draft: BroadcastInput; preview: AudiencePreview | null; loading: boolean }) {
  const t = useBT();
  const cost = Object.values(preview?.channels ?? {}).reduce((n, r) => n + (r?.cost ?? 0), 0);
  return (
    <section aria-label={t("summary")} aria-live="polite" aria-busy={loading} className={clsx("border-t border-line px-5 py-2.5", loading && "opacity-80")}>
      <dl className="flex flex-wrap items-baseline gap-x-8 gap-y-1 text-sm">
        <Fig label={t("sumContacts")}>{preview ? fmt.num(preview.contacts) : "—"}</Fig>
        <Fig label={t("sumMessages")}>{preview ? fmt.num(preview.recipients) : "—"}</Fig>
        <Fig label={t("sumUnreachable")} warn={!!preview?.unreachable}>{preview ? fmt.num(preview.unreachable) : "—"}</Fig>
        <Fig label={t("sumCost")}>{preview ? (cost ? fmt.money(cost, preview.currency || "IDR") : t("free")) : "—"}</Fig>
        <Fig label={t("sumPerChannel")}>
          {draft.channels.length === 0 ? (
            <span className="font-normal text-fg-muted">{t("sumNoChannels")}</span>
          ) : (
            <span className="inline-flex flex-wrap gap-x-4 gap-y-1">
              {draft.channels.map((c) => {
                const Icon = CHANNEL_ICON[c];
                const r = preview?.channels[c];
                return (
                  <span key={c} title={t(`ch_${c}`)} className="inline-flex items-center gap-1.5">
                    <Icon aria-hidden className="size-4" style={{ color: CHANNEL_HUE[c] }} />
                    <span className="sr-only">{t(`ch_${c}`)}</span>
                    {r ? fmt.num(r.reachable) : "—"}
                  </span>
                );
              })}
            </span>
          )}
        </Fig>
      </dl>
    </section>
  );
}

function Fig({ label, warn, children }: { label: string; warn?: boolean; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className={clsx("font-semibold tabular-nums", warn ? "text-warn" : "text-fg")}>{children}</dd>
    </div>
  );
}
