import { useState, type ChangeEvent } from "react";
import { Download, History, Upload } from "lucide-react";
import { useNotify, useT, type Messages } from "@openkaldera/app-sdk";
import { formatDateTime, formatRelative, usePlatformPermissions } from "@openkaldera/sdk";
import { Badge, Button, Container, Dialog, EmptyState, ErrorState, Field, Flashbar, Input, ListFilter, Loading, PageHeader, Pager, Select, textMatches, usePaged } from "@openkaldera/ui";
import { stationsMessages } from "../messages";
import { downloadExport, importInventory, useApplyImport, useInventory, useInventoryHistory, useRollback, type EpochDiff, type ImportFormat, type ImportResult, type Network, type Stream } from "./api";
import { EpochLegend, EpochTimeline, epochRange, type EpochLane, type EpochTone } from "./EpochTimeline";

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null);

/** Stream inventory: every stream epoch on a timeline, per network, with history, import and export. */
export function InventoryPage() {
  const t = useT(stationsMessages);
  const q = useInventory();
  const perms = usePlatformPermissions(["registry.inventory.update"]);
  const notify = useNotify();
  const [importing, setImporting] = useState(false);
  const [history, setHistory] = useState<string | null>(null);
  const can = perms.can("registry.inventory.update");
  const header = (
    <PageHeader
      title={t("invTitle")}
      description={t("invDescription")}
      actions={
        <div className="flex gap-2">
          <Button onClick={() => downloadExport().catch((e: Error) => notify({ type: "error", header: t("invExportFailed"), content: e.message }))}>
            <Download aria-hidden className="size-4" />
            {t("invExport")}
          </Button>
          <Button variant="primary" onClick={() => setImporting(true)} disabled={!can} disabledReason={perms.reason("registry.inventory.update")}>
            <Upload aria-hidden className="size-4" />
            {t("invImport")}
          </Button>
        </div>
      }
    />
  );
  if (q.isPending) return <Loading label={t("invLoading")} />;
  if (q.isError)
    return (
      <>
        {header}
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </>
    );
  const nets = q.data.networks;
  const stations = nets.reduce((n, x) => n + x.stations.length, 0);
  const streams = nets.reduce((n, x) => n + x.stations.reduce((m, s) => m + s.streams.length, 0), 0);
  const latest = [...q.data.versions].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  return (
    <>
      {header}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {history && <HistoryDialog code={history} current={q.data.versions.find((v) => v.code === history)?.version ?? 0} canRollback={can} onClose={() => setHistory(null)} />}
      <p className="mb-4 text-sm text-fg-muted">
        {t("invSummary", { networks: nets.length, stations, streams })}
        {latest && ` · ${t("invLastChangeLine", { when: formatRelative(latest.updated_at), who: latest.updated_by })}`}
      </p>
      {nets.length === 0 ? (
        <EmptyState title={t("invEmpty")} description={t("invEmptyHint")} />
      ) : (
        <div className="flex flex-col gap-6">
          {nets.map((n) => {
            const v = q.data.versions.find((x) => x.code === n.code);
            return (
              <Container
                key={n.code}
                title={t("invNetworkTitle", { code: n.code, description: n.description ? ` · ${n.description}` : "" })}
                description={v ? t("invVersionLine", { version: v.version, who: v.updated_by, when: formatDateTime(v.updated_at), note: v.note ? ` · ${v.note}` : "" }) : t("invFederated")}
                actions={
                  v && (
                    <Button onClick={() => setHistory(n.code)}>
                      <History aria-hidden className="size-4" />
                      {t("invHistory")}
                    </Button>
                  )
                }
              >
                <NetworkEpochs network={n} />
              </Container>
            );
          })}
        </div>
      )}
    </>
  );
}

type T = ReturnType<typeof useT<StationsKey>>;
type StationsKey = typeof stationsMessages extends Messages<infer K> ? K : never;

function streamLabel(s: { location: string; channel: string; kind: string; sample_rate: number }, t: T) {
  const rate = s.sample_rate > 0 ? t("invRate", { rate: s.sample_rate >= 1 ? s.sample_rate : Number(s.sample_rate.toPrecision(2)) }) : t(`invKind_${s.kind}` as "invKind_log");
  return `${s.location ? `${s.location}.` : ""}${s.channel} · ${rate}`;
}

/** One timeline per station on a shared axis, flowing into as many balanced columns as the width allows. */
function NetworkEpochs({ network: n }: { network: Network }) {
  const t = useT(stationsMessages);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setOpen((o) => new Set(o.has(k) ? [...o].filter((x) => x !== k) : [...o, k]));
  const [query, setQuery] = useState("");
  const all = networkLanes(n, t, open);
  const { rows: stations, pager } = usePaged(all.filter((s) => textMatches(query, s.title)), query, 40);
  const range = epochRange(all.flatMap((s) => s.lanes));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <EpochLegend items={[{ tone: "current", text: t("invLegendOpen") }, { tone: "closed", text: t("invLegendClosed") }]} />
        <ListFilter count={all.length} value={query} onChange={setQuery} />
      </div>
      <div className="columns-1 gap-6 lg:columns-2 xl:columns-3 min-[112.5rem]:columns-4">
        {stations.map((st) => (
          <section key={st.title} className="mb-4 break-inside-avoid" aria-label={st.title}>
            <h3 className="mb-1 text-sm font-semibold">{st.title}</h3>
            <EpochTimeline label={t("invTimelineLabel", { code: `${n.code} ${st.title}` })} lanes={st.lanes} range={range} />
            {st.runs.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {st.runs.map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    aria-expanded={open.has(r.key)}
                    onClick={() => toggle(r.key)}
                    className="rounded-full border border-line px-2 py-0.5 text-xs text-fg-muted hover:border-accent hover:text-fg"
                  >
                    {t(open.has(r.key) ? "invRunCollapse" : "invRunExpand", { run: r.label })}
                  </button>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
      {all.length > 40 && <Pager page={pager.page} pageSize={pager.pageSize} total={pager.total} onPage={pager.onPage} noun={t("stations").toLowerCase()} />}
    </div>
  );
}

type Run = { key: string; label: string };
type StationLanes = { title: string; lanes: EpochLane[]; runs: Run[] };

/** Derived bands (SS.UX0, SS.UX1, …) share a location, a channel stem and their epochs: shown as one lane until
 * opened. Four or more make a run. */
function runKey(eps: Stream[]): string {
  const s = eps[0]!;
  return `${s.location}.${s.channel.slice(0, 2)}|${s.sample_rate}|${eps.map((e) => `${e.start ?? ""}/${e.end ?? ""}`).join(",")}`;
}

function networkLanes(n: Network, t: T, open: Set<string>): StationLanes[] {
  const out: StationLanes[] = [];
  for (const st of [...n.stations].sort((a, b) => a.code.localeCompare(b.code))) {
    const title = st.home_region ? t("invStationRegion", { code: st.code, region: st.home_region }) : st.name ? `${st.code} · ${st.name}` : st.code;
    const bySid = new Map<string, Stream[]>();
    for (const s of st.streams) bySid.set(s.sid, [...(bySid.get(s.sid) ?? []), s]);
    const sids = [...bySid].sort(([a], [b]) => a.localeCompare(b));
    const runs = new Map<string, [string, Stream[]][]>();
    for (const [sid, eps] of sids) if (eps[0]!.kind !== "waveform") runs.set(runKey(eps), [...(runs.get(runKey(eps)) ?? []), [sid, eps]]);
    const lanes: EpochLane[] = [];
    const shown: Run[] = [];
    const done = new Set<string>();
    const lane = (sid: string, eps: Stream[], label = streamLabel(eps[0]!, t)): EpochLane => ({
      key: `${st.code}-${sid}`,
      label,
      bars: eps.map((e) => ({ start: ms(e.start), end: ms(e.end), tone: e.end ? "closed" : "current", title: `${e.sid} ${e.sensor ?? ""}`.trim() })),
    });
    for (const [sid, eps] of sids) {
      const k = eps[0]!.kind !== "waveform" ? runKey(eps) : "";
      const run = k ? runs.get(k)! : [];
      if (run.length < 4) {
        lanes.push(lane(sid, eps));
        continue;
      }
      if (done.has(k)) {
        if (open.has(k)) lanes.push(lane(sid, eps));
        continue;
      }
      done.add(k);
      const first = run[0]![1][0]!;
      const last = run.at(-1)![1][0]!;
      const label = t("invRun", { loc: first.location ? `${first.location}.` : "", from: first.channel, to: last.channel, n: run.length });
      shown.push({ key: k, label });
      lanes.push(open.has(k) ? lane(sid, eps) : lane(sid, eps, label));
    }
    out.push({ title, lanes, runs: shown });
  }
  return out;
}

function diffLanes(epochs: EpochDiff[], t: T): EpochLane[] {
  return epochs.map((e, i) => {
    const s = e.new ?? e.old!;
    const title =
      e.status === "changed"
        ? t("invChangedFields", { fields: e.fields.map((f) => `${f} ${String((e.old as Record<string, unknown> | null)?.[f] ?? "–")} → ${String((e.new as Record<string, unknown> | null)?.[f] ?? "–")}`).join(", ") })
        : t(e.status === "added" ? "invDiffAdded" : "invDiffRemoved");
    return { key: `${e.sid}-${i}`, group: e.station, label: streamLabel(s, t), bars: [{ start: ms(s.start), end: ms(s.end), tone: e.status as EpochTone, title }] };
  });
}

const FORMATS: { value: ImportFormat; label: "invFormatSeiscomp" | "invFormatStationxml" | "invFormatJson" | "invFormatExport"; accept: string }[] = [
  { value: "seiscomp", label: "invFormatSeiscomp", accept: ".xml,.scml,application/xml" },
  { value: "stationxml", label: "invFormatStationxml", accept: ".xml,application/xml" },
  { value: "export", label: "invFormatExport", accept: ".json,application/json" },
  { value: "json", label: "invFormatJson", accept: ".json,application/json" },
];

function ImportDialog({ onClose }: { onClose: () => void }) {
  const t = useT(stationsMessages);
  const notify = useNotify();
  const [format, setFormat] = useState<ImportFormat>("seiscomp");
  const [file, setFile] = useState<{ name: string; body: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<ImportResult | null>(null);
  const apply = useApplyImport();
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    setDiff(null);
    setError(null);
    setFile(f ? { name: f.name, body: await f.text() } : null);
  };
  const check = async () => {
    if (!file) return;
    setChecking(true);
    setError(null);
    try {
      setDiff(await importInventory(format, file.name, file.body, true));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };
  const changes = diff?.networks.filter((n) => n.status !== "unchanged") ?? [];
  const onApply = () =>
    file &&
    apply.mutate(
      { format, name: file.name, body: file.body },
      {
        onSuccess: () => (notify({ type: "success", header: t("invApplied", { count: changes.length }) }), onClose()),
        onError: (e) => setError(e.message),
      },
    );
  return (
    <Dialog
      open
      size="xl"
      title={t("invImportTitle")}
      description={t("invImportHint")}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t("invCancel")}</Button>
          {diff ? (
            <Button variant="primary" onClick={onApply} loading={apply.isPending} disabled={changes.length === 0} disabledReason={changes.length === 0 ? t("invNothingToApply") : undefined}>
              {t("invApply")}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void check()} loading={checking} disabled={!file} disabledReason={!file ? t("invChooseFile") : undefined}>
              {t("invCheck")}
            </Button>
          )}
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t("invFormat")}>
          <Select value={format} onChange={(e) => (setFormat(e.target.value as ImportFormat), setDiff(null))} options={FORMATS.map((f) => ({ value: f.value, label: t(f.label) }))} />
        </Field>
        <Field label={t("invFile")}>
          <Input type="file" accept={FORMATS.find((f) => f.value === format)!.accept} onChange={(e) => void onFile(e)} />
        </Field>
      </div>
      {error && (
        <div className="mt-4">
          <Flashbar tone="bad" title={t("invImportFailed")}>
            {error}
          </Flashbar>
        </div>
      )}
      {diff && (
        <div className="mt-4 flex flex-col gap-4">
          {diff.warnings.length > 0 && (
            <Flashbar tone="warn" title={t("invWarnings", { count: diff.warnings.length })}>
              <ul className="list-disc pl-5">
                {diff.warnings.slice(0, 10).map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Flashbar>
          )}
          {diff.networks.map((n) => {
            const count = (s: string) => n.epochs.filter((e) => e.status === s).length;
            return (
              <section key={n.code} aria-label={t("invDiffNetwork", { code: n.code })}>
                <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                  {t("invDiffNetwork", { code: n.code })}
                  <Badge tone={n.status === "unchanged" ? "neutral" : n.status === "added" ? "ok" : "warn"}>{t(`invStatus_${n.status}`)}</Badge>
                  <span className="font-normal text-fg-muted">{t("invDiffCounts", { added: count("added"), removed: count("removed"), changed: count("changed") })}</span>
                </h3>
                {n.stations.length > 0 && (
                  <ul className="mb-2 text-sm">
                    {n.stations.map((s) => (
                      <li key={`${s.code}-${s.start ?? ""}`}>
                        {t("invStationChange", { code: s.code, status: t(`invStatus_${s.status as "added"}`), fields: (s.fields ?? []).join(", ") })}
                      </li>
                    ))}
                  </ul>
                )}
                {n.epochs.length > 0 ? (
                  <EpochTimeline
                    label={t("invDiffTimelineLabel", { code: n.code })}
                    lanes={diffLanes(n.epochs, t)}
                    legend={[{ tone: "added", text: t("invDiffAdded") }, { tone: "removed", text: t("invDiffRemoved") }, { tone: "changed", text: t("invDiffChanged") }]}
                  />
                ) : (
                  <p className="text-sm text-fg-muted">{t("invNoEpochChanges")}</p>
                )}
              </section>
            );
          })}
        </div>
      )}
    </Dialog>
  );
}

function HistoryDialog({ code, current, canRollback, onClose }: { code: string; current: number; canRollback: boolean; onClose: () => void }) {
  const t = useT(stationsMessages);
  const notify = useNotify();
  const q = useInventoryHistory(code);
  const rollback = useRollback();
  return (
    <Dialog open title={t("invHistoryTitle", { code })} description={t("invHistoryHint")} onClose={onClose}>
      {q.isPending ? (
        <Loading label={t("invLoading")} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <ol className="flex flex-col divide-y divide-line">
          {q.data.versions.map((v) => (
            <li key={v.version} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <div className="font-medium">{t("invVersion", { version: v.version })}</div>
                <div className="text-fg-muted">{t("invVersionWho", { who: v.updated_by, when: formatDateTime(v.updated_at), note: v.note ? ` · ${v.note}` : "" })}</div>
              </div>
              {v.version === current ? (
                <Badge tone="ok">{t("invCurrent")}</Badge>
              ) : (
                canRollback && (
                  <Button
                    size="sm"
                    loading={rollback.isPending && rollback.variables?.to === v.version}
                    onClick={() =>
                      rollback.mutate(
                        { code, to: v.version, version: current },
                        { onSuccess: () => (notify({ type: "success", header: t("invRestored", { version: v.version }) }), onClose()), onError: (e) => notify({ type: "error", header: t("invRestoreFailed"), content: e.message }) },
                      )
                    }
                  >
                    {t("invRestore")}
                  </Button>
                )
              )}
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
