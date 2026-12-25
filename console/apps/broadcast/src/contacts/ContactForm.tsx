import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Checkbox, Dialog, ErrorState, Field, IconButton, Input, Select, Textarea } from "@openkaldera/ui";
import { useContacts, useGroups, useOrganisations, useSaveContact } from "../api/hooks";
import { CHANNEL_KINDS, CONSENT_SOURCES, EMAIL_LABELS, LANGUAGES, PHONE_LABELS, type ChannelKind, type Contact, type ContactInput, type ConsentSource } from "../api/schemas";
import { formatPhone, isEmail, isTelegram, normalisePhone } from "../model/address";
import { GroupDot } from "../shared/ui";
import { useBT } from "../text";

type Draft = ContactInput & { consentDraft: Partial<Record<ChannelKind, "" | "opted_in" | "opted_out">>; consentSource: ConsentSource };

const fromContact = (c: Contact | null): Draft => ({
  display_name: c?.display_name ?? "",
  organisation_id: c?.organisation_id ?? null,
  role: c?.role ?? "",
  region: c?.region ?? "",
  language: c?.language ?? "id",
  phones: c ? c.phones.map((p) => ({ ...p, number: formatPhone(p.number) })) : [{ label: "mobile", number: "" }],
  emails: c ? c.emails : [{ label: "work", address: "" }],
  whatsapp: c?.whatsapp ? formatPhone(c.whatsapp) : "",
  telegram: c?.telegram ?? "",
  notes: c?.notes ?? "",
  groups: c?.groups ?? [],
  consentDraft: {},
  consentSource: "form",
});

type Errors = Partial<Record<"display_name" | "whatsapp" | "telegram" | `phone${number}` | `email${number}`, string>>;

function validate(d: Draft, t: ReturnType<typeof useBT>): Errors {
  const e: Errors = {};
  if (!d.display_name.trim()) e.display_name = t("errName");
  d.phones.forEach((p, i) => {
    if (p.number.trim() && !normalisePhone(p.number)) e[`phone${i}`] = t("errPhone");
  });
  d.emails.forEach((m, i) => {
    if (m.address.trim() && !isEmail(m.address)) e[`email${i}`] = t("errEmail");
  });
  if (d.whatsapp.trim() && !normalisePhone(d.whatsapp)) e.whatsapp = t("errPhone");
  if (d.telegram.trim() && !isTelegram(d.telegram)) e.telegram = t("errTelegram");
  return e;
}

export function ContactForm({ open, contact, onClose, onSaved, defaultOrganisation }: { open: boolean; contact: Contact | null; onClose: () => void; onSaved?: (c: Contact) => void; defaultOrganisation?: string }) {
  const t = useBT();
  const notify = useNotify();
  const orgs = useOrganisations();
  const groups = useGroups();
  const contacts = useContacts();
  const save = useSaveContact();
  const [d, setD] = useState<Draft>(() => fromContact(contact));
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      setD({ ...fromContact(contact), organisation_id: contact?.organisation_id ?? defaultOrganisation ?? null });
      setTried(false);
      save.reset();
    }
  }, [open, contact?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = tried ? validate(d, t) : {};
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const regions = [...new Set((contacts.data ?? []).map((c) => c.region).filter(Boolean))].sort();
  const mobile = d.phones.find((p) => p.label === "mobile")?.number ?? "";

  const submit = () => {
    setTried(true);
    if (Object.keys(validate(d, t)).length) return;
    const consent = Object.fromEntries(Object.entries(d.consentDraft).filter(([, v]) => v).map(([k, v]) => [k, { status: v as "opted_in" | "opted_out", source: d.consentSource }]));
    const input: ContactInput = {
      display_name: d.display_name.trim(),
      organisation_id: d.organisation_id,
      role: d.role,
      region: d.region,
      language: d.language,
      phones: d.phones.filter((p) => p.number.trim()),
      emails: d.emails.filter((m) => m.address.trim()),
      whatsapp: d.whatsapp,
      telegram: d.telegram,
      notes: d.notes,
      groups: d.groups,
      ...(contact ? {} : { consent }),
    };
    save.mutate(
      { id: contact?.id, input },
      {
        onSuccess: (c) => {
          notify({ type: "success", header: contact ? t("contactSaved", { name: c.display_name }) : t("contactCreated", { name: c.display_name }) });
          onSaved?.(c);
          onClose();
        },
      },
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={contact ? t("editContact") : t("newContact")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {contact ? t("saveChanges") : t("create")}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("fName")} error={errors.display_name}>
            <Input value={d.display_name} onChange={(e) => set("display_name", e.target.value)} autoComplete="off" />
          </Field>
          <Field label={t("fOrganisation")}>
            <Select
              value={d.organisation_id ?? ""}
              onChange={(e) => set("organisation_id", e.target.value || null)}
              options={[{ value: "", label: t("noOrganisation") }, ...[...(orgs.data ?? [])].sort((a, b) => a.display_name.localeCompare(b.display_name)).map((o) => ({ value: o.id, label: o.display_name }))]}
            />
          </Field>
          <Field label={t("fRole")}>
            <Input value={d.role} onChange={(e) => set("role", e.target.value)} />
          </Field>
          <Field label={t("fRegion")} hint={t("fRegionHint")}>
            <Input value={d.region} onChange={(e) => set("region", e.target.value)} list="bc-regions" />
          </Field>
          <datalist id="bc-regions">
            {regions.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
          <Field label={t("fLanguage")} hint={t("fLanguageHint")}>
            <Select value={d.language} onChange={(e) => set("language", e.target.value as Draft["language"])} options={LANGUAGES.map((l) => ({ value: l, label: t(`lang_${l}`) }))} />
          </Field>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-fg">{t("fPhones")}</legend>
          {d.phones.map((p, i) => (
            <div key={i} className="grid grid-cols-[7.5rem_minmax(0,1fr)_auto] items-start gap-2">
              <Select aria-label={t("phoneLabelN", { n: i + 1 })} value={p.label} onChange={(e) => set("phones", d.phones.map((x, j) => (j === i ? { ...x, label: e.target.value as typeof p.label } : x)))} options={PHONE_LABELS.map((l) => ({ value: l, label: t(`pl_${l}`) }))} />
              <Field label={t("phoneN", { n: i + 1 })} error={errors[`phone${i}`]}>
                <Input type="tel" inputMode="tel" placeholder="+62 812-0000-0000" value={p.number} onChange={(e) => set("phones", d.phones.map((x, j) => (j === i ? { ...x, number: e.target.value } : x)))} />
              </Field>
              <IconButton className="mt-6" label={t("removePhone", { n: i + 1 })} icon={Trash2} onClick={() => set("phones", d.phones.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div>
            <Button size="sm" variant="ghost" onClick={() => set("phones", [...d.phones, { label: d.phones.length ? "work" : "mobile", number: "" }])}>
              <Plus aria-hidden className="size-4" />
              {t("addPhone")}
            </Button>
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-fg">{t("fEmails")}</legend>
          {d.emails.map((m, i) => (
            <div key={i} className="grid grid-cols-[7.5rem_minmax(0,1fr)_auto] items-start gap-2">
              <Select aria-label={t("emailLabelN", { n: i + 1 })} value={m.label} onChange={(e) => set("emails", d.emails.map((x, j) => (j === i ? { ...x, label: e.target.value as typeof m.label } : x)))} options={EMAIL_LABELS.map((l) => ({ value: l, label: t(`el_${l}`) }))} />
              <Field label={t("emailN", { n: i + 1 })} error={errors[`email${i}`]}>
                <Input type="email" placeholder={t("phEmail")} value={m.address} onChange={(e) => set("emails", d.emails.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))} />
              </Field>
              <IconButton className="mt-6" label={t("removeEmail", { n: i + 1 })} icon={Trash2} onClick={() => set("emails", d.emails.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div>
            <Button size="sm" variant="ghost" onClick={() => set("emails", [...d.emails, { label: "work", address: "" }])}>
              <Plus aria-hidden className="size-4" />
              {t("addEmail")}
            </Button>
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <Field label={t("fWhatsApp")} error={errors.whatsapp}>
              <Input type="tel" inputMode="tel" value={d.whatsapp} onChange={(e) => set("whatsapp", e.target.value)} />
            </Field>
            {mobile && d.whatsapp !== mobile && (
              <Button size="sm" variant="link" className="self-start" onClick={() => set("whatsapp", mobile)}>
                {t("sameAsMobile")}
              </Button>
            )}
          </div>
          <Field label={t("fTelegram")} hint={t("fTelegramHint")} error={errors.telegram}>
            <Input value={d.telegram} placeholder={t("phTelegram")} onChange={(e) => set("telegram", e.target.value)} />
          </Field>
        </div>

        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-fg">{t("fGroups")}</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {(groups.data ?? [])
              .filter((g) => g.kind === "static")
              .map((g) => (
                <Checkbox key={g.id} checked={d.groups.includes(g.id)} onChange={(v) => set("groups", v ? [...d.groups, g.id] : d.groups.filter((x) => x !== g.id))}>
                  <GroupDot colour={g.colour} />
                  {g.display_name}
                </Checkbox>
              ))}
          </div>
        </fieldset>

        {!contact && (
          <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
            <legend className="px-1 text-sm font-semibold text-fg">{t("fConsent")}</legend>
            <p className="text-xs text-fg-muted">{t("fConsentHint")}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {CHANNEL_KINDS.map((ch) => (
                <Field key={ch} label={t(`ch_${ch}`)}>
                  <Select
                    value={d.consentDraft[ch] ?? ""}
                    onChange={(e) => set("consentDraft", { ...d.consentDraft, [ch]: e.target.value as "" | "opted_in" | "opted_out" })}
                    options={[
                      { value: "", label: t("consentNone") },
                      { value: "opted_in", label: t("consentIn") },
                      { value: "opted_out", label: t("consentOut") },
                    ]}
                  />
                </Field>
              ))}
              <Field label={t("fConsentSource")}>
                <Select value={d.consentSource} onChange={(e) => set("consentSource", e.target.value as ConsentSource)} options={CONSENT_SOURCES.filter((s) => !s.startsWith("keyword")).map((s) => ({ value: s, label: t(`src_${s}`) }))} />
              </Field>
            </div>
          </fieldset>
        )}

        <Field label={t("fNotes")}>
          <Textarea value={d.notes} onChange={(e) => set("notes", e.target.value)} rows={3} />
        </Field>
        {save.error && <ErrorState error={save.error} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
