import { clsx } from "clsx";
import type { AudiencePreview, BroadcastInput } from "../api/schemas";
import { CHANNEL_HUE, CHANNEL_ICON } from "../shared/ui";
import { fmt, useBT } from "../text";

/** The broadcast's reach at a glance, updated as the audience and channels change. */
export function SummaryStrip({ draft, preview, loading }: { draft: BroadcastInput; preview: AudiencePreview | null; loading: boolean }) {
  const t = useBT();
  const cost = Object.values(preview?.channels ?? {}).reduce((n, r) => n + (r?.cost ?? 0), 0);
  return (
    <section aria-label={t("summary")} aria-live="polite" aria-busy={loading} className={clsx("mb-6 grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-line bg-surface px-5 py-4 shadow-card sm:grid-cols-4 lg:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,2fr)]", loading && "opacity-80")}>
      <Fig label={t("sumContacts")} value={preview ? fmt.num(preview.contacts) : "—"} />
      <Fig label={t("sumMessages")} value={preview ? fmt.num(preview.recipients) : "—"} />
      <Fig label={t("sumUnreachable")} value={preview ? fmt.num(preview.unreachable) : "—"} tone={preview?.unreachable ? "warn" : undefined} />
      <Fig label={t("sumCost")} value={preview ? (cost ? fmt.money(cost, preview.currency || "IDR") : t("free")) : "—"} />
      <div className="col-span-2 sm:col-span-4 lg:col-span-1">
        <div className="type-eyebrow">{t("sumPerChannel")}</div>
        {draft.channels.length === 0 ? (
          <p className="mt-1.5 text-sm text-fg-muted">{t("sumNoChannels")}</p>
        ) : (
          <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
            {draft.channels.map((c) => {
              const Icon = CHANNEL_ICON[c];
              const r = preview?.channels[c];
              return (
                <li key={c} className="inline-flex items-center gap-1.5 text-sm tabular-nums text-fg">
                  <Icon aria-hidden className="size-4" style={{ color: CHANNEL_HUE[c] }} />
                  <span className="sr-only">{t(`ch_${c}`)}</span>
                  {r ? fmt.num(r.reachable) : "—"}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function Fig({ label, value, tone }: { label: string; value: string; tone?: "warn" }) {
  return (
    <div className="min-w-0">
      <div className="type-eyebrow">{label}</div>
      <div className={clsx("type-figure mt-1 text-xl", tone === "warn" ? "text-warn" : "text-fg")}>{value}</div>
    </div>
  );
}
