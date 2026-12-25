import { clsx } from "clsx";
import { Ban, Check, Minus } from "lucide-react";
import type { ChannelKind, Contact } from "../api/schemas";
import { CHANNEL_KINDS } from "../api/schemas";
import { addressFor, validAddress } from "../model/address";
import { CHANNEL_ICON } from "../shared/ui";
import { useBT } from "../text";

export type Reach = "in" | "out" | "unknown" | "none";

export function reachOf(c: Contact, ch: ChannelKind): Reach {
  if (!validAddress(ch, addressFor(c, ch))) return "none";
  const s = c.consent[ch]?.status;
  return s === "opted_in" ? "in" : s === "opted_out" ? "out" : "unknown";
}

const MARK = {
  in: { icon: Check, cls: "text-ok" },
  out: { icon: Ban, cls: "text-bad" },
  unknown: { icon: Minus, cls: "text-fg-subtle" },
} as const;

/** Each channel a contact can be reached on, with the consent recorded there. Channels without an address are left out. */
export function ReachIcons({ contact }: { contact: Contact }) {
  const t = useBT();
  const items = CHANNEL_KINDS.map((ch) => ({ ch, r: reachOf(contact, ch) })).filter((x) => x.r !== "none");
  if (items.length === 0) return <span className="text-xs text-warn">{t("noChannels")}</span>;
  return (
    <ul className="flex flex-nowrap items-center gap-1.5" aria-label={t("reachOf", { name: contact.display_name })}>
      {items.map(({ ch, r }) => {
        const Icon = CHANNEL_ICON[ch];
        const m = MARK[r as Exclude<Reach, "none">];
        const label = `${t(`ch_${ch}`)}: ${r === "in" ? t("consentIn") : r === "out" ? t("consentOut") : t("consentNone")}`;
        return (
          <li key={ch} title={label} className={clsx("relative inline-flex size-7 items-center justify-center rounded-md border", r === "out" ? "border-bad/40 bg-bad-soft" : r === "in" ? "border-ok/30 bg-ok-soft" : "border-line bg-surface-2")}>
            <Icon aria-hidden className={clsx("size-3.5", r === "out" ? "text-bad" : r === "in" ? "text-ok" : "text-fg-muted")} />
            <m.icon aria-hidden className={clsx("absolute -bottom-1 -end-1 size-3 rounded-full bg-surface", m.cls)} />
            <span className="sr-only">{label}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** For each channel: how many contacts opted in, have no record, opted out, or have no address. */
export function ReachStrip({ contacts, title }: { contacts: Contact[]; title?: string }) {
  const t = useBT();
  const total = Math.max(1, contacts.length);
  const parts = [
    { key: "in", label: t("consentIn"), color: "var(--c-ok)" },
    { key: "unknown", label: t("consentNone"), color: "color-mix(in srgb, var(--c-warn) 55%, var(--c-surface))" },
    { key: "out", label: t("consentOut"), color: "var(--c-bad)" },
    { key: "none", label: t("ex_no_address"), color: "var(--c-surface-2)" },
  ] as const;
  const legend = (
    <ul aria-hidden className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
      {parts.map((p) => (
        <li key={p.key} className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm border border-line" style={{ background: p.color }} />
          {p.label}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="@container flex flex-col gap-3">
      {title && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 className="type-subheading text-fg">{title}</h2>
          {legend}
        </div>
      )}
      <ul className="grid gap-x-6 gap-y-3 @md:grid-cols-2 @3xl:grid-cols-4">
        {CHANNEL_KINDS.map((ch) => {
          const counts = { in: 0, out: 0, unknown: 0, none: 0 };
          for (const c of contacts) counts[reachOf(c, ch)] += 1;
          const Icon = CHANNEL_ICON[ch];
          const name = `${t(`ch_${ch}`)}: ${parts.map((p) => `${p.label} ${counts[p.key]}`).join(", ")}`;
          return (
            <li key={ch} className="min-w-0">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-sm">
                <span className="inline-flex items-center gap-1.5 font-medium text-fg">
                  <Icon aria-hidden className="size-4 text-fg-muted" />
                  {t(`ch_${ch}`)}
                </span>
                <span className="text-xs tabular-nums text-fg-muted">{t("optedInCount", { count: counts.in, total: contacts.length })}</span>
              </div>
              <div role="img" aria-label={name} className="flex h-2.5 overflow-hidden rounded-full bg-surface-2">
                {parts.map((p) => (counts[p.key] ? <span key={p.key} title={`${p.label}: ${counts[p.key]}`} style={{ width: `${(100 * counts[p.key]) / total}%`, background: p.color }} /> : null))}
              </div>
            </li>
          );
        })}
      </ul>
      {!title && legend}
    </div>
  );
}
