import { useMemo, useState } from "react";
import { ArrowRight, Plus, Trash2 } from "lucide-react";
import { useNotify, useT } from "@openkaldera/app-sdk";
import {
  formatDateTime,
  SettingsHistoryButton,
  SettingsSaveBar,
  SettingsTransfer,
  useEventStreams,
  usePlatformPermissions,
  useSaveSettingsDoc,
  useSettingsDocs,
  type SettingsEntry,
} from "@openkaldera/sdk";
import { Button, Container, ErrorState, Field, Input, Loading, PageHeader } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import { layerName } from "../shared/labels";
import { countChanges, EMPTY_RULES, formatDuration, parseDuration, platformRulesSchema, toDoc, type PlatformRules } from "./rules";

const BASE = "/api/health/v1/settings";
const LAYERS = ["applications", "data-services", "streams", "acquisition", "connectivity", "field-infrastructure"];
const UPDATE = "health.settings.update";

/** The health rules: lag limits beside each consumer group, staleness, derived-product freshness and owners. */
export function HealthSettingsPage() {
  const t = useT(streamHealthMessages);
  const notify = useNotify();
  const docs = useSettingsDocs(BASE);
  const perms = usePlatformPermissions([UPDATE]);
  const can = perms.can(UPDATE);
  const reason = perms.reason(UPDATE);
  const header = (
    <PageHeader
      title={t("rulesTitle")}
      description={t("rulesDescription")}
      actions={<SettingsTransfer base={BASE} filename="health-rules.json" canImport={can} importReason={reason} onNotice={notify} />}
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
  const platform = docs.data.get("platform");
  return (
    <>
      {header}
      <RulesEditor key={platform?.version ?? 0} entry={platform} can={can} reason={reason} />
    </>
  );
}

function RulesEditor({ entry, can, reason }: { entry: SettingsEntry | undefined; can: boolean; reason?: string }) {
  const t = useT(streamHealthMessages);
  const notify = useNotify();
  const saved = useMemo(() => (entry ? platformRulesSchema.parse(entry.doc) : EMPTY_RULES), [entry]);
  const [draft, setDraft] = useState<PlatformRules>(saved);
  const save = useSaveSettingsDoc(BASE);
  const changes = countChanges(toDoc(saved), toDoc(draft));
  const invalid = invalidFields(draft);
  const onSave = (note: string) =>
    save.mutate(
      { scope: "platform", version: entry?.version ?? 0, doc: toDoc(draft), note },
      {
        onSuccess: (e) => notify({ type: "success", header: t("rulesSaved", { version: e.version }) }),
        onError: (e) => notify({ type: "error", header: t("rulesSaveFailed"), content: e.message }),
      },
    );
  return (
    <>
      <p className="mb-4 text-sm text-fg-muted">
        {entry ? t("rulesVersionLine", { version: entry.version, who: entry.updated_by, when: formatDateTime(entry.updated_at) }) : t("rulesNone")}
        {entry && (
          <span className="ml-2 inline-block align-middle">
            <SettingsHistoryButton base={BASE} scope="platform" label={t("rulesPlatformScope")} current={entry.version} canRollback={can} onNotice={notify} />
          </span>
        )}
      </p>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-6">
          <LagLimits draft={draft} setDraft={setDraft} disabled={!can} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Freshness draft={draft} setDraft={setDraft} disabled={!can} />
          <Owners draft={draft} setDraft={setDraft} disabled={!can} />
        </div>
      </div>
      <SettingsSaveBar
        changes={changes}
        saving={save.isPending}
        can={can && invalid.length === 0}
        reason={!can ? reason : invalid.length ? t("rulesInvalid", { fields: invalid.join(", ") }) : undefined}
        onSave={onSave}
        onReset={() => setDraft(saved)}
      />
    </>
  );
}

function invalidFields(d: PlatformRules): string[] {
  const out: string[] = [];
  if (d.stale_after && parseDuration(d.stale_after) === null) out.push("stale_after");
  if (d.kafka_lag.after && parseDuration(d.kafka_lag.after) === null) out.push("kafka_lag.after");
  for (const [g, v] of Object.entries(d.kafka_lag.groups)) if (v && v !== "off" && parseDuration(v) === null) out.push(g);
  for (const a of d.apps) if (parseDuration(a.freshness) === null || !/^[A-Z0-9]{3}$/.test(a.input_channel) || !/^[A-Z0-9]{3}$/.test(a.output_channel)) out.push(a.name || "app");
  return out;
}

type Edit = { draft: PlatformRules; setDraft: (f: (d: PlatformRules) => PlatformRules) => void; disabled: boolean };

/** Each consumer group's lag now against its limit, and the cap of half the topic's retention. */
function LagLimits({ draft, setDraft, disabled }: Edit) {
  const t = useT(streamHealthMessages);
  const streams = useEventStreams();
  const def = parseDuration(draft.kafka_lag.after) ?? 15 * 60_000;
  const retention = new Map((streams.data?.topics ?? []).map((x) => [x.name, x.retention_ms]));
  const groups = new Map<string, { lag: number | null; cap: number | null }>();
  for (const g of streams.data?.groups ?? []) {
    const lags = g.topics.map((x) => x.lag_seconds).filter((x): x is number => x !== null);
    const caps = g.topics.map((x) => retention.get(x.topic) ?? 0).filter((x) => x > 0);
    groups.set(g.id, { lag: lags.length ? Math.max(...lags) * 1000 : null, cap: caps.length ? Math.min(...caps) / 2 : null });
  }
  for (const g of Object.keys(draft.kafka_lag.groups)) if (!groups.has(g)) groups.set(g, { lag: null, cap: null });
  const setGroup = (g: string, v: string) => setDraft((d) => ({ ...d, kafka_lag: { ...d.kafka_lag, groups: { ...d.kafka_lag.groups, [g]: v } } }));
  return (
    <Container title={t("rulesLagTitle")} description={t("rulesLagHint")}>
      <div className="mb-4 max-w-xs">
        <Field label={t("rulesLagDefault")} hint={t("rulesDurationHint")} error={draft.kafka_lag.after && parseDuration(draft.kafka_lag.after) === null ? t("rulesDurationInvalid") : null}>
          <Input value={draft.kafka_lag.after} placeholder="15m" disabled={disabled} onChange={(e) => setDraft((d) => ({ ...d, kafka_lag: { ...d.kafka_lag, after: e.target.value.trim() } }))} />
        </Field>
      </div>
      {groups.size === 0 ? (
        <p className="text-sm text-fg-muted">{streams.isPending ? t("loading") : t("rulesNoGroups")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([g, s]) => {
            const raw = draft.kafka_lag.groups[g] ?? "";
            const off = raw === "off";
            const limit = off ? null : (parseDuration(raw) ?? def);
            return (
              <li key={g} className="grid grid-cols-1 items-center gap-2 py-2.5 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_7rem]">
                <span className="truncate font-mono text-sm" title={g}>
                  {g}
                </span>
                <LagBar lag={s.lag} limit={limit} cap={s.cap} label={g} />
                <Input
                  aria-label={t("rulesLagFor", { group: g })}
                  value={raw}
                  placeholder={formatDuration(def)}
                  disabled={disabled}
                  invalid={!!raw && !off && parseDuration(raw) === null}
                  onChange={(e) => setGroup(g, e.target.value.trim())}
                />
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-3 text-xs text-fg-muted">{t("rulesLagLegend")}</p>
    </Container>
  );
}

function LagBar({ lag, limit, cap, label }: { lag: number | null; limit: number | null; cap: number | null; label: string }) {
  const t = useT(streamHealthMessages);
  const effective = limit !== null && cap !== null ? Math.min(limit, cap) : limit;
  const max = Math.max(lag ?? 0, limit ?? 0, cap ?? 0, 60_000) * 1.1;
  const pct = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  const over = lag !== null && effective !== null && lag > effective;
  const text =
    limit === null
      ? t("rulesLagOff", { lag: lag === null ? "–" : formatDuration(lag) })
      : t("rulesLagText", { lag: lag === null ? "–" : formatDuration(lag), limit: formatDuration(effective ?? limit) });
  return (
    <div className="min-w-0" role="img" aria-label={`${label}: ${text}`}>
      <div className="relative h-3 rounded-sm bg-surface-2">
        {lag !== null && <div className="absolute inset-y-0 left-0 rounded-sm" style={{ width: pct(lag), background: over ? "var(--c-bad)" : "var(--c-accent)" }} />}
        {cap !== null && <div className="absolute inset-y-0 right-0 bg-[repeating-linear-gradient(135deg,var(--c-line-strong)_0_2px,transparent_2px_5px)]" style={{ left: pct(cap) }} />}
        {limit !== null && <div className="absolute -inset-y-1 w-0.5 bg-warn" style={{ left: pct(limit) }} />}
      </div>
      <div className={`mt-0.5 text-xs ${over ? "font-medium text-bad" : "text-fg-muted"}`}>{text}</div>
    </div>
  );
}

/** When a stream counts as stale, and how fresh each derived product must be. */
function Freshness({ draft, setDraft, disabled }: Edit) {
  const t = useT(streamHealthMessages);
  const stale = parseDuration(draft.stale_after) ?? 60_000;
  const span = Math.max(stale * 3, ...draft.apps.map((a) => (parseDuration(a.freshness) ?? 0) * 1.2));
  const pct = (v: number) => `${Math.min(100, (v / span) * 100)}%`;
  const setApp = (i: number, p: Partial<PlatformRules["apps"][number]>) => setDraft((d) => ({ ...d, apps: d.apps.map((a, j) => (j === i ? { ...a, ...p } : a)) }));
  return (
    <Container
      title={t("rulesFreshTitle")}
      description={t("rulesFreshHint")}
      actions={
        <Button size="sm" disabled={disabled} onClick={() => setDraft((d) => ({ ...d, apps: [...d.apps, { name: "", input_channel: "HHZ", output_location: "", output_channel: "", freshness: "5m" }] }))}>
          <Plus aria-hidden className="size-4" />
          {t("rulesAddProduct")}
        </Button>
      }
    >
      <div className="grid grid-cols-1 items-center gap-x-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_6rem] gap-y-2">
        <span className="text-sm font-medium">{t("rulesStaleAfter")}</span>
        <Scale value={stale} tone="var(--c-accent)" label={t("rulesStaleAria", { d: formatDuration(stale) })} pct={pct} />
        <Input aria-label={t("rulesStaleAfter")} value={draft.stale_after} placeholder="1m" disabled={disabled} invalid={!!draft.stale_after && parseDuration(draft.stale_after) === null} onChange={(e) => setDraft((d) => ({ ...d, stale_after: e.target.value.trim() }))} />
        {draft.apps.map((a, i) => {
          const f = parseDuration(a.freshness);
          return (
            <div key={i} className="contents">
              <div className="flex min-w-0 flex-col gap-1">
                <Input aria-label={t("rulesProductName")} value={a.name} disabled={disabled} placeholder={t("rulesProductName")} onChange={(e) => setApp(i, { name: e.target.value.trim().toLowerCase() })} />
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1fr)] items-center gap-1">
                  <Input aria-label={t("rulesInputChannel")} value={a.input_channel} disabled={disabled} className="text-center font-mono" onChange={(e) => setApp(i, { input_channel: e.target.value.trim().toUpperCase() })} />
                  <ArrowRight aria-hidden className="size-3 shrink-0 text-fg-muted" />
                  <Input aria-label={t("rulesOutputLocation")} value={a.output_location} disabled={disabled} className="text-center font-mono" onChange={(e) => setApp(i, { output_location: e.target.value.trim().toUpperCase() })} />
                  <Input aria-label={t("rulesOutputChannel")} value={a.output_channel} disabled={disabled} className="text-center font-mono" onChange={(e) => setApp(i, { output_channel: e.target.value.trim().toUpperCase() })} />
                </div>
              </div>
              <Scale value={f ?? 0} tone="var(--c-info)" label={t("rulesFreshAria", { name: a.name, d: f ? formatDuration(f) : "–" })} pct={pct} />
              <div className="flex items-center gap-1">
                <Input aria-label={t("rulesFreshnessFor", { name: a.name })} value={a.freshness} disabled={disabled} invalid={f === null} onChange={(e) => setApp(i, { freshness: e.target.value.trim() })} />
                <Button size="sm" variant="ghost" iconOnly aria-label={t("rulesRemoveProduct", { name: a.name })} disabled={disabled} onClick={() => setDraft((d) => ({ ...d, apps: d.apps.filter((_, j) => j !== i) }))}>
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </Container>
  );
}

function Scale({ value, tone, label, pct }: { value: number; tone: string; label: string; pct: (v: number) => string }) {
  return (
    <div className="relative h-3 rounded-sm bg-surface-2" role="img" aria-label={label}>
      <div className="absolute inset-y-0 left-0 rounded-sm opacity-30" style={{ width: pct(value), background: tone }} />
      <div className="absolute -inset-y-1 w-0.5" style={{ left: pct(value), background: tone }} />
      <span className="absolute -bottom-4 text-xs text-fg-muted" style={{ left: pct(value), transform: "translateX(-50%)" }} aria-hidden>
        {value ? formatDuration(value) : ""}
      </span>
    </div>
  );
}

/** Who is told when an incident opens in each layer, bottom of the stack last as on the fault ladder. */
function Owners({ draft, setDraft, disabled }: Edit) {
  const t = useT(streamHealthMessages);
  const set = (layer: string, p: { team?: string; webhook?: string }) =>
    setDraft((d) => ({ ...d, owners: { ...d.owners, [layer]: { team: d.owners[layer]?.team ?? "", webhook: d.owners[layer]?.webhook ?? "", ...p } } }));
  return (
    <Container title={t("rulesOwnersTitle")} description={t("rulesOwnersHint")}>
      <ol className="flex flex-col gap-2">
        {LAYERS.map((layer) => (
          <li key={layer} className="grid grid-cols-1 items-center gap-2 rounded-lg border border-line px-3 py-2 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_minmax(0,1.4fr)]">
            <span className="text-sm font-medium">{layerName(layer)}</span>
            <Input aria-label={t("rulesTeamFor", { layer: layerName(layer) })} placeholder={t("rulesTeam")} value={draft.owners[layer]?.team ?? ""} disabled={disabled} onChange={(e) => set(layer, { team: e.target.value })} />
            <Input aria-label={t("rulesWebhookFor", { layer: layerName(layer) })} placeholder={t("rulesWebhook")} value={draft.owners[layer]?.webhook ?? ""} disabled={disabled} onChange={(e) => set(layer, { webhook: e.target.value.trim() })} />
          </li>
        ))}
      </ol>
    </Container>
  );
}
