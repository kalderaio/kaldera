/**
 * What changed between two times, from every source: the network's state then and now side by side (which nodes
 * moved condition), changes per day by source, and the list, filtered by source and kind.
 */
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { ArrowRight } from "lucide-react";
import { formatDateTime } from "@openkaldera/app-sdk";
import { Card, CardHeader, DailyBars, dailyCounts, EmptyState, ErrorState, FilterBar, Input, Loading, Pager, SegmentedControl, Select, usePaged } from "@openkaldera/ui";
import { useChanges, useGraph, useSnapshot } from "../api/client";
import { CHANGE_KINDS, CHANGE_SOURCES, type ChangeKind, type ChangeSource } from "../api/schemas";
import { diffConditions } from "../model/asof";
import { ConditionGlyph, conditionText, nodeLabel, useTT } from "../shared/condition";
import { TwinPage } from "../shared/TwinPage";
import { ChangeList, changeKindText, changeText, sourceText } from "./ChangeList";

const DAY = 86_400_000;
const PRESETS = [1, 7, 30] as const;
const local = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function ChangesPage() {
  const t = useTT();
  const [params, setParams] = useSearchParams();
  const now = useMemo(() => Math.floor(Date.now() / 60_000) * 60_000, []);
  const toParam = params.get("to") ?? params.get("at");
  const to = toParam && !Number.isNaN(Date.parse(toParam)) ? new Date(Math.min(now, Date.parse(toParam))).toISOString() : new Date(now).toISOString();
  const fromParam = params.get("from");
  const from = fromParam && !Number.isNaN(Date.parse(fromParam)) && Date.parse(fromParam) < Date.parse(to) ? fromParam : new Date(Date.parse(to) - 7 * DAY).toISOString();
  const set = (patch: Record<string, string | null>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(patch)) if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });

  const graph = useGraph();
  const changes = useChanges(from, to);
  const a = useSnapshot(from);
  const b = useSnapshot(Date.parse(to) >= now - 60_000 ? null : to);
  const [source, setSource] = useState<ChangeSource | "all">("all");
  const [kind, setKind] = useState<ChangeKind | "all">("all");
  const [q, setQ] = useState("");

  const byId = new Map((graph.data?.nodes ?? []).map((n) => [n.id, n]));
  const nameOf = (id: string) => nodeLabel(t, byId.get(id), id);
  const list = changes.data ?? [];
  const shown = list.filter((c) => (source === "all" || c.source === source) && (kind === "all" || c.kind === kind) && (!q || `${nameOf(c.node_id)} ${changeText(t, c, nameOf)} ${c.actor}`.toLowerCase().includes(q.toLowerCase())));
  const paged = usePaged(shown, `${from} ${to} ${source} ${kind} ${q}`);
  const diff = a.data && b.data ? diffConditions(a.data.nodes, b.data.nodes).filter((d) => byId.has(d.id)) : [];
  const spanDays = Math.max(1, Math.ceil((Date.parse(to) - Date.parse(from)) / DAY));

  return (
    <TwinPage
      title={t("changesTitle")}
      description={t("changesDescription")}
      toolbar={
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-fg">
            {t("changesFrom")}
            <Input type="datetime-local" value={local(from)} max={local(to)} onChange={(e) => e.target.value && set({ from: new Date(e.target.value).toISOString() })} />
          </label>
          <ArrowRight aria-hidden className="mb-2.5 size-4 text-fg-subtle" />
          <label className="flex flex-col gap-1 text-xs font-medium text-fg">
            {t("changesTo")}
            <Input type="datetime-local" value={local(to)} max={local(new Date(now).toISOString())} onChange={(e) => e.target.value && set({ to: new Date(e.target.value).toISOString(), at: null })} />
          </label>
          <SegmentedControl label={t("changesPreset")} value={String(PRESETS.find((d) => Math.abs(Date.parse(to) - Date.parse(from) - d * DAY) < 60_000 && Date.parse(to) >= now - 60_000) ?? "")} onChange={(v) => set({ from: new Date(now - Number(v) * DAY).toISOString(), to: null, at: null })} options={PRESETS.map((d) => ({ value: String(d), label: d === 1 ? t("preset24h") : t("rangeDays", { days: d }) }))} />
        </div>
      }
    >
      {graph.isPending ? (
        <Loading label={t("loading")} />
      ) : graph.isError ? (
        <ErrorState error={graph.error} onRetry={() => graph.refetch()} />
      ) : (
        <>
          <div className="mb-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
            <Card className="min-w-0">
              <CardHeader title={t("changesPerDay")} description={t("changesPerDayDescription", { count: list.length })} />
              <div className="p-4">
                <DailyBars label={t("changesPerDay")} days={dailyCounts(list.map((c) => c.at), Math.min(30, spanDays), Date.parse(to))} />
              </div>
            </Card>
            <Card className="min-w-0">
              <CardHeader title={t("diffTitle")} description={t("diffDescription", { from: formatDateTime(from, { dateStyle: "medium", timeStyle: "short" }), to: formatDateTime(to, { dateStyle: "medium", timeStyle: "short" }) })} />
              {a.isError || b.isError ? (
                <ErrorState error={a.error ?? b.error} onRetry={() => { void a.refetch(); void b.refetch(); }} />
              ) : !a.data || !b.data ? (
                <Loading label={t("loading")} />
              ) : a.data.nodes.length > 0 && a.data.nodes.every((n) => n.reasons.includes("not-recorded")) ? (
                <EmptyState title={t("diffNotRecorded")} description={t("diffNotRecordedHint")} />
              ) : diff.length === 0 ? (
                <EmptyState title={t("diffNone")} description={t("diffNoneHint")} />
              ) : (
                <ul className="divide-y divide-line">
                  {diff.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
                      <span className="min-w-0 flex-1 font-medium text-fg">{nameOf(d.id)}</span>
                      <span className="inline-flex items-center gap-1 text-xs text-fg-muted"><ConditionGlyph condition={d.from} />{conditionText(t, d.from)}</span>
                      <ArrowRight aria-label={t("diffBecame")} className="size-3.5 text-fg-subtle" />
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-fg"><ConditionGlyph condition={d.to} />{conditionText(t, d.to)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
          <Card className="min-w-0">
            <FilterBar
              value={q}
              onChange={setQ}
              placeholder={t("changesSearch")}
              label={t("changesSearch")}
              count={shown.length}
              actions={
                <>
                  <Select width="auto" aria-label={t("changesSource")} value={source} onChange={(e) => setSource(e.target.value as ChangeSource | "all")} options={[{ value: "all", label: t("allSources") }, ...CHANGE_SOURCES.map((s) => ({ value: s, label: sourceText(t, s) }))]} />
                  <Select width="auto" aria-label={t("changesKind")} value={kind} onChange={(e) => setKind(e.target.value as ChangeKind | "all")} options={[{ value: "all", label: t("allKinds") }, ...CHANGE_KINDS.map((k) => ({ value: k, label: changeKindText(t, k) }))]} />
                </>
              }
            />
            {changes.isError ? <ErrorState error={changes.error} onRetry={() => changes.refetch()} /> : <ChangeList graph={graph.data} changes={paged.rows} loading={changes.isPending} />}
            {shown.length > 0 && <Pager {...paged.pager} noun={t("changesNoun")} />}
          </Card>
        </>
      )}
    </TwinPage>
  );
}
