import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { Archive, Ban, Film, Image, Pencil, Plus, RotateCcw, Star, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { useNetwork } from "@openkaldera/registry";
import { useMediaStreams, usePlatformPermissions, type MediaStream } from "@openkaldera/sdk";
import { Badge, Button, buttonClass, Checkbox, Container, ErrorState, Field, FieldError, IconButton, Input, Loading, MultiSelect, PageHeader, SegmentedControl, Select, tabId, Tabs, Toggle } from "@openkaldera/ui";
import { cameraName } from "../model";
import { fmt } from "../text";
import { DELETION_STATES, SEVERITIES, useBuffers, useCancelDeletion, useDeletions, useResetOverride, useRetention, useRules, useSaveOverride, useSaveRules, type ClassPolicy, type DeletionState, type Override, type RetentionDefaults, type Rule } from "./api";
import { useRecT } from "./messages";
import { classOfKind, effective, newRule, overrideError, parseDays, ruleErrors, splitList, who, type StreamClass } from "./model";
import { MANAGE } from "./RecordingsPage";

const TABS = ["keep", "triggers", "actions"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL = { keep: "retTabKeep", triggers: "rulesTitle", actions: "deletionsTitle" } as const;

/** How long camera recordings are kept, what triggers a kept clip, and the deletions that follow. */
export function RetentionPage() {
  const t = useRecT();
  const q = useRetention();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? "keep";
  const setTab = (x: Tab) => setParams((p) => { p.set("tab", x); return p; }, { replace: true });
  const streams = useMediaStreams();
  const perms = usePlatformPermissions([MANAGE]);
  const can = perms.can(MANAGE);
  return (
    <>
      <PageHeader
        title={t("retTitle")}
        description={t("retDescription")}
        actions={
          <Link to="../recordings" relative="path" className={buttonClass("secondary")}>
            <Film aria-hidden className="size-4" />
            {t("recTitle")}
          </Link>
        }
      />
      <Tabs label={t("retTitle")} panelId="retention" value={tab} onChange={setTab} tabs={TABS.map((id) => ({ id, label: t(TAB_LABEL[id]) }))} />
      <div role="tabpanel" id="retention" aria-labelledby={tabId("retention", tab)} className="mt-5 flex flex-col gap-6">
        {tab !== "keep" ? null : q.isPending ? (
          <Loading />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <Defaults d={q.data.defaults} />
            <Overrides defaults={q.data.defaults} overrides={q.data.overrides} streams={streams.data ?? []} can={can} />
          </>
        )}
        {/* Stays mounted, so unsaved triggers survive a look at another tab. */}
        <div hidden={tab !== "triggers"}>
          <RulesEditor streams={streams.data ?? []} can={can} />
        </div>
        {tab === "actions" && <Deletions streams={streams.data ?? []} can={can} />}
      </div>
    </>
  );
}

const CLASS_ICON = { still: Image, clip: Film, event: Star } as const;

function Defaults({ d }: { d: RetentionDefaults }) {
  const t = useRecT();
  const classes = (["still", "clip", "event"] as const).map((k) => ({ k, p: d.classes[k] }));
  const span = Math.max(30, ...classes.flatMap(({ p }) => [p.cold_after_days, p.delete_after_days])) * 1.15;
  return (
    <Container title={t("defaultsTitle")} description={t("defaultsHint")}>
      <ul className="flex flex-col gap-4">
        {classes.map(({ k, p }) => {
          const Icon = CLASS_ICON[k];
          return (
            <li key={k} className="grid gap-x-4 gap-y-1 sm:grid-cols-[11rem_minmax(0,1fr)]">
              <div className="flex items-start gap-2">
                <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                <div>
                  <p className="text-sm font-medium text-fg">{t(`class_${k}`)}</p>
                  <p className="text-xs text-fg-muted">{t(`classHint_${k}`)}</p>
                </div>
              </div>
              <div className="min-w-0">
                <Lifeline p={k === "event" ? { ...p, delete_after_days: 0 } : p} span={span} />
                <p className="mt-1 text-xs text-fg-muted">{lifeText(t, k === "event" ? { ...p, delete_after_days: 0 } : p)}</p>
              </div>
            </li>
          );
        })}
      </ul>
      <dl className="mt-4 grid gap-3 border-t border-line pt-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-fg-muted">{t("deleteDelay")}</dt>
          <dd className="text-fg">{t("days", { count: d.delete_delay_days })}</dd>
          <dd className="text-xs text-fg-muted">{t("deleteDelayHint", { days: d.delete_delay_days })}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-muted">{t("capacity")}</dt>
          <dd className="text-fg">{d.capacity_bytes > 0 ? fmt.bytes(d.capacity_bytes) : t("capacityUnknown")}</dd>
          <dd className="text-xs text-fg-muted">{t("capacityHint")}</dd>
        </div>
      </dl>
    </Container>
  );
}

type T = ReturnType<typeof useRecT>;

function lifeText(t: T, p: ClassPolicy): string {
  const cold = p.cold_after_days > 0 ? t("lifeCold", { days: p.cold_after_days }) : t("lifeNoCold");
  const del = p.delete_after_days > 0 ? t("lifeDelete", { days: p.delete_after_days }) : t("lifeKept");
  return `${cold} · ${del}`;
}

/** A recording's life from the day it arrives: hot, then cold, then deleted (or kept for ever). */
function Lifeline({ p, span }: { p: ClassPolicy; span: number }) {
  const end = p.delete_after_days > 0 ? p.delete_after_days : span;
  const cold = p.cold_after_days > 0 && p.cold_after_days < end ? p.cold_after_days : end;
  const pct = (d: number) => `${(Math.min(d, span) / span) * 100}%`;
  return (
    <div aria-hidden className="relative h-5">
      <span className="absolute inset-y-1 start-0 rounded-s-sm bg-accent/75" style={{ width: pct(cold) }} />
      {cold < end && <span className="absolute inset-y-1 bg-info/40" style={{ insetInlineStart: pct(cold), width: `calc(${pct(end)} - ${pct(cold)})` }} />}
      {p.delete_after_days > 0 ? (
        <span className="absolute inset-y-0 w-0.5 bg-bad" style={{ insetInlineStart: pct(end) }} />
      ) : (
        <span className="absolute inset-y-1 end-0 w-2 rounded-e-sm bg-info/40" />
      )}
    </div>
  );
}

type Row = { sid: string; name: string; station: string; cls: StreamClass; o: Override | undefined };

function Overrides({ defaults, overrides, streams, can }: { defaults: RetentionDefaults; overrides: Override[]; streams: MediaStream[]; can: boolean }) {
  const t = useRecT();
  const [editing, setEditing] = useState<string | null>(null);
  const rows: Row[] = useMemo(() => {
    const by = new Map(overrides.map((o) => [o.sid, o]));
    const known = new Set(streams.map((s) => s.sid));
    return [
      ...streams.map((s) => ({ sid: s.sid, name: cameraName(s), station: s.station, cls: classOfKind(s.kind), o: by.get(s.sid) })),
      ...overrides.filter((o) => !known.has(o.sid)).map((o) => ({ sid: o.sid, name: o.sid.replace(/^FDSN:/, ""), station: "", cls: /_V_/.test(o.sid) ? ("clip" as const) : ("still" as const), o })),
    ];
  }, [streams, overrides]);
  const cell = "px-3 py-2 align-top";
  return (
    <Container title={t("overridesTitle")} description={can ? t("overridesHint") : t("overridesReadOnly")} flush>
      {rows.length === 0 ? (
        <p className="px-[var(--d-pad)] py-4 text-sm text-fg-muted">{t("noCameras")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">{t("overridesTitle")}</caption>
            <thead className="text-xs text-fg-muted">
              <tr className="border-b border-line">
                {(["colCamera", "colClass", "colCold", "colDelete", "colActions"] as const).map((k, i) => (
                  <th key={k} scope="col" className={`py-2 text-start font-medium ${i === 0 ? "ps-4 pe-3" : "px-3"}`}>
                    {k === "colActions" ? <span className="sr-only">{t(k)}</span> : t(k)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) =>
                editing === r.sid ? (
                  <EditRow key={r.sid} r={r} policy={defaults.classes[r.cls]} onDone={() => setEditing(null)} />
                ) : (
                  <ViewRow key={r.sid} r={r} defaults={defaults} can={can} onEdit={() => setEditing(r.sid)} cell={cell} />
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </Container>
  );
}

function ViewRow({ r, defaults, can, onEdit, cell }: { r: Row; defaults: RetentionDefaults; can: boolean; onEdit: () => void; cell: string }) {
  const t = useRecT();
  const notify = useNotify();
  const reset = useResetOverride();
  const e = effective(defaults, r.o, r.cls);
  const days = (n: number, set: boolean) => (
    <>
      <span className={set ? "font-medium text-fg" : "text-fg"}>{n > 0 ? t("days", { count: n }) : t("never")}</span>
      <p className="text-xs text-fg-muted">{set ? t("overridden") : t("classDefault")}</p>
    </>
  );
  return (
    <tr className="border-b border-line last:border-0">
      <td className={`${cell} ps-4`}>
        <span className="font-medium text-fg">{r.name}</span>
        {r.o?.updated_by && <p className="text-xs text-fg-muted">{t("changedBy", { who: who(r.o.updated_by), time: r.o.updated_at ? fmt.dateTime(r.o.updated_at) : "–" })}</p>}
      </td>
      <td className={cell}>{t(`class_${r.cls}`)}</td>
      <td className={`${cell} tabular-nums`}>{days(e.cold, e.coldSet)}</td>
      <td className={`${cell} tabular-nums`}>{days(e.delete, e.deleteSet)}</td>
      <td className={`${cell} pe-4`}>
        {can && (
          <div className="flex justify-end gap-1">
            <IconButton size="sm" variant="ghost" icon={Pencil} label={t("editFor", { camera: r.name })} onClick={onEdit} />
            {r.o && (
              <IconButton
                size="sm"
                variant="ghost"
                icon={RotateCcw}
                label={t("resetFor", { camera: r.name })}
                disabled={reset.isPending}
                onClick={() => reset.mutate(r.sid, { onSuccess: () => notify({ type: "success", header: t("resetDone", { camera: r.name }) }), onError: (err) => notify({ type: "error", header: t("saveFailed"), content: err.message }) })}
              />
            )}
          </div>
        )}
      </td>
    </tr>
  );
}

function EditRow({ r, policy, onDone }: { r: Row; policy: ClassPolicy; onDone: () => void }) {
  const t = useRecT();
  const notify = useNotify();
  const save = useSaveOverride();
  const [cold, setCold] = useState(r.o?.cold_after_days == null ? "" : String(r.o.cold_after_days));
  const [del, setDel] = useState(r.o?.delete_after_days == null ? "" : String(r.o.delete_after_days));
  const c = parseDays(cold);
  const d = parseDays(del);
  const err = overrideError(c, d, policy);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (err || c === undefined || d === undefined) return;
    save.mutate({ sid: r.sid, body: { cold_after_days: c, delete_after_days: d } }, { onSuccess: () => (notify({ type: "success", header: t("overrideSaved", { camera: r.name }) }), onDone()) });
  };
  const formId = `override-${r.sid}`;
  const input = (v: string, set: (v: string) => void, label: string, def: number) => (
    <Input form={formId} inputMode="numeric" aria-label={label} placeholder={def > 0 ? t("defaultDays", { count: def }) : t("defaultNever")} value={v} onChange={(e) => set(e.target.value)} className="tabular-nums" />
  );
  return (
    <tr className="border-b border-line bg-accent/5 last:border-0">
      <td className="px-3 py-2 ps-4 align-top">
        <form id={formId} onSubmit={submit} />
        <span className="font-medium text-fg">{r.name}</span>
        <p className="text-xs text-fg-muted">{t("blankDefault")}</p>
      </td>
      <td className="px-3 py-2 align-top">{t(`class_${r.cls}`)}</td>
      <td className="px-3 py-2 align-top">{input(cold, setCold, t("coldFor", { camera: r.name }), policy.cold_after_days)}</td>
      <td className="px-3 py-2 align-top">
        {input(del, setDel, t("deleteFor", { camera: r.name }), policy.delete_after_days)}
        {err && <FieldError id={`${formId}-error`}>{t(`overrideError_${err}`)}</FieldError>}
        {save.error && <FieldError id={`${formId}-save`}>{save.error.message}</FieldError>}
      </td>
      <td className="px-3 py-2 pe-4 align-top">
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={onDone}>
            {t("cancel")}
          </Button>
          <Button size="sm" variant="primary" type="submit" form={formId} disabled={!!err || save.isPending}>
            {t("save")}
          </Button>
        </div>
      </td>
    </tr>
  );
}

function RulesEditor({ streams, can }: { streams: MediaStream[]; can: boolean }) {
  const t = useRecT();
  const notify = useNotify();
  const q = useRules();
  const buffers = useBuffers();
  const net = useNetwork();
  const save = useSaveRules();
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [tried, setTried] = useState(false);
  const [gen, setGen] = useState(0);
  const reset = (list: Rule[]) => {
    setRules(list);
    setGen((g) => g + 1);
    setTried(false);
  };
  useEffect(() => {
    if (q.data) reset(q.data.rules);
  }, [q.data]);
  const volcanoes = (net.data?.volcanoes ?? []).map((v) => ({ value: v.id, label: v.display_name || v.name || v.id }));
  const cameras = useMemo(() => {
    const names = new Map(streams.map((s) => [s.sid, cameraName(s)]));
    const sids = new Set([...streams.filter((s) => s.kind === "video").map((s) => s.sid), ...(buffers.data?.stations ?? []).flatMap((s) => s.recordings.map((r) => r.sid)), ...(rules ?? []).flatMap((r) => r.sids)]);
    return [...sids].sort().map((sid) => ({ sid, name: names.get(sid) ?? sid.replace(/^FDSN:/, "") }));
  }, [streams, buffers.data, rules]);
  const dirty = !!q.data && !!rules && JSON.stringify(rules) !== JSON.stringify(q.data.rules);
  const invalid = (rules ?? []).some((r) => ruleErrors(r).length > 0);
  const set = (i: number, r: Rule) => setRules((all) => all!.map((x, j) => (j === i ? r : x)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!rules || invalid) return;
    save.mutate(rules, { onSuccess: () => notify({ type: "success", header: t("rulesSaved") }) });
  };
  return (
    <Container
      title={t("rulesTitle")}
      description={q.data?.updated_by ? t("rulesHintBy", { who: who(q.data.updated_by), time: q.data.updated_at ? fmt.dateTime(q.data.updated_at) : "–" }) : t("rulesHint")}
      actions={
        can &&
        rules && (
          <Button size="sm" variant="secondary" onClick={() => setRules([...rules, newRule(volcanoes[0]?.value ?? "", [])])}>
            <Plus aria-hidden className="size-4" />
            {t("addRule")}
          </Button>
        )
      }
    >
      {q.isPending || !rules ? (
        q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : <Loading />
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {rules.length === 0 && <p className="text-sm text-fg-muted">{t("rulesEmpty")}</p>}
          {rules.map((r, i) => (
            <RuleCard key={`${gen}:${r.id}`} n={i + 1} r={r} set={(x) => set(i, x)} remove={() => setRules(rules.filter((_, j) => j !== i))} volcanoes={volcanoes} cameras={cameras} can={can} showErrors={tried} />
          ))}
          {save.error && <FieldError id="rules-save-error">{save.error.message}</FieldError>}
          {can ? (
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={!dirty || save.isPending}>
                {t("saveRules")}
              </Button>
              {dirty && (
                <Button variant="secondary" onClick={() => reset(q.data.rules)}>
                  {t("discard")}
                </Button>
              )}
            </div>
          ) : (
            <p className="text-xs text-fg-muted">{t("rulesReadOnly")}</p>
          )}
        </form>
      )}
    </Container>
  );
}

function RuleCard({
  n,
  r,
  set,
  remove,
  volcanoes,
  cameras,
  can,
  showErrors,
}: {
  n: number;
  r: Rule;
  set: (r: Rule) => void;
  remove: () => void;
  volcanoes: { value: string; label: string }[];
  cameras: { sid: string; name: string }[];
  can: boolean;
  showErrors: boolean;
}) {
  const t = useRecT();
  const errs = showErrors ? ruleErrors(r) : [];
  const err = (k: (typeof errs)[number]) => (errs.includes(k) ? t(`ruleError_${k}`) : null);
  const [types, setTypes] = useState(r.event_types.join(", "));
  const [sources, setSources] = useState(r.alarm_sources.join(", "));
  const [mag, setMag] = useState(r.min_magnitude === null ? "" : String(r.min_magnitude));
  const secs = (v: string) => (v.trim() === "" ? NaN : Number(v));
  const title = t("ruleN", { n });
  return (
    <fieldset disabled={!can} className={`min-w-0 rounded-lg border p-3 ${r.enabled ? "border-line" : "border-dashed border-line opacity-80"}`}>
      <legend className="px-1 text-sm font-medium text-fg">{title}</legend>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Toggle checked={r.enabled} onChange={(v) => set({ ...r, enabled: v })}>
          {t("ruleEnabled")}
        </Toggle>
        <SegmentedControl label={t("ruleSource")} value={r.source} onChange={(v) => set({ ...r, source: v })} options={[{ value: "seismic", label: t("sourceSeismic") }, { value: "alarm", label: t("sourceAlarm") }]} />
        {can && <IconButton size="sm" variant="ghost" icon={Trash2} label={t("removeRule", { n })} onClick={remove} className="ms-auto" />}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("ruleVolcano")} error={err("volcano")}>
          {volcanoes.length ? (
            <Select options={volcanoes} placeholder={t("pickVolcano")} value={r.volcano} onChange={(e) => set({ ...r, volcano: e.target.value })} />
          ) : (
            <Input value={r.volcano} onChange={(e) => set({ ...r, volcano: e.target.value.trim() })} />
          )}
        </Field>
        {r.source === "seismic" ? (
          <>
            <Field label={t("ruleEventTypes")} hint={t("ruleEventTypesHint")}>
              <Input value={types} onChange={(e) => (setTypes(e.target.value), set({ ...r, event_types: splitList(e.target.value) }))} />
            </Field>
            <Field label={t("ruleMinMagnitude")} hint={t("ruleMinMagnitudeHint")} error={err("magnitude")}>
              <Input inputMode="decimal" value={mag} onChange={(e) => (setMag(e.target.value), set({ ...r, min_magnitude: e.target.value.trim() === "" ? null : Number(e.target.value) }))} />
            </Field>
          </>
        ) : (
          <>
            <Field label={t("ruleAlarmSources")} hint={t("ruleAlarmSourcesHint")}>
              <Input value={sources} onChange={(e) => (setSources(e.target.value), set({ ...r, alarm_sources: splitList(e.target.value) }))} />
            </Field>
            <Field label={t("ruleMinSeverity")}>
              <Select options={SEVERITIES.map((s) => ({ value: s, label: t(`severity_${s || "any"}`) }))} value={r.min_severity} onChange={(e) => set({ ...r, min_severity: e.target.value as Rule["min_severity"] })} />
            </Field>
          </>
        )}
        <Field label={t("rulePre")} error={err("seconds") ?? err("window")}>
          <Input inputMode="numeric" value={Number.isNaN(r.pre_seconds) ? "" : String(r.pre_seconds)} onChange={(e) => set({ ...r, pre_seconds: secs(e.target.value) })} />
        </Field>
        <Field label={t("rulePost")}>
          <Input inputMode="numeric" value={Number.isNaN(r.post_seconds) ? "" : String(r.post_seconds)} onChange={(e) => set({ ...r, post_seconds: secs(e.target.value) })} />
        </Field>
      </div>
      <div className="mt-3">
        <p aria-hidden className="mb-1 text-xs font-medium text-fg">
          {t("ruleCameras")}
        </p>
        {cameras.length ? (
          <MultiSelect label={t("ruleCameras")} options={cameras.map((c) => ({ value: c.sid, label: c.name }))} value={r.sids} onChange={(sids) => set({ ...r, sids })} aria-describedby={err("cameras") ? `${r.id}-cams-error` : undefined} />
        ) : (
          <span className="text-xs text-fg-muted">{t("noVideoCameras")}</span>
        )}
        {err("cameras") && <FieldError id={`${r.id}-cams-error`}>{err("cameras")}</FieldError>}
      </div>
      <div className="mt-3">
        <Checkbox checked={r.keep} onChange={(v) => set({ ...r, keep: v })}>
          {t("ruleKeep")}
        </Checkbox>
      </div>
      <p className="mt-2 text-xs text-fg-muted">{ruleSummary(t, r, cameras)}</p>
    </fieldset>
  );
}

function ruleSummary(t: T, r: Rule, cameras: { sid: string; name: string }[]): string {
  const names = r.sids.map((s) => cameras.find((c) => c.sid === s)?.name ?? s).join(", ") || "–";
  const what =
    r.source === "seismic"
      ? t("summarySeismic", { types: r.event_types.join(", ") || t("anyType"), mag: r.min_magnitude ?? "–", hasMag: r.min_magnitude === null ? "no" : "yes" })
      : t("summaryAlarm", { sources: r.alarm_sources.join(", ") || t("anySource"), severity: t(`severity_${r.min_severity || "any"}`) });
  return t("summary", { what, volcano: r.volcano || "–", pre: Number.isFinite(r.pre_seconds) ? r.pre_seconds : "–", post: Number.isFinite(r.post_seconds) ? r.post_seconds : "–", cameras: names });
}

const ACTION_ICON = { cold: Archive, delete: Trash2 } as const;

function Deletions({ streams, can }: { streams: MediaStream[]; can: boolean }) {
  const t = useRecT();
  const notify = useNotify();
  const [state, setState] = useState<DeletionState | "all">("pending");
  const q = useDeletions(state);
  const cancel = useCancelDeletion();
  const names = useMemo(() => new Map(streams.map((s) => [s.sid, cameraName(s)])), [streams]);
  const list = q.data ?? [];
  const total = list.reduce((n, d) => n + d.size, 0);
  const cell = "px-3 py-2 align-top";
  return (
    <Container
      title={t("deletionsTitle")}
      description={t("deletionsHint")}
      flush
      actions={<SegmentedControl label={t("deletionFilter")} value={state} onChange={setState} options={[...DELETION_STATES, "all" as const].map((s) => ({ value: s, label: t(`del_${s}`) }))} />}
    >
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : list.length === 0 ? (
        <p className="px-[var(--d-pad)] py-4 text-sm text-fg-muted">{t("deletionsEmpty")}</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <caption className="sr-only">{t("deletionsTitle")}</caption>
              <thead className="text-xs text-fg-muted">
                <tr className="border-b border-line">
                  {(["colDue", "colCamera", "colSize", "colClass", "colAction", "colState", "colActions"] as const).map((k, i) => (
                    <th key={k} scope="col" className={`py-2 text-start font-medium ${i === 0 ? "ps-4 pe-3" : "px-3"}`}>
                      {k === "colActions" ? <span className="sr-only">{t(k)}</span> : t(k)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.map((d) => {
                  const Icon = ACTION_ICON[d.action];
                  const name = names.get(d.sid) ?? d.sid.replace(/^FDSN:/, "");
                  return (
                    <tr key={d.id} className="border-b border-line last:border-0">
                      <td className={`${cell} ps-4 tabular-nums`}>
                        {fmt.dateTime(d.due_at)}
                        {d.done_at && <p className="text-xs text-fg-muted">{t("doneAt", { time: fmt.dateTime(d.done_at) })}</p>}
                      </td>
                      <td className={cell}>
                        <span className="text-fg">{name}</span>
                        <p className="text-xs text-fg-muted" title={d.sha256}>
                          {t("recordedAt", { time: fmt.dateTime(d.start) })}
                        </p>
                      </td>
                      <td className={`${cell} tabular-nums`}>{fmt.bytes(d.size)}</td>
                      <td className={cell}>{t(`class_${d.class}`)}</td>
                      <td className={cell}>
                        <span className="inline-flex items-center gap-1.5">
                          <Icon aria-hidden className="size-3.5 text-fg-muted" />
                          {t(`action_${d.action}`)}
                        </span>
                      </td>
                      <td className={cell}>
                        <Badge tone={d.state === "pending" ? "warn" : d.state === "done" ? "neutral" : "info"}>{t(`del_${d.state}`)}</Badge>
                        {(d.by || d.reason) && <p className="max-w-56 text-xs text-fg-muted">{[who(d.by), d.reason].filter(Boolean).join(" · ")}</p>}
                      </td>
                      <td className={`${cell} pe-4 text-end`}>
                        {can && d.state === "pending" && (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={cancel.isPending}
                            aria-label={t("cancelDeletionFor", { camera: name, time: fmt.dateTime(d.start) })}
                            onClick={() => cancel.mutate(d.id, { onSuccess: () => notify({ type: "success", header: t("deletionCancelled") }), onError: (e) => notify({ type: "error", header: t("cancelFailed"), content: e.message }) })}
                          >
                            <Ban aria-hidden className="size-3.5" />
                            {t("cancel")}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-2 text-xs text-fg-muted">{t("deletionsTotal", { count: list.length, bytes: fmt.bytes(total) })}</p>
        </>
      )}
    </Container>
  );
}
