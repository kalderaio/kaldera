import { useState } from "react";
import { Trash2 } from "lucide-react";
import { formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import { PLATFORM_NAME, resourceName, usePermissions, type GatewayReport } from "@openkaldera/sdk";
import { usePutGatewaySource, useNetwork, type Gateway, type GatewaySource, type GatewaySourceInput, type NetworkDocument } from "@openkaldera/registry";
import { ageSeconds, Alert, Button, Container, ErrorState, IconButton, inputClass, Loading, shortDuration, StatusBadge, Table, Td, Th } from "@openkaldera/ui";
import { gatewaysMessages } from "../messages";
import {
  beginFromInput,
  beginToInput,
  fdsnSid,
  isSid,
  mappingState,
  normalizeStream,
  SCREAM,
  SEEDLINK,
  seedlinkProblem,
  SOURCE_ID_RE,
  sourceState,
  splitCodes,
  streamKey,
  suggestSid,
  unmappedOf,
  validCodes,
  withoutStream,
  withStream,
  type MappedStream,
  type StreamCodes,
} from "../model";
import { sourceKindName } from "../shared";

type Body = Omit<GatewaySourceInput, "streams">;
type CodeField = keyof StreamCodes;
type ColumnKey = "systemId" | "streamId" | "colNetwork" | "colStation" | "colLocation" | "colChannel";

const CODE_COLUMNS: Record<string, [CodeField, ColumnKey, string][]> = {
  [SCREAM]: [
    ["system_id", "systemId", "w-32"],
    ["stream_id", "streamId", "w-32"],
  ],
  [SEEDLINK]: [
    ["network", "colNetwork", "w-16"],
    ["station", "colStation", "w-24"],
    ["location", "colLocation", "w-16"],
    ["channel", "colChannel", "w-16"],
  ],
};
const columnsOf = (kind: string) => CODE_COLUMNS[kind] ?? CODE_COLUMNS[SCREAM]!;
const shown = (field: CodeField, v: string | undefined) => (field === "location" && !v ? "--" : v ?? "");

/** Where a gateway is for authorization: its computer's place, or the platform. */
function gatewayResource(doc: NetworkDocument, g: Gateway | undefined): string {
  const host = g && doc.assets.find((a) => a.id === g.host_asset_id);
  return (host?.site_id && resourceName("site", host.site_id)) || PLATFORM_NAME;
}

/**
 * The gateway's stream mapping, as the registry holds it and the gateway receives it: per source, the streams it
 * sees that no mapping names, each mapped in one step, and the mapped streams; SeedLink sources also hold what
 * they request.
 */
export function MappingTab({ r }: { r: GatewayReport }) {
  const t = useT(gatewaysMessages);
  const net = useNetwork();
  if (net.isPending) return <Loading label={t("loadingMapping")} />;
  if (net.isError) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;
  const g = net.data.gateways.find((x) => x.id === r.id);
  return <Mapping r={r} doc={net.data} g={g} />;
}

function Mapping({ r, doc, g }: { r: GatewayReport; doc: NetworkDocument; g: Gateway | undefined }) {
  const t = useT(gatewaysMessages);
  const perms = usePermissions(gatewayResource(doc, g), ["registry.gateways.update"]);
  const put = usePutGatewaySource();
  const canEdit = !!g && perms.can("registry.gateways.update");
  const reason = !g ? t("notRegistered", { gateway: r.id }) : perms.reason("registry.gateways.update");
  const state = mappingState(r);
  // Without a registry entry, the sources the gateway reports still show what it sees.
  const sources: GatewaySource[] = g ? g.sources : r.status.sources.map((s) => ({ id: s.id, kind: s.kind, streams: [], seedlink: null }));
  const count = sources.reduce((n, s) => n + s.streams.length, 0);

  return (
    <div className="flex flex-col gap-[var(--d-gap-l)]">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge status={state === "applied" ? "ok" : state === "pending" ? "late" : "unknown"}>{t(state === "applied" ? "mappingApplied" : state === "pending" ? "mappingPending" : "mappingUnregistered")}</StatusBadge>
        <span className="text-fg-muted">{t("mappingSummary", { count, sources: sources.length })}</span>
      </div>
      {put.isError && (
        <Alert type="error" header={t("mappingSaveFailed")}>
          {put.error.message}
        </Alert>
      )}
      {(!g || sources.length === 0) && <p className="text-sm text-fg-muted">{g ? t("noSourcesMapping") : t("notRegistered", { gateway: r.id })}</p>}
      {sources.map((src) => (
        <SourceMapping
          key={src.id}
          r={r}
          src={src}
          canEdit={canEdit && (src.kind === SCREAM || src.kind === SEEDLINK)}
          reason={reason}
          busy={put.isPending}
          onSave={(streams, body) => put.mutate({ id: r.id, source: src.id, streams, ...body })}
        />
      ))}
      {canEdit && <AddSeedLinkSource taken={sources.map((s) => s.id)} busy={put.isPending} onAdd={(id, stations) => put.mutate({ id: r.id, source: id, kind: SEEDLINK, streams: [], seedlink: { stations } })} />}
    </div>
  );
}

function requestBody(req: { stations: string[]; select: string[]; begin: string }): GatewaySourceInput["seedlink"] {
  return { stations: req.stations, ...(req.select.length ? { select: req.select } : {}), ...(req.begin ? { begin: req.begin } : {}) };
}

/** One source: its request (SeedLink), its unmapped streams and its mapping, saved with the source's own kind. */
function SourceMapping({ r, src, canEdit, reason, busy, onSave }: { r: GatewayReport; src: GatewaySource; canEdit: boolean; reason: string | undefined; busy: boolean; onSave: (streams: MappedStream[], body: Body) => void }) {
  const t = useT(gatewaysMessages);
  const kind = src.kind;
  const status = r.status.sources.find((s) => s.id === src.id);
  const streams: MappedStream[] = src.streams.map((s) => normalizeStream(kind, s));
  const request = src.seedlink ?? { stations: [], select: [], begin: "" };
  const body = (req = request): Body => (kind === SEEDLINK ? { kind: SEEDLINK, seedlink: requestBody(req) } : { kind: SCREAM });
  const save = (next: MappedStream[]) => onSave(next, body());
  const cols = columnsOf(kind);

  return (
    <Container
      title={<span className="font-mono">{src.id}</span>}
      description={`${sourceKindName(kind, t)} · ${status?.addr || t("sourceAddrUnknown")}`}
      actions={status && <StatusBadge status={sourceState(r, status, Date.now())}>{status.connected ? t("connected") : t("sourceDisconnected")}</StatusBadge>}
      flush
    >
      {kind === SEEDLINK && (
        <SeedLinkRequest key={JSON.stringify(request)} id={src.id} request={request} canEdit={canEdit} reason={reason} busy={busy} onSave={(req) => onSave(streams, body(req))} />
      )}
      <Unmapped r={r} src={src} streams={streams} canEdit={canEdit} reason={reason} busy={busy} onMap={(s) => save(withStream(kind, streams, s))} />
      <section aria-labelledby={`mapped-${src.id}`} className="border-t border-line">
        <h3 id={`mapped-${src.id}`} className="type-subheading px-[var(--d-pad)] pt-[min(0.75rem,var(--d-pad))] text-fg">
          {t("mappedOf", { source: src.id })}
        </h3>
        <p className="type-caption px-[var(--d-pad)] pb-2 text-fg-muted">{t("mappedDescription")}</p>
        {streams.length === 0 ? (
          <p className="px-[var(--d-pad)] pb-[var(--d-pad)] text-sm text-fg-muted">{t("noMapped")}</p>
        ) : (
          <Table label={t("mappedOf", { source: src.id })}>
            <thead>
              <tr>
                {cols.map(([f, label]) => (
                  <Th key={f}>{t(label)}</Th>
                ))}
                <Th>{t("sid")}</Th>
                <Th align="right">{t("colActions")}</Th>
              </tr>
            </thead>
            <tbody>
              {streams.map((s) => {
                const k = streamKey(kind, s);
                return (
                  <tr key={k}>
                    {cols.map(([f]) => (
                      <Td key={f} mono>
                        {shown(f, s[f])}
                      </Td>
                    ))}
                    <Td mono>{s.sid}</Td>
                    <Td align="right">
                      {canEdit && <IconButton icon={Trash2} label={t("unmapStream", { stream: k })} title={t("unmap")} loading={busy} onClick={() => save(withoutStream(kind, streams, k))} />}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {canEdit && <AddStream kind={kind} streams={streams} busy={busy} onAdd={(s) => save(withStream(kind, streams, s))} />}
      </section>
    </Container>
  );
}

/** What a SeedLink source asks its server for: stations, selectors and where a new station starts. */
function SeedLinkRequest({ id, request, canEdit, reason, busy, onSave }: { id: string; request: { stations: string[]; select: string[]; begin: string }; canEdit: boolean; reason: string | undefined; busy: boolean; onSave: (req: { stations: string[]; select: string[]; begin: string }) => void }) {
  const t = useT(gatewaysMessages);
  const [stations, setStations] = useState(request.stations.join(", "));
  const [select, setSelect] = useState(request.select.join(" "));
  const [begin, setBegin] = useState(beginToInput(request.begin));
  const next = { stations: splitCodes(stations), select: splitCodes(select), begin: beginFromInput(begin) };
  const problem = begin !== "" && !next.begin ? ("beginInvalid" as const) : seedlinkProblem(next);
  const before = { stations: request.stations, select: request.select, begin: beginFromInput(beginToInput(request.begin)) };
  const changed = JSON.stringify(next) !== JSON.stringify(before);
  const PROBLEM = { stationsEmpty: "reqStationsEmpty", stationsInvalid: "reqStationsInvalid", selectInvalid: "reqSelectInvalid", beginInvalid: "reqBeginInvalid" } as const;
  return (
    <form
      aria-labelledby={`request-${id}`}
      className="flex flex-col gap-2 p-[min(1rem,var(--d-pad))]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && changed) onSave(next);
      }}
    >
      <h3 id={`request-${id}`} className="type-subheading text-fg">
        {t("requestTitle")}
      </h3>
      <p className="type-caption type-measure text-fg-muted">{t("requestDescription")}</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-64 flex-1 flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("reqStations")}</span>
          <input className={`${inputClass} font-mono`} value={stations} disabled={!canEdit} placeholder={t("reqStationsExample")} aria-invalid={problem === "stationsEmpty" || problem === "stationsInvalid"} onChange={(e) => setStations(e.target.value.toUpperCase())} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("reqSelect")}</span>
          <input className={`${inputClass} w-48 font-mono`} value={select} disabled={!canEdit} placeholder={t("reqSelectExample")} aria-invalid={problem === "selectInvalid"} onChange={(e) => setSelect(e.target.value.toUpperCase())} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("reqBegin")}</span>
          <input type="datetime-local" className={`${inputClass} w-52`} value={begin} disabled={!canEdit} aria-invalid={problem === "beginInvalid"} onChange={(e) => setBegin(e.target.value)} />
        </label>
        <Button type="submit" disabled={!canEdit || !!problem || !changed} disabledReason={!canEdit ? reason : problem ? t(PROBLEM[problem]) : !changed ? t("reqUnchanged") : undefined} loading={busy}>
          {t("reqSave")}
        </Button>
      </div>
    </form>
  );
}

function Unmapped({ r, src, streams, canEdit, reason, busy, onMap }: { r: GatewayReport; src: GatewaySource; streams: MappedStream[]; canEdit: boolean; reason: string | undefined; busy: boolean; onMap: (s: MappedStream) => void }) {
  const t = useT(gatewaysMessages);
  const [sids, setSids] = useState<Record<string, string>>({});
  const kind = src.kind;
  const unmapped = unmappedOf(r, src);
  const cols = columnsOf(kind);
  return (
    <section aria-labelledby={`unmapped-${src.id}`} className="border-t border-line">
      <h3 id={`unmapped-${src.id}`} className="type-subheading px-[var(--d-pad)] pt-[min(0.75rem,var(--d-pad))] text-fg">
        {t("unmappedOf", { source: src.id })}
      </h3>
      <p className="type-caption type-measure px-[var(--d-pad)] pb-2 text-fg-muted">{t("unmappedDescription")}</p>
      {unmapped.length === 0 ? (
        <p className="px-[var(--d-pad)] pb-[var(--d-pad)] text-sm text-fg-muted">{t("noUnmapped")}</p>
      ) : (
        <Table label={t("unmappedOf", { source: src.id })}>
          <thead>
            <tr>
              {cols.map(([f, label]) => (
                <Th key={f}>{t(label)}</Th>
              ))}
              <Th>{t("kind")}</Th>
              <Th align="right">{t("sampleRate")}</Th>
              <Th align="right">{t("blocks")}</Th>
              <Th>{t("lastBlock")}</Th>
              <Th>{t("sid")}</Th>
              <Th align="right">{t("colActions")}</Th>
            </tr>
          </thead>
          <tbody>
            {unmapped.map((u) => {
              const k = streamKey(kind, u);
              const sid = sids[k] ?? suggestSid(kind, streams, u);
              const valid = isSid(sid);
              return (
                <tr key={k}>
                  {cols.map(([f]) => (
                    <Td key={f} mono>
                      {shown(f, u[f])}
                    </Td>
                  ))}
                  <Td>{u.kind}</Td>
                  <Td align="right">{t("sampleRateHz", { rate: u.sample_rate })}</Td>
                  <Td align="right">{formatNumber(u.blocks)}</Td>
                  <Td>
                    <span title={formatDateTime(u.last)}>{t("reportAge", { time: shortDuration(ageSeconds(u.last) ?? 0) })}</span>
                  </Td>
                  <Td>
                    <input
                      className={`${inputClass} min-w-56 font-mono`}
                      aria-label={t("sidFor", { stream: k })}
                      placeholder={t("sidExample")}
                      value={sid}
                      disabled={!canEdit}
                      aria-invalid={sid !== "" && !valid}
                      onChange={(e) => setSids((m) => ({ ...m, [k]: e.target.value.toUpperCase() }))}
                    />
                  </Td>
                  <Td align="right">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!canEdit || !valid}
                      disabledReason={!canEdit ? reason : !valid ? t("sidInvalid") : undefined}
                      loading={busy}
                      onClick={() => onMap({ ...u, sid })}
                    >
                      {t("map")}
                    </Button>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </section>
  );
}

/** A stream the gateway has not seen yet, mapped ahead of its installation. A SeedLink stream's SID defaults to its codes'. */
function AddStream({ kind, streams, busy, onAdd }: { kind: string; streams: MappedStream[]; busy: boolean; onAdd: (s: MappedStream) => void }) {
  const t = useT(gatewaysMessages);
  const empty: MappedStream = { sid: "" };
  const [s, setS] = useState<MappedStream>(empty);
  const suggested = kind === SEEDLINK ? fdsnSid(s) : "";
  const sid = s.sid || suggested;
  const valid = validCodes(kind, s) && isSid(sid);
  const taken = streams.some((x) => streamKey(kind, x) === streamKey(kind, s));
  const field = (k: CodeField | "sid", label: string, width: string, placeholder?: string) => (
    <label key={k} className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium text-fg">{label}</span>
      <input className={`${inputClass} ${width} font-mono`} value={s[k] ?? ""} placeholder={placeholder} onChange={(e) => setS({ ...s, [k]: e.target.value.toUpperCase().trim() })} />
    </label>
  );
  return (
    <form
      className="flex flex-wrap items-end gap-3 border-t border-line p-[min(1rem,var(--d-pad))]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onAdd({ ...s, sid });
        setS(empty);
      }}
    >
      {columnsOf(kind).map(([f, label, width]) => field(f, t(label), width))}
      {field("sid", t("sid"), "min-w-64", suggested || undefined)}
      <Button type="submit" disabled={!valid} disabledReason={valid ? undefined : t(kind === SEEDLINK ? "addStreamHintSeedlink" : "addStreamHint")} loading={busy}>
        {taken ? t("replaceStream") : t("addStream")}
      </Button>
    </form>
  );
}

/** A new SeedLink source by the id the gateway's local file gives its server, with the stations it requests. */
function AddSeedLinkSource({ taken, busy, onAdd }: { taken: string[]; busy: boolean; onAdd: (id: string, stations: string[]) => void }) {
  const t = useT(gatewaysMessages);
  const [id, setId] = useState("");
  const [stations, setStations] = useState("");
  const codes = splitCodes(stations);
  const exists = taken.includes(id);
  const valid = SOURCE_ID_RE.test(id) && !exists && seedlinkProblem({ stations: codes, select: [], begin: "" }) === null;
  return (
    <Container title={t("addSourceTitle")} description={t("addSourceDescription")}>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          onAdd(id, codes);
          setId("");
          setStations("");
        }}
      >
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("sourceId")}</span>
          <input className={`${inputClass} w-48 font-mono`} value={id} placeholder={t("sourceIdExample")} aria-invalid={exists} onChange={(e) => setId(e.target.value.toLowerCase().trim())} />
        </label>
        <label className="flex min-w-64 flex-1 flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("reqStations")}</span>
          <input className={`${inputClass} font-mono`} value={stations} placeholder={t("reqStationsExample")} onChange={(e) => setStations(e.target.value.toUpperCase())} />
        </label>
        <Button type="submit" disabled={!valid} disabledReason={valid ? undefined : exists ? t("sourceIdTaken", { id }) : t("addSourceHint")} loading={busy}>
          {t("addSource")}
        </Button>
      </form>
    </Container>
  );
}
