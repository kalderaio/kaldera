import { useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { Plus, Save, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { apiFetch } from "@openkaldera/sdk";
import { Button, Checkbox, Container, ErrorState, errorSummary, Flashbar, FormField, IconButton, Input, Loading, PageHeader, Select, tabId, Tabs, Textarea, Toggle } from "@openkaldera/ui";
import { useSaveSettings, useSettings } from "../api/hooks";
import { useBroadcastPolicy, useRegistryVolcanoes } from "../api/platform";
import { BROADCAST_PRIORITIES, type Settings, type SettingsInput } from "../api/schemas";
import { ICAO_MINIMUM, looserThanIcao } from "../model/policy";
import { LIMITS } from "../model/vona";
import { CodeChip } from "../shared/codes";
import { usePerms } from "../shared/perms";
import { useAT } from "../text";
import { RecipientsPanel } from "./RecipientsPanel";

const TABS = ["notice", "delivery", "recipients"] as const;
type Tab = (typeof TABS)[number];

export function SettingsPage() {
  const t = useAT();
  const q = useSettings();
  if (q.isPending) return <Loading label={t("loading")} />;
  if (q.isError)
    return (
      <>
        <PageHeader title={t("settingsTitle")} />
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </>
    );
  return <SettingsForm key={q.data.updated_at ?? "seed"} initial={q.data} />;
}

const eventTypesSchema = z.object({ types: z.array(z.object({ code: z.string(), name_en: z.string(), name_id: z.string().nullish() })).nullish().transform((v) => v ?? []) });

function SettingsForm({ initial }: { initial: Settings }) {
  const t = useAT();
  const notify = useNotify();
  const perms = usePerms();
  const can = perms.can("aviation.settings.update");
  const save = useSaveSettings();
  const vols = useRegistryVolcanoes();
  const policy = useBroadcastPolicy(true);
  const types = useQuery({ queryKey: ["events", "types", "aviation"], queryFn: () => apiFetch("/api/events/v1/event-types", eventTypesSchema), retry: false, staleTime: 300_000 });
  const { updated_at: _u, updated_by: _b, ...rest } = initial;
  void _u;
  void _b;
  const [s, setS] = useState<SettingsInput>(rest);
  const [dirty, setDirty] = useState(false);
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? "notice";
  const setTab = (x: Tab) => setParams((p) => { p.set("tab", x); return p; }, { replace: true });
  const set = (p: Partial<SettingsInput>) => (setDirty(true), setS((c) => ({ ...c, ...p })));
  const setReissue = (p: Partial<SettingsInput["reissue"]>) => set({ reissue: { ...s.reissue, ...p } });
  const setAftn = (p: Partial<SettingsInput["aftn"]>) => set({ aftn: { ...s.aftn, ...p } });
  const num = (v: string) => (v.trim() === "" ? null : Math.max(1, Math.round(Number(v))));
  const looser = looserThanIcao(s.reissue);
  const needsApproval = (policy.data?.approval_priorities ?? []).includes(s.broadcast_priority);
  const svoErr = !s.svo.trim() ? t("problem_required", { field: t("field_svo") }) : s.svo.length > LIMITS.svo ? t("problem_tooLong", { field: t("field_svo") }) : null;
  const ctcErr = !s.contacts.trim() ? t("problem_required", { field: t("field_contacts") }) : s.contacts.length > LIMITS.contacts ? t("problem_tooLong", { field: t("field_contacts") }) : null;
  const aftnErr = s.aftn.enabled && !/^[A-Z]{8}$/.test(s.aftn.originator) ? t("aftnAddressInvalid") : null;
  const invalid = !!(svoErr || ctcErr || aftnErr);

  const onSave = () =>
    save.mutate(s, {
      onSuccess: () => (setDirty(false), notify({ type: "success", header: t("settingsSaved") })),
      onError: (e) => notify({ type: "error", header: t("saveFailed"), content: errorSummary(e) }),
    });

  return (
    <>
      <PageHeader
        title={t("settingsTitle")}
        description={t("settingsDescription")}
        actions={
          can && (
            <Button variant="primary" onClick={onSave} loading={save.isPending} disabled={!dirty || invalid} disabledReason={invalid ? t("fixErrorsFirst") : !dirty ? t("nothingChanged") : undefined}>
              <Save aria-hidden className="size-4" />
              {t("saveSettings")}
            </Button>
          )
        }
      />
      {!can && (
        <div className="mb-4">
          <Flashbar tone="info" title={t("settingsReadOnly")} />
        </div>
      )}
      <Tabs
        label={t("settingsTitle")}
        panelId="aviation-settings"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "notice", label: t("setTabNotice"), mark: svoErr || ctcErr ? t("setTabFix") : undefined },
          { id: "delivery", label: t("setTabDelivery"), mark: aftnErr ? t("setTabFix") : undefined },
          { id: "recipients", label: t("recipientsTitle") },
        ]}
      />
      <div role="tabpanel" id="aviation-settings" aria-labelledby={tabId("aviation-settings", tab)}>
      {tab === "notice" && (
        <div className="mt-5 grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <Container title={t("setObservatory")} description={t("setObservatoryHint")}>
          <div className="grid grid-cols-1 gap-4">
            <FormField label={t("fSvo")} errorText={svoErr} stretch>
              <Input value={s.svo} onChange={(e) => set({ svo: e.target.value.toUpperCase() })} disabled={!can} className="uppercase" />
            </FormField>
            <FormField label={t("fContacts")} description={t("fContactsHint")} constraintText={t("charCount", { count: s.contacts.trim().length, max: LIMITS.contacts })} errorText={ctcErr} stretch>
              <Textarea rows={2} value={s.contacts} onChange={(e) => set({ contacts: e.target.value.toUpperCase() })} disabled={!can} className="uppercase" />
            </FormField>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField label={t("setCloudUnit")} description={t("cloudUnitHint")} stretch>
                <Select value={s.cloud_unit} onChange={(e) => set({ cloud_unit: e.target.value as Settings["cloud_unit"] })} disabled={!can} options={[{ value: "M", label: t("unitM") }, { value: "KM", label: t("unitKM") }, { value: "FT", label: t("unitFT") }]} />
              </FormField>
              <FormField label={t("setElevUnit")} stretch>
                <Select value={s.elev_unit} onChange={(e) => set({ elev_unit: e.target.value as Settings["elev_unit"] })} disabled={!can} options={[{ value: "M", label: t("unitM") }, { value: "FT", label: t("unitFT") }]} />
              </FormField>
            </div>
          </div>
        </Container>
        <Container title={t("setNumbering")} description={t("setNumberingHint")}>
          <p className="mb-3 rounded-md bg-surface-2 px-3 py-2 font-mono text-sm text-fg">{t("numberingExample", { year: new Date().getUTCFullYear() })}</p>
          <h3 className="mb-2 text-sm font-semibold text-fg">{t("carryOver")}</h3>
          <p className="mb-2 text-xs text-fg-muted">{t("carryOverHint")}</p>
          <ul className="flex flex-col gap-2">
            {s.numbering.carry_over.map((c, i) => (
              <li key={i} className="grid grid-cols-[1fr_6rem_6rem_auto] items-end gap-2">
                <Select aria-label={t("fVolcano")} value={c.volcano} disabled={!can} onChange={(e) => set({ numbering: { carry_over: s.numbering.carry_over.map((x, k) => (k === i ? { ...x, volcano: e.target.value } : x)) } })} options={(vols.data ?? []).map((v) => ({ value: v.id, label: v.display_name }))} />
                <Input type="number" aria-label={t("carryYear")} value={c.year} disabled={!can} onChange={(e) => set({ numbering: { carry_over: s.numbering.carry_over.map((x, k) => (k === i ? { ...x, year: Number(e.target.value) } : x)) } })} />
                <Input type="number" min={0} aria-label={t("carryLast")} value={c.last_number} disabled={!can} onChange={(e) => set({ numbering: { carry_over: s.numbering.carry_over.map((x, k) => (k === i ? { ...x, last_number: Math.max(0, Number(e.target.value)) } : x)) } })} />
                <IconButton label={t("removeCarry")} icon={Trash2} disabled={!can} onClick={() => set({ numbering: { carry_over: s.numbering.carry_over.filter((_, k) => k !== i) } })} />
              </li>
            ))}
          </ul>
          {can && (
            <Button size="sm" className="mt-2" onClick={() => set({ numbering: { carry_over: [...s.numbering.carry_over, { volcano: vols.data?.[0]?.id ?? "", year: new Date().getUTCFullYear(), last_number: 0 }] } })}>
              <Plus aria-hidden className="size-4" />
              {t("addCarry")}
            </Button>
          )}
        </Container>
        <Container title={t("setReissue")} description={t("setReissueHint")}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label={t("everyYellow")} description={t("icaoMax", { value: ICAO_MINIMUM.yellow_days! })} stretch>
              <div className="flex items-center gap-2">
                <CodeChip code="yellow" />
                <Input type="number" min={1} aria-label={t("daysYellow")} value={s.reissue.yellow_days ?? ""} onChange={(e) => setReissue({ yellow_days: num(e.target.value) })} disabled={!can} />
              </div>
            </FormField>
            <FormField label={t("everyOrange")} description={t("icaoMax", { value: ICAO_MINIMUM.orange_days! })} stretch>
              <div className="flex items-center gap-2">
                <CodeChip code="orange" />
                <Input type="number" min={1} aria-label={t("daysOrange")} value={s.reissue.orange_days ?? ""} onChange={(e) => setReissue({ orange_days: num(e.target.value) })} disabled={!can} />
              </div>
            </FormField>
            <FormField label={t("everyRed")} description={t("icaoMaxHours", { value: ICAO_MINIMUM.red_hours! })} stretch>
              <div className="flex items-center gap-2">
                <CodeChip code="red" />
                <Input type="number" min={1} aria-label={t("hoursRed")} value={s.reissue.red_hours ?? ""} onChange={(e) => setReissue({ red_hours: num(e.target.value) })} disabled={!can} />
              </div>
            </FormField>
          </div>
          {looser.length > 0 && (
            <div className="mt-3">
              <Flashbar tone="warn" title={t("looserThanIcao", { codes: looser.map((c) => t(`code_${c}`)).join(", ") })} />
            </div>
          )}
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label={t("eruptionHours")} description={t("eruptionHoursHint")} stretch>
              <Input type="number" min={1} value={s.reissue.eruption_hours ?? ""} onChange={(e) => setReissue({ eruption_hours: num(e.target.value) })} disabled={!can} />
            </FormField>
            <div className="flex items-end">
              <Toggle checked={s.reissue.honour_next_by} onChange={(v) => setReissue({ honour_next_by: v })} disabled={!can}>
                {t("honourNextBy")}
              </Toggle>
            </div>
          </div>
          <p className="mt-3 text-xs text-fg-muted">{t("codeChangeAlways")}</p>
        </Container>
        <Container title={t("setEruptionTypes")} description={t("setEruptionTypesHint")}>
          {types.isError ? (
            <p className="text-sm text-fg-muted">{t("eventTypesUnavailable")}</p>
          ) : (
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {(types.data?.types ?? []).map((ty) => (
                <Checkbox key={ty.code} checked={s.eruption_types.includes(ty.code)} disabled={!can} onChange={(v) => set({ eruption_types: v ? [...s.eruption_types, ty.code] : s.eruption_types.filter((x) => x !== ty.code) })}>
                  {ty.name_en} <span className="text-xs text-fg-muted">{ty.code}</span>
                </Checkbox>
              ))}
            </div>
          )}
        </Container>
        </div>
      )}
      {tab === "delivery" && (
        <div className="mt-5 grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <Container title={t("setApproval")} description={t("setApprovalHint")}>
          <Toggle checked={s.two_person_rule} onChange={(v) => set({ two_person_rule: v })} disabled={!can}>
            {t("twoPersonRule")}
          </Toggle>
          <p className="mt-2 text-sm text-fg-muted">{s.two_person_rule ? t("twoPersonOnHint") : t("twoPersonOffHint")}</p>
          {needsApproval && !s.two_person_rule && (
            <div className="mt-3">
              <Flashbar tone="warn" title={t("broadcastNeedsApproval", { priority: t(`prio_${s.broadcast_priority}`) })}>
                {t("broadcastNeedsApprovalBody")}
              </Flashbar>
            </div>
          )}
        </Container>
        <Container title={t("setDelivery")} description={t("setDeliveryHint")}>
          <div className="grid grid-cols-1 gap-4">
            <FormField label={t("broadcastPriority")} description={t(`prioHint_${s.broadcast_priority}`)} stretch>
              <Select value={s.broadcast_priority} onChange={(e) => set({ broadcast_priority: e.target.value as Settings["broadcast_priority"] })} disabled={!can} options={BROADCAST_PRIORITIES.map((p) => ({ value: p, label: t(`prio_${p}`) }))} />
            </FormField>
            <div className="rounded-lg border border-line p-3">
              <Toggle checked={s.aftn.enabled} onChange={(v) => setAftn({ enabled: v })} disabled={!can}>
                {t("aftnGateway")}
              </Toggle>
              <p className="mt-1 text-xs text-fg-muted">{t("aftnStubHint")}</p>
              {s.aftn.enabled && (
                <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FormField label={t("aftnOriginator")} description={t("aftnOriginatorHint")} errorText={aftnErr} stretch>
                    <Input value={s.aftn.originator} maxLength={8} onChange={(e) => setAftn({ originator: e.target.value.toUpperCase() })} disabled={!can} className="uppercase" />
                  </FormField>
                  <FormField label={t("aftnPriority")} stretch>
                    <Select value={s.aftn.priority} onChange={(e) => setAftn({ priority: e.target.value as "FF" | "GG" })} disabled={!can} options={[{ value: "FF", label: t("aftnFF") }, { value: "GG", label: t("aftnGG") }]} />
                  </FormField>
                </div>
              )}
            </div>
          </div>
        </Container>
        </div>
      )}
      {tab === "recipients" && (
        <div className="mt-5">
          <RecipientsPanel canEdit={can} />
        </div>
      )}
      </div>
    </>
  );
}
