import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { formatDateTime, useNotify, useT } from "@openkaldera/app-sdk";
import { SettingsHistoryButton, SettingsSaveBar, SettingsTransfer, usePlatformPermissions, useSaveSettingsDoc, useSettingsDocs, type SettingsEntry } from "@openkaldera/sdk";
import { Badge, Checkbox, Container, ErrorState, Field, Input, Loading, PageHeader, Select, tabId, Tabs, Toggle } from "@openkaldera/ui";
import { SETTINGS_BASE, useStatus } from "./api";
import type { Settings } from "./contract_gen";
import { assistantMessages } from "./messages";

const UPDATE = "assistant.settings.update";
const SCOPE = "default";
const TABS = ["model", "data", "limits"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL = { model: "tabModel", data: "tabData", limits: "limitsTitle" } as const;
type Key = keyof typeof assistantMessages.en;

/** The leaves that differ between two documents, for the save bar. */
export function countChanges(a: unknown, b: unknown): number {
  if (a === b) return 0;
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  if (isObj(a) || isObj(b)) {
    const x = isObj(a) ? a : {};
    const y = isObj(b) ? b : {};
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].reduce((n, k) => n + countChanges(x[k], y[k]), 0);
  }
  return JSON.stringify(a) === JSON.stringify(b) ? 0 : 1;
}

/** Sets doc[section][key], dropping empty values and empty sections so defaults apply. */
export function setField<S extends keyof Settings>(doc: Settings, section: S, key: string, value: unknown): Settings {
  const sec = { ...((doc[section] as Record<string, unknown> | undefined) ?? {}) };
  if (value === undefined || value === "") delete sec[key];
  else sec[key] = value;
  const out = { ...doc };
  if (Object.keys(sec).length === 0) delete out[section];
  else (out as Record<string, unknown>)[section] = sec;
  return out;
}

const numOrUndef = (s: string): number | undefined => (s.trim() === "" || !Number.isFinite(Number(s)) ? undefined : Number(s));

/** Provider, models, prices, what may leave the site, limits and retention: one versioned document. */
export function SettingsPage() {
  const t = useT(assistantMessages);
  const notify = useNotify();
  const docs = useSettingsDocs(SETTINGS_BASE);
  const perms = usePlatformPermissions([UPDATE]);
  const can = perms.can(UPDATE);
  const header = (
    <PageHeader
      title={t("settingsTitle")}
      description={t("settingsDescription")}
      actions={<SettingsTransfer base={SETTINGS_BASE} filename="assistant-settings.json" canImport={can} importReason={perms.reason(UPDATE)} onNotice={notify} />}
    />
  );
  if (docs.isPending) return <Loading label={t("loading")} />;
  if (docs.isError)
    return (
      <>
        {header}
        <ErrorState error={docs.error} onRetry={() => docs.refetch()} />
      </>
    );
  const entry = docs.data.get(SCOPE) ?? { scope: SCOPE, version: 0, doc: {}, updated_by: "", updated_at: "", note: "" };
  return (
    <>
      {header}
      <Editor key={entry.version} entry={entry} can={can} reason={perms.reason(UPDATE)} />
    </>
  );
}

function NumField({ label, value, placeholder, disabled, onChange, hint, min, max, step }: { label: string; value: number | undefined; placeholder: string; disabled: boolean; onChange: (v: number | undefined) => void; hint?: string; min?: number; max?: number; step?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" inputMode="decimal" step={step ?? "1"} min={min} max={max} value={value ?? ""} placeholder={placeholder} disabled={disabled} onChange={(e) => onChange(numOrUndef(e.target.value))} />
    </Field>
  );
}

const LIMITS: { key: keyof NonNullable<Settings["limits"]>; def: string; step?: string }[] = [
  { key: "person_input_tokens_day", def: "200000" },
  { key: "person_output_tokens_day", def: "50000" },
  { key: "person_cost_day", def: "", step: "0.01" },
  { key: "site_cost_day", def: "", step: "0.01" },
  { key: "tool_calls_per_turn", def: "20" },
  { key: "turn_seconds", def: "120" },
  { key: "tool_call_seconds", def: "15" },
  { key: "tool_result_tokens", def: "8000" },
];

function Editor({ entry, can, reason }: { entry: SettingsEntry; can: boolean; reason?: string }) {
  const t = useT(assistantMessages);
  const notify = useNotify();
  const status = useStatus();
  const saved = useMemo(() => structuredClone((entry.doc ?? {}) as Settings), [entry]);
  const [d, setD] = useState<Settings>(saved);
  const save = useSaveSettingsDoc(SETTINGS_BASE);
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? "model";
  const setTab = (x: Tab) => setParams((p) => { p.set("tab", x); return p; }, { replace: true });
  const off = !can;
  const changes = countChanges(saved, d);
  const set = <S extends keyof Settings>(section: S, key: string, value: unknown) => setD((x) => setField(x, section, key, value));
  const kind = d.provider?.kind ?? "off";
  const models = [...new Set([d.models?.chat, d.models?.deep, d.models?.light].filter((m): m is string => !!m))];
  const tr = (k: string) => t(k as Key);

  const onSave = (note: string) =>
    save.mutate(
      { scope: SCOPE, version: entry.version, doc: d, note },
      {
        onSuccess: (e) => notify({ type: "success", header: t("settingsSaved", { version: e.version }) }),
        onError: (e) => notify({ type: "error", header: t("settingsSaveFailed"), content: e.message }),
      },
    );

  const section = (title: string, description: string, children: ReactNode) => (
    <Container title={title} description={description}>
      {children}
    </Container>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-fg-muted">
        {status.data && (
          <Badge tone={status.data.mode === "off" ? "neutral" : status.data.mode === "replay" ? "warn" : "ok"}>
            {t("modeNow", { mode: t(`mode_${status.data.mode}`) })}
          </Badge>
        )}
        {entry.version > 0 ? (
          <>
            <span>{t("versionLine", { version: entry.version, who: entry.updated_by, when: formatDateTime(entry.updated_at) })}</span>
            <SettingsHistoryButton base={SETTINGS_BASE} scope={SCOPE} label={t("settingsTitle")} current={entry.version} canRollback={can} onNotice={notify} />
          </>
        ) : (
          <span>{t("defaultsLine")}</span>
        )}
      </div>

      <Tabs label={t("settingsTitle")} panelId="assistant-settings" value={tab} onChange={setTab} tabs={TABS.map((id) => ({ id, label: t(TAB_LABEL[id]) }))} />
      <div role="tabpanel" id="assistant-settings" aria-labelledby={tabId("assistant-settings", tab)} className="flex flex-col gap-4">
        {tab === "model" && (
          <>
      {section(
        t("providerTitle"),
        t("providerHint"),
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("providerKind")}>
            <Select value={kind} disabled={off} onChange={(e) => set("provider", "kind", e.target.value)} options={(["off", "claude", "local"] as const).map((k) => ({ value: k, label: t(`mode_${k}`) }))} />
          </Field>
          {kind === "claude" && (
            <Field label={t("providerPlatform")}>
              <Select
                value={d.provider?.platform ?? "anthropic"}
                disabled={off}
                onChange={(e) => set("provider", "platform", e.target.value)}
                options={(["anthropic", "bedrock", "vertex"] as const).map((k) => ({ value: k, label: t(`platform_${k}`) }))}
              />
            </Field>
          )}
          {kind === "local" && (
            <>
              <Field label={t("providerUrl")} hint={t("providerUrlHint")}>
                <Input type="url" value={d.provider?.base_url ?? ""} disabled={off} onChange={(e) => set("provider", "base_url", e.target.value.trim())} />
              </Field>
              <div className="sm:col-span-2">
                <Toggle checked={!!d.provider?.images} disabled={off} onChange={(v) => set("provider", "images", v || undefined)}>
                  {t("providerImages")}
                </Toggle>
              </div>
            </>
          )}
          <p className="text-xs text-fg-muted sm:col-span-2">{t("providerKey")}</p>
        </div>,
      )}
      {section(
        t("modelsTitle"),
        t("modelsHint"),
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {(["chat", "deep", "light"] as const).map((m) => (
            <div key={m} className="flex flex-col gap-2">
              <Field label={tr(`model_${m}`)} hint={tr(`model_${m}_hint`)}>
                <Input value={d.models?.[m] ?? ""} disabled={off} onChange={(e) => set("models", m, e.target.value.trim())} />
              </Field>
              <Field label={t("effortField", { model: tr(`model_${m}`) })}>
                <Select
                  value={d.effort?.[m] ?? ""}
                  disabled={off}
                  onChange={(e) => set("effort", m, e.target.value)}
                  options={[{ value: "", label: t("effortDefault") }, ...["low", "medium", "high", "max"].map((v) => ({ value: v, label: tr(`effort_${v}`) }))]}
                />
              </Field>
            </div>
          ))}
        </div>,
      )}
      {section(
        t("pricesTitle"),
        t("pricesHint"),
        models.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("pricesNone")}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {models.map((m) => (
              <fieldset key={m} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <legend className="mb-1 font-mono text-xs text-fg">{m}</legend>
                {(["input", "output", "cache_read", "cache_write"] as const).map((k) => (
                  <NumField
                    key={k}
                    label={tr(`price_${k}`)}
                    value={d.prices?.[m]?.[k]}
                    placeholder=""
                    step="0.01"
                    min={0}
                    disabled={off}
                    onChange={(v) =>
                      setD((x) => {
                        const p = { ...(x.prices?.[m] ?? {}) };
                        if (v === undefined) delete p[k];
                        else p[k] = v;
                        const prices = { ...(x.prices ?? {}) };
                        if (Object.keys(p).length === 0) delete prices[m];
                        else prices[m] = p;
                        const { prices: _, ...rest } = x;
                        return Object.keys(prices).length === 0 ? rest : { ...rest, prices };
                      })
                    }
                  />
                ))}
              </fieldset>
            ))}
          </div>
        ),
      )}
          </>
        )}
        {tab === "data" && (
          <>
      {section(
        t("egressTitle"),
        t("egressHint"),
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumField label={t("egressDecimals")} hint={t("egressDecimalsHint")} value={d.egress?.coordinate_decimals} placeholder="2" min={0} max={6} disabled={off} onChange={(v) => set("egress", "coordinate_decimals", v)} />
          <Field label={t("egressOperatorText")}>
            <Select value={d.egress?.operator_text ?? "allow"} disabled={off} onChange={(e) => set("egress", "operator_text", e.target.value)} options={[{ value: "allow", label: t("allow") }, { value: "strip", label: t("strip") }]} />
          </Field>
          <Field label={t("egressImages")}>
            <Select value={d.egress?.images ?? "never"} disabled={off} onChange={(e) => set("egress", "images", e.target.value)} options={[{ value: "never", label: t("never") }, { value: "on_request", label: t("onRequest") }]} />
          </Field>
          <Field label={t("egressStations")}>
            <Select value={d.egress?.stations ?? "allow"} disabled={off} onChange={(e) => set("egress", "stations", e.target.value)} options={[{ value: "allow", label: t("asIs") }, { value: "pseudonymise", label: t("pseudonymise") }]} />
          </Field>
        </div>,
      )}
      {section(
        t("retentionTitle"),
        t("retentionHint"),
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumField label={t("retentionConversations")} hint={t("zeroForever")} value={d.retention?.conversations_days} placeholder="365" min={0} disabled={off} onChange={(v) => set("retention", "conversations_days", v)} />
          <NumField label={t("retentionUsage")} hint={t("zeroForever")} value={d.retention?.usage_days} placeholder="0" min={0} disabled={off} onChange={(v) => set("retention", "usage_days", v)} />
        </div>,
      )}
      {section(
        t("languagesTitle"),
        t("languagesHint"),
        <div className="flex flex-wrap gap-4">
          {(["en", "id"] as const).map((l) => {
            const langs = d.languages ?? ["en", "id"];
            return (
              <Checkbox
                key={l}
                checked={langs.includes(l)}
                disabled={off || (langs.length === 1 && langs.includes(l))}
                onChange={(v) => setD((x) => ({ ...x, languages: v ? [...new Set([...(x.languages ?? ["en", "id"]), l])] : (x.languages ?? ["en", "id"]).filter((y) => y !== l) }))}
              >
                {tr(`lang_${l}`)}
              </Checkbox>
            );
          })}
        </div>,
      )}
          </>
        )}
        {tab === "limits" && (
          <>
      {section(
        t("limitsTitle"),
        t("limitsHint"),
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {LIMITS.map((f) => (
            <NumField key={f.key} label={tr(`limit_${f.key}`)} value={d.limits?.[f.key]} placeholder={f.def || t("noLimit")} step={f.step} min={0} disabled={off} onChange={(v) => set("limits", f.key, v)} />
          ))}
        </div>,
      )}
          </>
        )}
      </div>

      <SettingsSaveBar changes={changes} saving={save.isPending} can={can} reason={reason} onSave={onSave} onReset={() => setD(saved)} />
    </div>
  );
}
