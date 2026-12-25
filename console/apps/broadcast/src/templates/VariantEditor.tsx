import { useRef } from "react";
import { clsx } from "clsx";
import { Send } from "lucide-react";
import { Button, Field, Input, Textarea } from "@openkaldera/ui";
import type { ChannelKind, Variant, VariantInput } from "../api/schemas";
import { SmsMeter } from "../previews/Previews";
import { BROADCAST_VARIABLES, CONTACT_VARIABLES, TELEGRAM_LIMIT, WHATSAPP_LIMIT } from "../model/template";
import { CHANNEL_HUE, CHANNEL_ICON } from "../shared/ui";
import { useBT } from "../text";
import { WaApprovalChip } from "./parts";

type Key = "email_subject" | "email_body" | "whatsapp_body" | "sms_body" | "telegram_body";

/** Every channel's text of one language, with {{variables}} inserted where the cursor is. */
export function VariantEditor({
  variant,
  saved,
  onChange,
  readOnly,
  channels = ["email", "whatsapp", "sms", "telegram"],
  onSubmitWhatsApp,
  submitting,
  waLocked,
}: {
  variant: VariantInput;
  /** The saved version, for its WhatsApp approval. */
  saved?: Variant;
  onChange: (v: VariantInput) => void;
  readOnly?: boolean;
  channels?: ChannelKind[];
  onSubmitWhatsApp?: () => void;
  submitting?: boolean;
  /** WhatsApp text comes from an approved template and cannot change. */
  waLocked?: boolean;
}) {
  const t = useBT();
  const refs = useRef<Partial<Record<Key, HTMLInputElement | HTMLTextAreaElement | null>>>({});
  const last = useRef<Key>("whatsapp_body");
  const insert = (name: string) => {
    const key = last.current;
    const el = refs.current[key];
    const token = `{{${name}}}`;
    const value = variant[key];
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    onChange({ ...variant, [key]: value.slice(0, start) + token + value.slice(end) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const field = (key: Key, label: string, opts: { rows?: number; max?: number; hint?: string; locked?: boolean } = {}) => {
    const common = {
      value: variant[key],
      readOnly: readOnly || opts.locked,
      onFocus: () => (last.current = key),
      onChange: (e: { target: { value: string } }) => onChange({ ...variant, [key]: e.target.value }),
    };
    return (
      <Field label={label} hint={opts.hint}>
        {opts.rows ? (
          <Textarea ref={(el) => void (refs.current[key] = el)} rows={opts.rows} maxLength={opts.max} {...common} />
        ) : (
          <Input ref={(el) => void (refs.current[key] = el)} maxLength={opts.max} {...common} />
        )}
      </Field>
    );
  };
  const section = (ch: ChannelKind, children: React.ReactNode, extra?: React.ReactNode) => {
    const Icon = CHANNEL_ICON[ch];
    return (
      <section aria-label={t(`ch_${ch}`)} className="flex flex-col gap-3 rounded-lg border border-line p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="inline-flex items-center gap-2 text-sm font-semibold text-fg">
            <Icon aria-hidden className="size-4" style={{ color: CHANNEL_HUE[ch] }} />
            {t(`ch_${ch}`)}
          </h3>
          {extra}
        </div>
        {children}
      </section>
    );
  };
  return (
    <div className="flex flex-col gap-4">
      {!readOnly && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-fg">{t("insertVariable")}</span>
          <div className="flex flex-wrap gap-1.5">
            {[...CONTACT_VARIABLES, ...BROADCAST_VARIABLES].map((v) => (
              <button
                key={v}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(v)}
                className={clsx("rounded-md border px-1.5 py-0.5 font-mono text-xs hover:bg-surface-2", (CONTACT_VARIABLES as readonly string[]).includes(v) ? "border-accent/40 text-accent" : "border-line text-fg-muted")}
                title={(CONTACT_VARIABLES as readonly string[]).includes(v) ? t("varFromContact") : t("varFromBroadcast")}
              >
                {`{{${v}}}`}
              </button>
            ))}
          </div>
          <span className="text-xs text-fg-muted">{t("varLegend")}</span>
        </div>
      )}
      {channels.includes("whatsapp") &&
        section(
          "whatsapp",
          <>
            {field("whatsapp_body", t("waBody"), { rows: 5, max: WHATSAPP_LIMIT, hint: waLocked ? t("waLockedHint") : t("waBodyHint"), locked: waLocked })}
            {saved?.whatsapp_approval === "rejected" && saved.whatsapp_reason && <p className="text-xs text-bad">{t(`waReason_${saved.whatsapp_reason as "promotional"}`)}</p>}
          </>,
          <div className="flex items-center gap-2">
            {saved && <WaApprovalChip status={saved.whatsapp_approval} />}
            {onSubmitWhatsApp && saved && variant.whatsapp_body.trim() && saved.whatsapp_body === variant.whatsapp_body && (saved.whatsapp_approval === "not_submitted" || saved.whatsapp_approval === "rejected") && (
              <Button size="sm" variant="secondary" loading={submitting} onClick={onSubmitWhatsApp}>
                <Send aria-hidden className="size-3.5" />
                {t("waSubmit")}
              </Button>
            )}
          </div>,
        )}
      {channels.includes("sms") &&
        section(
          "sms",
          <>
            {field("sms_body", t("smsBody"), { rows: 3, max: 918 })}
            <SmsMeter text={variant.sms_body} />
          </>,
        )}
      {channels.includes("email") &&
        section(
          "email",
          <>
            {field("email_subject", t("emailSubject"), { max: 200 })}
            {field("email_body", t("emailBody"), { rows: 7 })}
          </>,
        )}
      {channels.includes("telegram") && section("telegram", field("telegram_body", t("tgBody"), { rows: 4, max: TELEGRAM_LIMIT, hint: t("tgBodyHint") }))}
    </div>
  );
}
