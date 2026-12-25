/** A volcano's alert rules, edited as cards: the event types counted, the measure over a window against a
 * threshold, the severity, and the routes (from the alert routing) that would send each rule's alerts. */
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { Plus, Trash2 } from "lucide-react";
import { Link } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions, useSettingsDocs } from "@openkaldera/sdk";
import { Button, Container, Field, Input, Select } from "@openkaldera/ui";
import { useTypes } from "../api/eventTypes";
import { ROUTING_BASE, ROUTING_SCOPE, routeMatches, SEVERITIES, type RoutingDoc } from "../api/routing";
import type { VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { KIND_ICON, SEVERITY_DOT } from "../routing/icons";
import { TypeChip } from "../shared/TypeChip";

type Rule = NonNullable<NonNullable<VolcanoDoc["alerts"]>["rules"]>[number];
const RULE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MEASURES = ["count", "energy_j", "magnitude_max"] as const;
const UNITS = { unitMinutes: 60, unitHours: 3600, unitDays: 86_400 } as const;
type Unit = keyof typeof UNITS;

const unitOf = (s: number): Unit => (s % 86_400 === 0 ? "unitDays" : s % 3600 === 0 ? "unitHours" : "unitMinutes");

/** The rules that would not save, by id, for the save bar. */
export function rulesInvalid(d: VolcanoDoc): string[] {
  const rules = d.alerts?.rules ?? [];
  return rules
    .filter((r, i) => !RULE_ID_RE.test(r.id) || rules.findIndex((x) => x.id === r.id) !== i || r.types.length === 0 || !(r.threshold > 0) || r.window_s < 60 || r.window_s > 31 * 86_400)
    .map((r) => `alerts.${r.id || "?"}`);
}

type Edit = { d: VolcanoDoc; set: (f: (d: VolcanoDoc) => VolcanoDoc) => void; disabled: boolean };

export function AlertRulesCard({ d, set, disabled, volcano }: Edit & { volcano: string }) {
  const t = useT(settingsMessages);
  const perms = usePlatformPermissions(["events.routing.read"]);
  const rules = d.alerts?.rules ?? [];
  const setRules = (f: (r: Rule[]) => Rule[]) => set((x) => ({ ...x, alerts: { ...x.alerts, rules: f(x.alerts?.rules ?? []) } }));
  const add = () => {
    let i = rules.length + 1;
    while (rules.some((r) => r.id === `rule-${i}`)) i++;
    setRules((r) => [...r, { id: `rule-${i}`, display_name: "", types: [], measure: "count", window_s: 3600, threshold: 10, severity: "warning" }]);
  };
  return (
    <Container
      title={t("alertRules")}
      description={t("rulesEditorBody")}
      actions={<Button size="sm" onClick={add} disabled={disabled}><Plus aria-hidden className="size-4" />{t("addRule")}</Button>}
    >
      {rules.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("noRules")}</p>
      ) : (
        <ul className="grid gap-3">
          {rules.map((r, i) => (
            <RuleCard
              key={i}
              r={r}
              taken={rules.filter((_, j) => j !== i).map((x) => x.id)}
              disabled={disabled}
              routes={perms.can("events.routing.read") ? <RuleRoutes volcano={volcano} rule={r} /> : <span className="text-fg-subtle">{t("ruleRoutesHidden")}</span>}
              onChange={(v) => setRules((all) => all.map((x, j) => (j === i ? v : x)))}
              onRemove={() => setRules((all) => all.filter((_, j) => j !== i))}
            />
          ))}
        </ul>
      )}
    </Container>
  );
}

function RuleCard({ r, taken, disabled, routes, onChange, onRemove }: { r: Rule; taken: string[]; disabled: boolean; routes: ReactNode; onChange: (r: Rule) => void; onRemove: () => void }) {
  const t = useT(settingsMessages);
  const types = useTypes();
  const [unit, setUnit] = useState<Unit>(() => unitOf(r.window_s));
  const set = (p: Partial<Rule>) => onChange({ ...r, ...p });
  const idBad = !RULE_ID_RE.test(r.id) || taken.includes(r.id) ? t("ruleIdInvalid") : null;
  const gj = r.measure === "energy_j";
  const known = types.data ?? [];
  const shown = [...known.filter((x) => x.active || r.types.includes(x.code)).map((x) => ({ code: x.code, color: x.color })), ...r.types.filter((c) => !known.some((x) => x.code === c)).map((code) => ({ code, color: "#868e96" }))];
  return (
    <li className="rounded-lg border border-line p-3">
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <span aria-hidden className={clsx("mb-3 size-2.5 shrink-0 rounded-full", SEVERITY_DOT[r.severity] ?? "bg-info")} />
        <div className="min-w-32 flex-1">
          <Field label={t("ruleName")}>
            <Input value={r.display_name ?? ""} placeholder={r.id} disabled={disabled} onChange={(e) => set({ display_name: e.target.value })} />
          </Field>
        </div>
        <div className="w-40">
          <Field label={t("ruleId")} error={idBad}>
            <Input value={r.id} disabled={disabled} invalid={!!idBad} className="font-mono" onChange={(e) => set({ id: e.target.value.trim() })} />
          </Field>
        </div>
        <Button size="sm" variant="ghost" onClick={onRemove} disabled={disabled} aria-label={t("removeRule", { name: r.display_name || r.id })}>
          <Trash2 aria-hidden className="size-4" />
        </Button>
      </div>
      <div role="group" aria-label={t("ruleTypes")} className="mb-3">
        <span className="mb-1.5 block text-xs font-medium text-fg">{t("ruleTypes")}</span>
        <div className="flex flex-wrap gap-1.5">
          {shown.map((x) => {
            const on = r.types.includes(x.code);
            return (
              <button
                key={x.code}
                type="button"
                aria-pressed={on}
                disabled={disabled}
                onClick={() => set({ types: on ? r.types.filter((c) => c !== x.code) : [...r.types, x.code] })}
                className={clsx("rounded-full p-0.5 ring-2 disabled:opacity-60", on ? "ring-accent" : "opacity-50 ring-transparent hover:opacity-80")}
              >
                <TypeChip code={x.code} color={x.color} />
              </button>
            );
          })}
        </div>
        {r.types.length === 0 && <p className="mt-1 text-xs text-bad">{t("ruleTypesNeeded")}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Field label={t("ruleMeasure")}>
          <Select value={r.measure} disabled={disabled} onChange={(e) => set({ measure: e.target.value })} options={MEASURES.map((m) => ({ value: m, label: t(`measure_${m}`) }))} />
        </Field>
        <Field label={t("ruleWindow")}>
          <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-1.5">
            <Input type="number" min={1} value={r.window_s / UNITS[unit]} disabled={disabled} aria-label={t("ruleWindow")} onChange={(e) => set({ window_s: Math.max(1, Math.round(Number(e.target.value) || 1)) * UNITS[unit] })} />
            <Select
              aria-label={t("ruleWindowUnit")}
              value={unit}
              disabled={disabled}
              onChange={(e) => {
                const u = e.target.value as Unit;
                setUnit(u);
                set({ window_s: Math.max(1, Math.round(r.window_s / UNITS[unit])) * UNITS[u] });
              }}
              options={(Object.keys(UNITS) as Unit[]).map((u) => ({ value: u, label: t(u) }))}
            />
          </div>
        </Field>
        <Field label={gj ? t("ruleThresholdGj") : t("ruleThreshold")}>
          <Input type="number" min={0} step="any" value={gj ? r.threshold / 1e9 : r.threshold} disabled={disabled} onChange={(e) => set({ threshold: (Number(e.target.value) || 0) * (gj ? 1e9 : 1) })} />
        </Field>
        <Field label={t("ruleSeverity")}>
          <Select value={r.severity} disabled={disabled} onChange={(e) => set({ severity: e.target.value })} options={SEVERITIES.map((s) => ({ value: s, label: t(`severity_${s}`) }))} />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
        <span className="font-medium text-fg">{t("ruleRoutes")}</span>
        {routes}
      </div>
    </li>
  );
}

/** The routes that would send this rule's alerts, and where they go. */
function RuleRoutes({ volcano, rule }: { volcano: string; rule: Rule }) {
  const t = useT(settingsMessages);
  const docs = useSettingsDocs(ROUTING_BASE);
  const doc = docs.data?.get(ROUTING_SCOPE)?.doc as RoutingDoc | undefined;
  if (!docs.data) return null;
  const matching = (doc?.routes ?? []).filter((r) => routeMatches(r, volcano, rule.id, rule.severity));
  if (matching.length === 0) return <Link to="../alert-routing" relative="path" className="text-warn hover:underline">{t("ruleNoRoute")}</Link>;
  return (
    <>
      {matching.map((r) => (
        <Link key={r.name} to="../alert-routing" relative="path" className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 hover:border-accent">
          <span className="font-medium text-fg">{r.name}</span>
          {r.channels.map((c) => {
            const kind = doc?.channels?.[c]?.kind;
            const Icon = kind ? KIND_ICON[kind] : null;
            return Icon ? <Icon key={c} aria-label={c} className="size-3.5" /> : null;
          })}
        </Link>
      ))}
    </>
  );
}
