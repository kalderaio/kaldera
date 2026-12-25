import { Fragment, type ReactNode } from "react";
import { clsx } from "clsx";
import { ChevronLeft } from "lucide-react";
import type { ChannelKind, VariantInput } from "../api/schemas";
import { render, smsCount, WHATSAPP_LIMIT } from "../model/template";
import { useBT } from "../text";

/** *bold* and _italic_ as WhatsApp and Telegram show them; [missing] variables highlighted. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*[^*\n]+\*|_[^_\n]+_|\[[a-z_0-9]+\])/g);
  return (
    <>
      {parts.map((p, i) =>
        /^\*[^*]+\*$/.test(p) ? (
          <strong key={i}>{p.slice(1, -1)}</strong>
        ) : /^_[^_]+_$/.test(p) ? (
          <em key={i}>{p.slice(1, -1)}</em>
        ) : /^\[[a-z_0-9]+\]$/.test(p) ? (
          <mark key={i} className="rounded bg-amber-200 px-0.5 text-amber-950">
            {p}
          </mark>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

function Phone({ children, header, tone }: { children: ReactNode; header: ReactNode; tone: "wa" | "sms" | "tg" }) {
  return (
    <div className="mx-auto w-full max-w-[20rem] overflow-hidden rounded-[1.6rem] border-4 border-neutral-800 bg-neutral-800 shadow-card">
      <div className={clsx("flex items-center gap-2 px-3 py-2 text-sm text-white", tone === "wa" ? "bg-[#075e54]" : tone === "tg" ? "bg-[#517da2]" : "bg-neutral-700")}>
        <ChevronLeft aria-hidden className="size-4" />
        {header}
      </div>
      <div className={clsx("min-h-48 px-3 py-4", tone === "wa" ? "bg-[#efeae2]" : tone === "tg" ? "bg-[#cfdfe9]" : "bg-white")}>{children}</div>
    </div>
  );
}

export function WhatsAppPreview({ body, sender, time }: { body: string; sender: string; time: string }) {
  return (
    <Phone tone="wa" header={<span className="truncate font-semibold">{sender}</span>}>
      <div className="relative max-w-[85%] rounded-lg rounded-tl-none bg-white px-2.5 py-1.5 text-[13px] leading-snug text-neutral-900 shadow-sm">
        <p className="whitespace-pre-wrap break-words">
          <Rich text={body} />
        </p>
        <span className="mt-0.5 flex items-center justify-end gap-1 text-xs text-neutral-500">{time}</span>
      </div>
    </Phone>
  );
}

export function TelegramPreview({ body, sender, time }: { body: string; sender: string; time: string }) {
  return (
    <Phone tone="tg" header={<span className="truncate font-semibold">{sender}</span>}>
      <div className="max-w-[85%] rounded-xl rounded-bl-sm bg-white px-2.5 py-1.5 text-[13px] leading-snug text-neutral-900 shadow-sm">
        <p className="whitespace-pre-wrap break-words">
          <Rich text={body} />
        </p>
        <span className="mt-0.5 block text-end text-xs text-neutral-500">{time}</span>
      </div>
    </Phone>
  );
}

export function SmsPreview({ body, sender, time }: { body: string; sender: string; time: string }) {
  const t = useBT();
  const c = smsCount(body);
  return (
    <div className="flex flex-col gap-2">
      <Phone tone="sms" header={<span className="truncate font-semibold">{sender}</span>}>
        <div className="text-center text-xs text-neutral-500">{time}</div>
        <div className="mt-2 max-w-[85%] rounded-2xl rounded-bl-md bg-neutral-200 px-3 py-2 text-[13px] leading-snug text-neutral-900">
          <p className="whitespace-pre-wrap break-words">{body}</p>
        </div>
      </Phone>
      <SmsMeter text={body} />
      {c.encoding === "ucs2" && <p className="text-center text-xs text-warn">{t("smsUnicode")}</p>}
    </div>
  );
}

export function SmsMeter({ text }: { text: string }) {
  const t = useBT();
  const c = smsCount(text);
  return (
    <p className={clsx("text-center text-xs tabular-nums", c.segments > 2 ? "text-warn" : "text-fg-muted")}>
      {t("smsCount", { chars: c.units, segments: c.segments, remaining: c.remaining, encoding: c.encoding === "gsm7" ? "GSM-7" : "UCS-2" })}
    </p>
  );
}

export function EmailPreview({ subject, body, from, to }: { subject: string; body: string; from: string; to: string }) {
  const t = useBT();
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <div className="border-b border-line bg-surface-2 px-4 py-3 text-xs">
        <div className="truncate text-fg-muted">
          <span className="font-medium text-fg">{t("emailFrom")}</span> {from}
        </div>
        <div className="truncate text-fg-muted">
          <span className="font-medium text-fg">{t("emailTo")}</span> {to}
        </div>
        <div className="mt-2 text-base font-semibold text-fg">
          <Rich text={subject} />
        </div>
      </div>
      <div className="whitespace-pre-wrap break-words px-4 py-4 text-sm leading-relaxed text-fg">
        <Rich text={body} />
      </div>
    </div>
  );
}

export type PreviewContext = { values: Record<string, string>; recipient: { name: string; address: Partial<Record<ChannelKind, string>> }; senders: Partial<Record<ChannelKind, string>> };

/** One channel's message as the recipient will see it, with variables filled in. */
export function ChannelPreview({ channel, variant, ctx }: { channel: ChannelKind; variant: VariantInput; ctx: PreviewContext }) {
  const t = useBT();
  const time = "08:00";
  const fill = (s: string) => render(s, ctx.values);
  const sender = ctx.senders[channel] || t(`ch_${channel}`);
  if (channel === "email")
    return <EmailPreview subject={fill(variant.email_subject)} body={fill(variant.email_body)} from={sender} to={`${ctx.recipient.name} <${ctx.recipient.address.email ?? ""}>`} />;
  if (channel === "whatsapp") {
    const body = fill(variant.whatsapp_body);
    return (
      <div className="flex flex-col gap-2">
        <WhatsAppPreview body={body} sender={sender} time={time} />
        <p className={clsx("text-center text-xs tabular-nums", body.length > WHATSAPP_LIMIT ? "text-bad" : "text-fg-muted")}>{t("charsOf", { count: body.length, max: WHATSAPP_LIMIT })}</p>
      </div>
    );
  }
  if (channel === "telegram") return <TelegramPreview body={fill(variant.telegram_body)} sender={sender} time={time} />;
  return <SmsPreview body={fill(variant.sms_body)} sender={sender} time={time} />;
}

