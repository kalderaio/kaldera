import { useId, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Container, ErrorState, Field, Input, Loading, Select, Tabs, tabId, Textarea } from "@openkaldera/ui";
import { useContacts, useGroups, useOrganisations, useTemplates } from "../api/hooks";
import { LANGUAGES, type BroadcastInput, type Cap, type Language } from "../api/schemas";
import { resolveAudience } from "../model/audience";
import { needsCap } from "../model/checks";
import { epochToZoned, zonedToEpoch } from "../model/time";
import { BROADCAST_VARIABLES, broadcastVariables, emptyVariant } from "../model/template";
import { PreviewPanel } from "../previews/PreviewPanel";
import { TemplateStatusBadge, WaApprovalChip } from "../templates/parts";
import { VariantEditor } from "../templates/VariantEditor";
import { useBT } from "../text";
import { applyTemplate, emptyCap } from "./draft";

const SEVERITIES = ["extreme", "severe", "moderate", "minor", "unknown"] as const;
const URGENCIES = ["immediate", "expected", "future", "past", "unknown"] as const;
const CERTAINTIES = ["observed", "likely", "possible", "unlikely", "unknown"] as const;

export function MessageStep({ draft, onChange }: { draft: BroadcastInput; onChange: (d: BroadcastInput) => void }) {
  const t = useBT();
  const templates = useTemplates();
  const contacts = useContacts();
  const groups = useGroups();
  const orgs = useOrganisations();
  const panel = useId();
  const [lang, setLang] = useState<Language>(draft.content[0]?.language ?? "id");
  const audience = useMemo(
    () => (contacts.data && groups.data && orgs.data ? resolveAudience(draft.audience, contacts.data, groups.data, orgs.data) : []),
    [draft.audience, contacts.data, groups.data, orgs.data],
  );
  if (templates.isPending) return <Loading />;
  if (templates.isError) return <ErrorState error={templates.error} onRetry={() => templates.refetch()} />;
  const tpl = templates.data.find((x) => x.id === draft.template_id);
  const variant = draft.content.find((v) => v.language === lang) ?? draft.content[0];
  const vars = broadcastVariables(draft.content, draft.channels.length ? draft.channels : undefined);
  const missing = LANGUAGES.filter((l) => !draft.content.some((v) => v.language === l));
  const cap = draft.cap ?? emptyCap();
  const setCap = (c: Partial<Cap>) => onChange({ ...draft, cap: { ...cap, ...c } });
  const tz = draft.timezone;
  const exp = cap.expires ? epochToZoned(Date.parse(cap.expires), tz) : { date: "", time: "" };
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem] 2xl:grid-cols-[minmax(0,1fr)_28rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <Container title={t("msgSource")}>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label={t("fTemplate")} hint={t("fTemplateHint")}>
              <Select
                value={draft.template_id ?? ""}
                onChange={(e) => {
                  const next = templates.data.find((x) => x.id === e.target.value);
                  if (next) {
                    const d = applyTemplate({ ...draft, channels: draft.channels }, next);
                    onChange(d);
                    setLang(d.content[0]!.language);
                  } else onChange({ ...draft, template_id: null });
                }}
                options={[{ value: "", label: t("noTemplate") }, ...[...templates.data].sort((a, b) => a.display_name.localeCompare(b.display_name)).map((x) => ({ value: x.id, label: `${x.display_name} · ${t(`ts_${x.status}`)}` }))]}
              />
            </Field>
            <Field label={t("fLanguageMode")} hint={t("fLanguageModeHint")}>
              <Select value={draft.language_mode} onChange={(e) => onChange({ ...draft, language_mode: e.target.value as BroadcastInput["language_mode"] })} options={[{ value: "auto", label: t("lang_auto") }, ...draft.content.map((v) => ({ value: v.language, label: t("onlyLanguage", { language: t(`lang_${v.language}`) }) }))]} />
            </Field>
          </div>
          {tpl && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              <TemplateStatusBadge status={tpl.status} />
              <span>{t("versionN", { n: tpl.version })}</span>
              {tpl.variants.map((v) => (v.whatsapp_body ? <WaApprovalChip key={v.language} status={v.whatsapp_approval} language={v.language} /> : null))}
            </div>
          )}
        </Container>

        {vars.length > 0 && (
          <Container title={t("fillVariables")} description={t("fillVariablesHint")}>
            <div className="grid gap-3 sm:grid-cols-2">
              {vars.map((v) => (
                <Field key={v} label={(BROADCAST_VARIABLES as readonly string[]).includes(v) ? t(`var_${v as (typeof BROADCAST_VARIABLES)[number]}`) : v} hint={`{{${v}}}`}>
                  <Input value={draft.variables[v] ?? ""} onChange={(e) => onChange({ ...draft, variables: { ...draft.variables, [v]: e.target.value } })} />
                </Field>
              ))}
            </div>
          </Container>
        )}

        <Container
          title={t("templateMessages")}
          description={draft.channels.length ? t("msgChannelsHint") : t("msgNoChannels")}
          actions={
            <>
              {missing.map((l) => (
                <Button key={l} size="sm" variant="ghost" onClick={() => (onChange({ ...draft, content: [...draft.content, emptyVariant(l)] }), setLang(l))}>
                  <Plus aria-hidden className="size-4" />
                  {t("addLanguage", { language: t(`lang_${l}`) })}
                </Button>
              ))}
              {draft.content.length > 1 && variant && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const rest = draft.content.filter((v) => v.language !== variant.language);
                    onChange({ ...draft, content: rest, language_mode: draft.language_mode === variant.language ? "auto" : draft.language_mode });
                    setLang(rest[0]!.language);
                  }}
                >
                  <Trash2 aria-hidden className="size-4" />
                  {t("removeLanguage", { language: t(`lang_${variant.language}`) })}
                </Button>
              )}
            </>
          }
        >
          {variant && draft.channels.length > 0 && (
            <>
              <Tabs label={t("languages")} tabs={draft.content.map((v) => ({ id: v.language, label: t(`lang_${v.language}`) }))} value={variant.language} onChange={setLang} panelId={panel} />
              <div role="tabpanel" id={panel} aria-labelledby={tabId(panel, variant.language)} className="pt-4">
                <VariantEditor
                  variant={variant}
                  channels={draft.channels}
                  waLocked={!!tpl}
                  saved={tpl?.variants.find((v) => v.language === variant.language)}
                  onChange={(v) => onChange({ ...draft, content: draft.content.map((x) => (x.language === v.language ? { ...x, ...v } : x)) })}
                />
                {draft.channels.includes("whatsapp") && !tpl && <p className="mt-3 text-sm text-warn">{t("waNeedsTemplate")}</p>}
              </div>
            </>
          )}
        </Container>

        {needsCap(draft.priority) && (
          <Container title={t("capTitle")} description={t("capHint")}>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label={t("capEvent")} hint={t("capEventHint")}>
                <Input value={cap.event} onChange={(e) => setCap({ event: e.target.value })} />
              </Field>
              <Field label={t("capArea")} hint={t("capAreaHint")}>
                <Input value={cap.area} onChange={(e) => setCap({ area: e.target.value })} />
              </Field>
              <Field label={t("capSeverity")}>
                <Select value={cap.severity} onChange={(e) => setCap({ severity: e.target.value as Cap["severity"] })} options={SEVERITIES.map((x) => ({ value: x, label: t(`sev_${x}`) }))} />
              </Field>
              <Field label={t("capUrgency")}>
                <Select value={cap.urgency} onChange={(e) => setCap({ urgency: e.target.value as Cap["urgency"] })} options={URGENCIES.map((x) => ({ value: x, label: t(`urg_${x}`) }))} />
              </Field>
              <Field label={t("capCertainty")}>
                <Select value={cap.certainty} onChange={(e) => setCap({ certainty: e.target.value as Cap["certainty"] })} options={CERTAINTIES.map((x) => ({ value: x, label: t(`cer_${x}`) }))} />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label={t("capExpiresDate")}>
                  <Input type="date" value={exp.date} onChange={(e) => e.target.value && setCap({ expires: new Date(zonedToEpoch(e.target.value, exp.time || "23:59", tz)).toISOString() })} />
                </Field>
                <Field label={t("capExpiresTime")}>
                  <Input type="time" value={exp.time} onChange={(e) => exp.date && e.target.value && setCap({ expires: new Date(zonedToEpoch(exp.date, e.target.value, tz)).toISOString() })} />
                </Field>
              </div>
              <div className="md:col-span-2">
                <Field label={t("capInstruction")} hint={t("optional")}>
                  <Textarea rows={2} value={cap.instruction} onChange={(e) => setCap({ instruction: e.target.value })} />
                </Field>
              </div>
            </div>
          </Container>
        )}
      </div>
      <div className="min-w-0 xl:sticky xl:top-4 xl:self-start">
        <Container title={t("previewTitle")}>
          {draft.channels.length === 0 ? (
            <p className="py-8 text-center text-sm text-fg-muted">{t("msgNoChannels")}</p>
          ) : (
            <PreviewPanel variants={draft.content} channels={draft.channels} values={draft.variables} languageMode={draft.language_mode} candidates={audience.length ? audience : undefined} />
          )}
        </Container>
      </div>
    </div>
  );
}
