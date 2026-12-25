/** Where alerts go: channels (with the name of their secret, never its value) and the routes that pick which
 * volcanoes, rules and severities reach them, drawn as a flow from rules through routes to channels. */
import { useMemo, useState, type ReactNode } from "react";
import clsx from "clsx";
import { useSearchParams } from "react-router";
import { KeyRound, Plus, Send, Trash2 } from "lucide-react";
import { formatNumber, useNotify, useT } from "@openkaldera/app-sdk";
import { formatDateTime, SettingsHistoryButton, SettingsSaveBar, SettingsTransfer, usePlatformPermissions, useSaveSettingsDoc, useSettingsDocs, type SettingsEntry } from "@openkaldera/sdk";
import { Button, Container, EmptyState, ErrorState, Field, Input, Loading, PageHeader, Select, tabId, Tabs, Toggle } from "@openkaldera/ui";
import {
  CHANNEL_KINDS, channelProblems, EMPTY_ROUTING, NAME_RE, ROUTING_BASE, ROUTING_SCOPE, routeMatches, routingProblems, SEVERITIES, TRANSITIONS,
  useTestChannel, type Channel, type ChannelKind, type Route, type RoutingDoc,
} from "../api/routing";
import { SETTINGS_BASE, type VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { KIND_ICON, SEVERITY_DOT } from "./icons";

const READ = "events.routing.read";
const UPDATE = "events.routing.update";
const TEST = "events.alertRouting.test";
const TABS = ["routes", "channels", "messages"] as const;
type Tab = (typeof TABS)[number];


type RuleRef = { volcano: string; volcanoName: string; id: string; name: string; severity: string };

function countChanges(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a && b && typeof a === "object" && typeof b === "object") {
    let n = 0;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) n += countChanges((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
    return n;
  }
  return a === undefined && b === undefined ? 0 : 1;
}

/** Every volcano's alert rules, from the volcanoes' settings. */
function useRules(): RuleRef[] {
  const docs = useSettingsDocs(SETTINGS_BASE);
  return useMemo(() => {
    if (!docs.data) return [];
    return [...docs.data.values()]
      .sort((a, b) => a.scope.localeCompare(b.scope))
      .flatMap((e) => {
        const d = e.doc as VolcanoDoc;
        return (d.alerts?.rules ?? []).map((r) => ({ volcano: e.scope, volcanoName: d.display_name || e.scope, id: r.id, name: r.display_name || r.id, severity: r.severity }));
      });
  }, [docs.data]);
}

export function RoutingPage() {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const perms = usePlatformPermissions([READ, UPDATE, TEST]);
  const docs = useSettingsDocs(ROUTING_BASE);
  const can = perms.can(UPDATE);
  const reason = perms.reason(UPDATE);
  const header = (
    <PageHeader
      title={t("routingTitle")}
      description={t("routingDescription")}
      actions={perms.can(READ) ? <SettingsTransfer base={ROUTING_BASE} filename="alert-routing.json" canImport={can} importReason={reason} onNotice={notify} /> : undefined}
    />
  );
  if (perms.pending || (perms.can(READ) && docs.isPending)) return <Loading label={t("loading")} />;
  if (!perms.can(READ)) return <>{header}<EmptyState icon={KeyRound} title={t("routingNoAccess")} description={t("routingNoAccessBody")} /></>;
  if (docs.isError) return <>{header}<ErrorState error={docs.error} onRetry={() => docs.refetch()} /></>;
  const entry = docs.data?.get(ROUTING_SCOPE);
  return (
    <>
      {header}
      <RoutingEditor key={entry ? `v${entry.version}` : "new"} entry={entry} can={can} reason={reason} canTest={perms.can(TEST)} />
    </>
  );
}

function RoutingEditor({ entry, can, reason, canTest }: { entry: SettingsEntry | undefined; can: boolean; reason?: string; canTest: boolean }) {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const saved = useMemo(() => ({ ...EMPTY_ROUTING, ...(structuredClone(entry?.doc ?? {}) as RoutingDoc) }), [entry]);
  const [d, setD] = useState<RoutingDoc>(saved);
  const save = useSaveSettingsDoc(ROUTING_BASE);
  const rules = useRules();
  const problems = routingProblems(d);
  const channels = d.channels ?? {};
  const routes = d.routes ?? [];
  const setChannels = (f: (c: Record<string, Channel>) => Record<string, Channel>) => setD((x) => ({ ...x, channels: f(x.channels ?? {}) }));
  const setRoutes = (f: (r: Route[]) => Route[]) => setD((x) => ({ ...x, routes: f(x.routes ?? []) }));
  const onSave = (note: string) =>
    save.mutate(
      { scope: ROUTING_SCOPE, version: entry?.version ?? 0, doc: d, note },
      {
        onSuccess: (e) => notify({ type: "success", header: t("routingSaved", { version: e.version }) }),
        onError: (e) => notify({ type: "error", header: t("routingSaveFailed"), content: e.message }),
      },
    );
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? (Object.keys(saved.channels ?? {}).length ? "routes" : "channels");
  const setTab = (x: Tab) => setParams((p) => { p.set("tab", x); return p; }, { replace: true });
  const inMessages = problems.includes("console_url");
  const inChannels = routingProblems({ channels }).length > 0;
  const inRoutes = routingProblems({ channels, routes }).length > routingProblems({ channels }).length;
  const fix = (bad: boolean) => (bad ? t("markFix") : undefined);
  const tabs = [
    { id: "routes" as const, label: t("routingRoutes"), mark: fix(inRoutes) },
    { id: "channels" as const, label: t("routingChannels"), mark: fix(inChannels) },
    { id: "messages" as const, label: t("routingMessages"), mark: fix(inMessages) },
  ];
  const addChannel = () => {
    let i = Object.keys(channels).length + 1;
    while (channels[`channel-${i}`]) i++;
    setChannels((c) => ({ ...c, [`channel-${i}`]: { kind: "telegram" } }));
  };
  const renameChannel = (from: string, to: string) => {
    setD((x) => {
      const next: Record<string, Channel> = {};
      for (const [k, v] of Object.entries(x.channels ?? {})) next[k === from ? to : k] = v;
      return { ...x, channels: next, routes: (x.routes ?? []).map((r) => ({ ...r, channels: r.channels.map((c) => (c === from ? to : c)) })) };
    });
  };
  const addRoute = () => {
    let i = routes.length + 1;
    while (routes.some((r) => r.name === `route-${i}`)) i++;
    setRoutes((r) => [...r, { name: `route-${i}`, channels: [], transitions: ["firing", "resolved"] }]);
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-fg-muted">
        {entry ? (
          <>
            <span>{t("versionLine", { version: entry.version, who: entry.updated_by, when: formatDateTime(entry.updated_at) })}</span>
            <SettingsHistoryButton base={ROUTING_BASE} scope={ROUTING_SCOPE} label={t("routingTitle")} current={entry.version} canRollback={can} onNotice={notify} />
          </>
        ) : (
          <span>{t("routingNew")}</span>
        )}
      </div>
      <Tabs label={t("routingTitle")} panelId="alert-routing" value={tab} onChange={setTab} tabs={tabs} />
      <div role="tabpanel" id="alert-routing" aria-labelledby={tabId("alert-routing", tab)} className="mt-5">
        {tab === "routes" && (
          <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
          <Container title={t("routingRoutes")} description={t("routingRoutesBody")} actions={<Button size="sm" onClick={addRoute} disabled={!can || Object.keys(channels).length === 0} disabledReason={!can ? reason : t("addChannelFirst")}><Plus aria-hidden className="size-4" />{t("addRoute")}</Button>}>
            {routes.length === 0 ? (
              <p className="text-sm text-fg-muted">{t("noRoutes")}</p>
            ) : (
              <ul className="grid gap-3">
                {routes.map((r, i) => (
                  <RouteCard
                    key={i}
                    r={r}
                    channels={channels}
                    rules={rules}
                    taken={routes.filter((_, j) => j !== i).map((x) => x.name)}
                    disabled={!can}
                    onChange={(v) => setRoutes((all) => all.map((x, j) => (j === i ? v : x)))}
                    onRemove={() => setRoutes((all) => all.filter((_, j) => j !== i))}
                  />
                ))}
              </ul>
            )}
          </Container>
          <Container title={t("routingFlow")} description={t("routingFlowBody")}>
            <Flow rules={rules} routes={routes} channels={channels} />
          </Container>
          </div>
        )}
        {tab === "channels" && (
          <Container title={t("routingChannels")} description={t("routingChannelsBody")} actions={<Button size="sm" onClick={addChannel} disabled={!can} disabledReason={can ? undefined : reason}><Plus aria-hidden className="size-4" />{t("addChannel")}</Button>}>
            {Object.keys(channels).length === 0 ? (
              <p className="text-sm text-fg-muted">{t("noChannels")}</p>
            ) : (
              <ul className="grid items-start gap-3 xl:grid-cols-2">
                {Object.entries(channels).map(([name, c]) => (
                  <ChannelCard
                    key={name}
                    name={name}
                    c={c}
                    others={Object.keys(channels).filter((n) => n !== name)}
                    usedBy={routes.filter((r) => r.channels.includes(name)).map((r) => r.name)}
                    disabled={!can}
                    testable={canTest && !!entry && countChanges((saved.channels ?? {})[name], c) === 0}
                    onChange={(v) => setChannels((all) => ({ ...all, [name]: v }))}
                    onRename={(to) => renameChannel(name, to)}
                    onRemove={() => setChannels((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== name)))}
                  />
                ))}
              </ul>
            )}
          </Container>
        )}
        {tab === "messages" && (
          <Container title={t("routingMessages")}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("routingLanguage")}>
                <Select value={d.language ?? "id"} disabled={!can} onChange={(e) => setD((x) => ({ ...x, language: e.target.value as "id" | "en" }))} options={[{ value: "id", label: "Bahasa Indonesia" }, { value: "en", label: "English" }]} />
              </Field>
              <Field label={t("routingConsoleUrl")} hint={t("routingConsoleUrlHint")} error={d.console_url && problems.includes("console_url") ? t("routingConsoleUrlBad") : null}>
                <Input value={d.console_url ?? ""} disabled={!can} inputMode="url" onChange={(e) => setD((x) => ({ ...x, console_url: e.target.value.trim() }))} />
              </Field>
            </div>
          </Container>
        )}
      </div>
      <SettingsSaveBar
        changes={countChanges(saved, d)}
        saving={save.isPending}
        can={can && problems.length === 0}
        reason={!can ? reason : problems.length ? t("routingInvalid", { items: problems.join(", ") }) : undefined}
        onSave={onSave}
        onReset={() => setD(saved)}
      />
    </>
  );
}

function ChannelCard({ name, c, others, usedBy, disabled, testable, onChange, onRename, onRemove }: {
  name: string; c: Channel; others: string[]; usedBy: string[]; disabled: boolean; testable: boolean;
  onChange: (c: Channel) => void; onRename: (to: string) => void; onRemove: () => void;
}) {
  const t = useT(settingsMessages);
  const [draftName, setDraftName] = useState(name);
  const test = useTestChannel();
  const Icon = KIND_ICON[c.kind];
  const nameBad = !NAME_RE.test(draftName) ? t("channelNameInvalid") : others.includes(draftName) ? t("channelNameTaken") : null;
  const problems = channelProblems(c);
  const set = (p: Partial<Channel>) => onChange({ ...c, ...p });
  const secretLabel = c.kind === "telegram" ? t("secretToken") : c.kind === "email" ? t("secretPassword") : t("secretUrl");
  return (
    <li className="rounded-lg border border-line p-3">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span aria-hidden className="grid size-8 place-items-center rounded-full bg-accent-soft text-accent"><Icon className="size-4" /></span>
        <div className="min-w-40 flex-1">
          <Field label={t("channelName")} error={nameBad}>
            <Input value={draftName} disabled={disabled} invalid={!!nameBad} onChange={(e) => setDraftName(e.target.value.trim())} onBlur={() => !nameBad && draftName !== name && onRename(draftName)} />
          </Field>
        </div>
        <Field label={t("channelKind")}>
          <Select width="auto" value={c.kind} disabled={disabled} onChange={(e) => onChange({ kind: e.target.value as ChannelKind, secret: c.secret })} options={CHANNEL_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {c.kind === "telegram" && (
          <Field label={t("chatId")} error={problems.includes("problemChatId") ? t("problemChatId") : null}>
            <Input value={c.chat_id ?? ""} disabled={disabled} onChange={(e) => set({ chat_id: e.target.value.trim() })} />
          </Field>
        )}
        {c.kind === "email" && (
          <>
            <Field label={t("emailTo")} hint={t("emailToHint")} error={problems.includes("problemTo") ? t("problemTo") : null}>
              <Input value={(c.to ?? []).join(", ")} disabled={disabled} onChange={(e) => set({ to: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
            </Field>
            <Field label={t("emailFrom")} error={problems.includes("problemFrom") ? t("problemFrom") : null}>
              <Input value={c.from ?? ""} disabled={disabled} onChange={(e) => set({ from: e.target.value.trim() })} />
            </Field>
            <Field label={t("emailSmtp")} hint={t("emailSmtpHint")} error={problems.includes("problemSmtp") ? t("problemSmtp") : null}>
              <Input value={c.smtp ?? ""} disabled={disabled} onChange={(e) => set({ smtp: e.target.value.trim() })} />
            </Field>
            <Field label={t("emailUsername")} hint={t("emailUsernameHint")}>
              <Input value={c.username ?? ""} disabled={disabled} onChange={(e) => set({ username: e.target.value.trim() || undefined })} />
            </Field>
          </>
        )}
        <Field
          label={secretLabel}
          hint={t("secretHint")}
          error={problems.includes("problemSecretName") ? t("problemSecretName") : problems.find((p) => p.startsWith("problemSecret") || p === "problemPassword") ? t(problems.find((p) => p.startsWith("problemSecret") || p === "problemPassword") as "problemSecretUrl") : null}
        >
          <Input value={c.secret ?? ""} disabled={disabled} autoComplete="off" spellCheck={false} className="font-mono" onChange={(e) => set({ secret: e.target.value.trim() || undefined })} />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span>{usedBy.length ? t("channelUsedBy", { routes: usedBy.join(", ") }) : t("channelUnused")}</span>
        <span className="ms-auto flex items-center gap-2">
          {test.data && <span role="status" className={test.data.ok ? "text-ok" : "text-bad"}>{test.data.ok ? t("testSent") : t("testFailed", { reason: test.data.error ?? "" })}</span>}
          <Button size="sm" onClick={() => test.mutate(name)} loading={test.isPending} disabled={!testable} disabledReason={testable ? undefined : t("testNeedsSaved")}>
            <Send aria-hidden className="size-4" />
            {t("testChannel")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onRemove} disabled={disabled || usedBy.length > 0} disabledReason={usedBy.length ? t("channelInUse") : undefined} aria-label={t("removeChannel", { name })}>
            <Trash2 aria-hidden className="size-4" />
          </Button>
        </span>
      </div>
    </li>
  );
}

/** A row of toggle chips; none chosen means every one. */
function Chips<V extends string>({ label, all, chosen, onChange, disabled, render, anyLabel }: {
  label: string; all: readonly V[]; chosen: readonly V[] | undefined; onChange: (v: V[]) => void; disabled: boolean; render: (v: V) => ReactNode; anyLabel?: string;
}) {
  const on = chosen ?? [];
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-fg">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {all.map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={on.includes(v)}
            disabled={disabled}
            onClick={() => onChange(on.includes(v) ? on.filter((x) => x !== v) : [...on, v])}
            className={clsx("inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs disabled:opacity-60", on.includes(v) ? "border-accent bg-accent-soft font-semibold text-fg" : "border-line text-fg-muted hover:text-fg")}
          >
            {render(v)}
          </button>
        ))}
        {anyLabel && on.length === 0 && <span className="self-center text-xs text-fg-subtle">{anyLabel}</span>}
      </div>
    </div>
  );
}

function RouteCard({ r, channels, rules, taken, disabled, onChange, onRemove }: {
  r: Route; channels: Record<string, Channel>; rules: RuleRef[]; taken: string[]; disabled: boolean; onChange: (r: Route) => void; onRemove: () => void;
}) {
  const t = useT(settingsMessages);
  const volcanoes = [...new Map(rules.map((x) => [x.volcano, x.volcanoName])).entries()];
  const ruleIds = [...new Set(rules.filter((x) => !r.volcanoes?.length || r.volcanoes.includes(x.volcano)).map((x) => x.id))];
  const nameBad = !r.name ? t("routeNameRequired") : taken.includes(r.name) ? t("routeNameTaken") : null;
  const escalate = (r.escalate_after_s ?? 0) > 0;
  const set = (p: Partial<Route>) => onChange({ ...r, ...p });
  const none = <V,>(v: V[]) => (v.length ? v : undefined);
  return (
    <li className="rounded-lg border border-line p-3">
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div className="min-w-40 flex-1">
          <Field label={t("routeName")} error={nameBad}>
            <Input value={r.name} disabled={disabled} invalid={!!nameBad} onChange={(e) => set({ name: e.target.value })} />
          </Field>
        </div>
        <Button size="sm" variant="ghost" onClick={onRemove} disabled={disabled} aria-label={t("removeRoute", { name: r.name })}>
          <Trash2 aria-hidden className="size-4" />
        </Button>
      </div>
      <div className="grid gap-3">
        {volcanoes.length > 0 && (
          <Chips label={t("routeVolcanoes")} all={volcanoes.map(([id]) => id)} chosen={r.volcanoes} disabled={disabled} anyLabel={t("anyVolcano")} onChange={(v) => set({ volcanoes: none(v) })} render={(id) => volcanoes.find(([v]) => v === id)?.[1] ?? id} />
        )}
        {ruleIds.length > 0 && <Chips label={t("routeRules")} all={ruleIds} chosen={r.rules} disabled={disabled} anyLabel={t("anyRule")} onChange={(v) => set({ rules: none(v) })} render={(id) => id} />}
        <Chips
          label={t("routeSeverities")}
          all={SEVERITIES}
          chosen={r.severities}
          disabled={disabled}
          anyLabel={t("anySeverity")}
          onChange={(v) => set({ severities: none(v) })}
          render={(s) => <><span aria-hidden className={clsx("size-2 rounded-full", SEVERITY_DOT[s])} />{t(`severity_${s}`)}</>}
        />
        <Toggle checked={escalate} disabled={disabled} onChange={(on) => set(on ? { escalate_after_s: 900, transitions: undefined } : { escalate_after_s: undefined, transitions: ["firing", "resolved"] })} description={t("escalateHint")}>
          {t("escalate")}
        </Toggle>
        {escalate ? (
          <Field label={t("escalateAfter")}>
            <Input type="number" min={1} max={10080} value={Math.round((r.escalate_after_s ?? 0) / 60)} disabled={disabled} onChange={(e) => set({ escalate_after_s: Math.max(1, Number(e.target.value) || 1) * 60 })} />
          </Field>
        ) : (
          <Chips label={t("routeTransitions")} all={TRANSITIONS} chosen={r.transitions} disabled={disabled} anyLabel={t("defaultTransitions")} onChange={(v) => set({ transitions: none(v) })} render={(x) => t(`transition_${x}`)} />
        )}
        <Chips
          label={t("routeChannels")}
          all={Object.keys(channels)}
          chosen={r.channels}
          disabled={disabled}
          anyLabel={t("routeNeedsChannel")}
          onChange={(v) => set({ channels: v })}
          render={(n) => {
            const Icon = KIND_ICON[channels[n]!.kind];
            return <><Icon aria-hidden className="size-3.5" />{n}</>;
          }}
        />
      </div>
    </li>
  );
}

const ROW = 34;

/** Rules on the left, routes in the middle, channels on the right, joined where a rule's alerts would go. */
function Flow({ rules, routes, channels }: { rules: RuleRef[]; routes: Route[]; channels: Record<string, Channel> }) {
  const t = useT(settingsMessages);
  const chNames = Object.keys(channels);
  if (routes.length === 0 && chNames.length === 0) return <p className="text-sm text-fg-muted">{t("flowEmpty")}</p>;
  const rows = Math.max(rules.length, routes.length, chNames.length, 1);
  const h = rows * ROW;
  const y = (i: number) => i * ROW + ROW / 2;
  const left: [number, number][] = [];
  rules.forEach((x, i) => routes.forEach((r, j) => routeMatches(r, x.volcano, x.id, x.severity) && left.push([i, j])));
  const right: [number, number][] = [];
  routes.forEach((r, j) => r.channels.forEach((c) => chNames.includes(c) && right.push([j, chNames.indexOf(c)])));
  const reached = new Set(right.map(([j]) => j));
  const links = (pairs: [number, number][]) => (
    <svg aria-hidden width="100%" height={h} viewBox={`0 0 40 ${h}`} preserveAspectRatio="none" className="text-accent">
      {pairs.map(([a, b]) => (
        <path key={`${a}-${b}`} d={`M0 ${y(a)} C20 ${y(a)} 20 ${y(b)} 40 ${y(b)}`} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" opacity={0.7} />
      ))}
    </svg>
  );
  const cell = "flex items-center gap-1.5 truncate text-xs";
  return (
    <figure aria-label={t("routingFlow")}>
      <div className="mb-1 grid grid-cols-[minmax(0,1fr)_2rem_minmax(0,1fr)_2rem_minmax(0,1fr)] text-xs font-medium text-fg-muted">
        <span>{t("flowRules")}</span><span /><span>{t("flowRoutes")}</span><span /><span>{t("flowChannels")}</span>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_2rem_minmax(0,1fr)_2rem_minmax(0,1fr)]">
        <ul style={{ height: h }}>
          {rules.length === 0 ? (
            <li className={clsx(cell, "text-fg-subtle")} style={{ height: ROW }}>{t("flowNoRules")}</li>
          ) : (
            rules.map((x) => (
              <li key={`${x.volcano}/${x.id}`} className={cell} style={{ height: ROW }} title={`${x.volcanoName} · ${x.name}`}>
                <span aria-hidden className={clsx("size-2 shrink-0 rounded-full", SEVERITY_DOT[x.severity] ?? "bg-info")} />
                <span className="truncate"><span className="text-fg-muted">{x.volcanoName} · </span>{x.name}</span>
              </li>
            ))
          )}
        </ul>
        {links(left)}
        <ul style={{ height: h }}>
          {routes.map((r, j) => (
            <li key={j} className={clsx(cell, "font-medium", reached.has(j) ? "text-fg" : "text-fg-subtle")} style={{ height: ROW }}>
              <span className="truncate rounded border border-line bg-surface-2 px-1.5 py-0.5">{r.name || "?"}</span>
              {(r.escalate_after_s ?? 0) > 0 && <span className="shrink-0 text-fg-muted">{t("flowAfter", { min: formatNumber((r.escalate_after_s ?? 0) / 60) })}</span>}
            </li>
          ))}
        </ul>
        {links(right)}
        <ul style={{ height: h }}>
          {chNames.map((n) => {
            const Icon = KIND_ICON[channels[n]!.kind];
            return (
              <li key={n} className={cell} style={{ height: ROW }}>
                <Icon aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
                <span className="truncate">{n}</span>
              </li>
            );
          })}
        </ul>
      </div>
      <figcaption className="sr-only">{t("flowSummary", { links: left.length, routes: routes.length, channels: chNames.length })}</figcaption>
    </figure>
  );
}
