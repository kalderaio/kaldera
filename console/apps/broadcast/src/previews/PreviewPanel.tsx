import { useId, useState } from "react";
import { Field, Select, Tabs, tabId } from "@openkaldera/ui";
import { useChannels, useContacts } from "../api/hooks";
import type { ChannelKind, Contact, Language, VariantInput } from "../api/schemas";
import { addressFor } from "../model/address";
import { contactValues, hasChannel, pickVariant } from "../model/template";
import { useBT } from "../text";
import { ChannelPreview } from "./Previews";

/**
 * The message as one recipient sees it on each channel. Pick a contact to fill their own variables and, with
 * languageMode auto, get their language's version.
 */
export function PreviewPanel({ variants, channels, values, languageMode = "auto", candidates }: { variants: VariantInput[]; channels: ChannelKind[]; values: Record<string, string>; languageMode?: "auto" | Language; candidates?: Contact[] }) {
  const t = useBT();
  const panel = useId();
  const contacts = useContacts();
  const info = useChannels();
  const pool = candidates ?? contacts.data ?? [];
  const [contactId, setContactId] = useState("");
  const [lang, setLang] = useState<Language | "">("");
  const contact = pool.find((c) => c.id === contactId) ?? pool[0] ?? null;
  const forced: "auto" | Language = lang || languageMode;
  const variant = pickVariant(variants, forced, contact?.language ?? "id");
  const usable = channels.filter((ch) => variants.some((v) => hasChannel(v, ch)));
  const [channel, setChannel] = useState<ChannelKind | "">("");
  const current = usable.includes(channel as ChannelKind) ? (channel as ChannelKind) : usable[0];
  const senders = Object.fromEntries((info.data ?? []).map((c) => [c.id, c.sender]));
  if (!variant || !current) return <p className="py-8 text-center text-sm text-fg-muted">{t("previewEmpty")}</p>;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("previewAs")}>
          <Select value={contact?.id ?? ""} onChange={(e) => setContactId(e.target.value)} options={pool.slice(0, 200).map((c) => ({ value: c.id, label: c.display_name }))} />
        </Field>
        {variants.length > 1 && (
          <Field label={t("previewLanguage")}>
            <Select
              value={lang}
              onChange={(e) => setLang(e.target.value as Language | "")}
              options={[{ value: "", label: languageMode === "auto" ? t("lang_auto") : t(`lang_${languageMode}`) }, ...variants.map((v) => ({ value: v.language, label: t(`lang_${v.language}`) }))]}
            />
          </Field>
        )}
      </div>
      <Tabs label={t("previewChannels")} tabs={usable.map((c) => ({ id: c, label: t(`ch_${c}`) }))} value={current} onChange={setChannel} panelId={panel} />
      <div role="tabpanel" id={panel} aria-labelledby={tabId(panel, current)} className="pt-1">
        {!hasChannel(variant, current) ? (
          <p className="py-8 text-center text-sm text-warn">{t("previewNoChannelInLanguage", { language: t(`lang_${variant.language}`) })}</p>
        ) : (
          <ChannelPreview
            channel={current}
            variant={variant}
            ctx={{
              values: { ...values, ...contactValues(contact) },
              recipient: { name: contact?.display_name ?? "", address: contact ? { email: addressFor(contact, "email") } : {} },
              senders,
            }}
          />
        )}
      </div>
    </div>
  );
}
