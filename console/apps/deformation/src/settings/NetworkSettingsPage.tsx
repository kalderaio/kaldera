import { useMemo, useState } from "react";
import clsx from "clsx";
import { Braces } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { apiFetch, formatDateTime, SettingsHistoryButton, SettingsSaveBar, SettingsTransfer, usePlatformPermissions, useSaveSettingsDoc, useSettingsDocs, type SettingsEntry } from "@openkaldera/sdk";
import { Button, Container, Dialog, EmptyState, ErrorState, Field, GeoMap, Input, ListFilter, Loading, PageHeader, Textarea, textMatches, type MapPoint } from "@openkaldera/ui";
import { DEFORMATION_API } from "../api/client";
import { stationsResponse } from "../api/schemas";
import { deformationMessages } from "../messages";

const BASE = `${DEFORMATION_API}/settings`;
const UPDATE = "deformation.settings.update";

type Station = {
  code: string;
  role: string;
  site_id?: string;
  receiver?: string;
  antenna?: string;
  segments?: string;
  lon?: number;
  lat?: number;
  height_m?: number;
  source?: string;
};
type Edm = {
  id: string;
  title: string;
  interval_days?: number;
  benchmark: { name: string; site_id?: string };
  reflector: { name: string; site_id?: string };
};
type NetworkDoc = {
  reference: string;
  stations: Station[];
  tilt?: { station: string; azimuth_x_deg?: number }[];
  edm?: Edm[];
  summit?: { lon: number; lat: number };
};

function countChanges(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a && b && typeof a === "object" && typeof b === "object") {
    let n = 0;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) n += countChanges((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
    return n;
  }
  return a === undefined && b === undefined ? 0 : 1;
}

/** Each volcano's geodetic network: who is the reference, the instruments at each station, the EDM lines. */
export function NetworkSettingsPage() {
  const t = useT(deformationMessages);
  const notify = useNotify();
  const docs = useSettingsDocs(BASE);
  const perms = usePlatformPermissions([UPDATE]);
  const can = perms.can(UPDATE);
  const reason = perms.reason(UPDATE);
  const [picked, setPicked] = useState<string | null>(null);
  const header = (
    <PageHeader title={t("netTitle")} description={t("netDescription")} actions={<SettingsTransfer base={BASE} filename="deformation-networks.json" canImport={can} importReason={reason} onNotice={notify} />} />
  );
  if (docs.isPending) return <Loading label={t("netLoading")} />;
  if (docs.isError)
    return (
      <>
        {header}
        <ErrorState error={docs.error} onRetry={() => docs.refetch()} />
      </>
    );
  const scopes = [...docs.data.keys()].sort();
  const scope = picked && scopes.includes(picked) ? picked : (scopes[0] ?? null);
  const entry = scope ? docs.data.get(scope) : undefined;
  return (
    <>
      {header}
      {scopes.length > 1 && (
        <nav aria-label={t("netVolcanoes")} className="mb-4 flex flex-wrap gap-2">
          {scopes.map((s) => (
            <button
              key={s}
              type="button"
              aria-current={s === scope ? "page" : undefined}
              onClick={() => setPicked(s)}
              className={clsx("rounded-full border px-3 py-1 text-sm", s === scope ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:text-fg")}
            >
              {s}
            </button>
          ))}
        </nav>
      )}
      {entry ? <Editor key={`${entry.scope}:${entry.version}`} entry={entry} can={can} reason={reason} /> : <EmptyState title={t("netEmpty")} description={t("netEmptyHint")} />}
    </>
  );
}

function Editor({ entry, can, reason }: { entry: SettingsEntry; can: boolean; reason?: string }) {
  const t = useT(deformationMessages);
  const notify = useNotify();
  const saved = useMemo(() => structuredClone(entry.doc) as NetworkDoc, [entry]);
  const [d, setD] = useState<NetworkDoc>(saved);
  const [json, setJson] = useState(false);
  const [query, setQuery] = useState("");
  const [lineQuery, setLineQuery] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const save = useSaveSettingsDoc(BASE);
  const placed = useQuery({
    queryKey: ["deformation", "stations", entry.scope],
    queryFn: () => apiFetch(`${DEFORMATION_API}/stations?volcano=${encodeURIComponent(entry.scope)}`, stationsResponse),
    staleTime: 60_000,
  });
  const pos = new Map((placed.data?.stations ?? []).map((s) => [s.code, s]));
  const changes = countChanges(saved, d);
  const setStation = (code: string, p: Partial<Station>) =>
    setD((x) => ({
      ...x,
      stations: x.stations.map((s) => (s.code === code ? { ...s, ...p } : s)),
    }));
  const makeReference = (code: string) =>
    setD((x) => ({
      ...x,
      reference: code,
      stations: x.stations.map((s) => (s.code === code ? { ...s, role: "reference" } : s.role === "reference" ? { ...s, role: "monitoring" } : s)),
    }));
  const points: MapPoint[] = [];
  const v = placed.data?.volcano;
  if (v)
    points.push({
      id: "summit",
      name: entry.scope,
      lon: v.lon,
      lat: v.lat,
      kind: "volcano",
      status: "facility",
    });
  for (const s of d.stations) {
    const p = pos.get(s.code) ?? (s.lon !== undefined && s.lat !== undefined ? { lon: s.lon, lat: s.lat } : null);
    if (p)
      points.push({
        id: s.code,
        name: s.code,
        lon: p.lon,
        lat: p.lat,
        kind: s.role === "reference" ? "post" : "station",
        status: s.role === "reference" ? "facility" : "online",
        detail: s.code === d.reference ? t("netReference") : t("netMonitoring"),
      });
  }
  const onSave = (note: string) =>
    save.mutate(
      { scope: entry.scope, version: entry.version, doc: d, note },
      {
        onSuccess: (e) =>
          notify({
            type: "success",
            header: t("netSaved", { version: e.version }),
          }),
        onError: (e) =>
          notify({
            type: "error",
            header: t("netSaveFailed"),
            content: e.message,
          }),
      },
    );
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-fg-muted">
        <span>
          {t("netVersionLine", {
            version: entry.version,
            who: entry.updated_by,
            when: formatDateTime(entry.updated_at),
          })}
        </span>
        <SettingsHistoryButton base={BASE} scope={entry.scope} label={entry.scope} current={entry.version} canRollback={can} onNotice={notify} />
        <Button size="sm" onClick={() => setJson(true)}>
          <Braces aria-hidden className="size-4" />
          {t("netEditJson")}
        </Button>
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Container title={t("netMapTitle")} description={t("netMapHint")} flush>
          {placed.isError ? (
            <div className="p-5">
              <ErrorState error={placed.error} onRetry={() => placed.refetch()} />
            </div>
          ) : placed.isPending ? (
            <Loading label={t("netLoading")} />
          ) : (
            <GeoMap label={t("netMapTitle")} points={points} links={[]} hiddenCount={0} selectedId={sel} onSelect={(id) => id !== "summit" && setSel(id)} />
          )}
        </Container>
        <div className="min-w-0">
          <Container title={t("netStationsTitle")} description={t("netStationsHint", { n: d.stations.length })} actions={<ListFilter count={d.stations.length} value={query} onChange={setQuery} />} flush>
            <div className="max-h-[70dvh] overflow-auto">
              <table className="w-full text-sm max-sm:block">
                <caption className="sr-only">{t("netStationsTitle")}</caption>
                <thead className="text-xs text-fg-muted max-sm:sr-only">
                  <tr className="border-b border-line">
                    <th className="px-4 py-2 text-start font-normal">{t("netStation")}</th>
                    <th className="px-2 py-2 text-start font-normal">{t("netReference")}</th>
                    <th className="px-2 py-2 text-start font-normal">{t("netReceiver")}</th>
                    <th className="px-2 py-2 text-start font-normal">{t("netAntenna")}</th>
                    <th className="px-4 py-2 text-start font-normal">{t("netPosition")}</th>
                  </tr>
                </thead>
                <tbody className="max-sm:block">
                  {d.stations.filter((s) => textMatches(query, `${s.code} ${s.receiver ?? ""} ${s.antenna ?? ""}`)).map((s) => {
                    const p = pos.get(s.code);
                    return (
                      <tr key={s.code} className={clsx("border-b border-line last:border-0 max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:gap-y-2 max-sm:px-4 max-sm:py-3", sel === s.code && "bg-accent-soft")} onClick={() => setSel(s.code)}>
                        <td className="px-4 py-1.5 font-mono max-sm:p-0 max-sm:font-semibold">{s.code}</td>
                        <td className="px-2 py-1.5 max-sm:flex max-sm:items-center max-sm:justify-end max-sm:gap-2 max-sm:p-0">
                          <span aria-hidden className="text-xs text-fg-muted sm:hidden">{t("netReference")}</span>
                          <input
                            type="radio"
                            name={`ref-${entry.scope}`}
                            aria-label={t("netMakeReference", { code: s.code })}
                            checked={d.reference === s.code}
                            disabled={!can}
                            onChange={() => makeReference(s.code)}
                            className="size-4 accent-accent"
                          />
                        </td>
                        <td className="px-2 py-1.5 max-sm:col-span-2 max-sm:p-0">
                          <span aria-hidden className="mb-1 block text-xs text-fg-muted sm:hidden">{t("netReceiver")}</span>
                          <Input aria-label={t("netReceiverOf", { code: s.code })} className="sm:min-w-40" value={s.receiver ?? ""} disabled={!can} onChange={(e) => setStation(s.code, { receiver: e.target.value })} />
                        </td>
                        <td className="px-2 py-1.5 max-sm:col-span-2 max-sm:p-0">
                          <span aria-hidden className="mb-1 block text-xs text-fg-muted sm:hidden">{t("netAntenna")}</span>
                          <Input aria-label={t("netAntennaOf", { code: s.code })} className="sm:min-w-40" value={s.antenna ?? ""} disabled={!can} onChange={(e) => setStation(s.code, { antenna: e.target.value })} />
                        </td>
                        <td className="px-4 py-1.5 text-xs whitespace-nowrap text-fg-muted max-sm:col-span-2 max-sm:whitespace-normal max-sm:p-0">
                          {s.site_id ? (p ? t("netFromRegistry", { site: s.site_id }) : t("netNotPlaced", { site: s.site_id })) : t("netOwnPosition")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Container>
        </div>
        <div className="min-w-0 xl:col-span-2">
          <Container title={t("netEdmTitle")} description={t("netEdmHint")} actions={<ListFilter count={d.edm?.length ?? 0} value={lineQuery} onChange={setLineQuery} />}>
            {(d.edm ?? []).length === 0 ? (
              <p className="text-sm text-fg-muted">{t("netNoEdm")}</p>
            ) : (
              <ul className="grid max-h-[60dvh] gap-2 overflow-y-auto sm:grid-cols-2 xl:grid-cols-4">
                {(d.edm ?? []).filter((l) => textMatches(lineQuery, `${l.title} ${l.benchmark.name} ${l.reflector.name}`)).map((l) => (
                  <li key={l.id} className="flex items-end justify-between gap-3 rounded-lg border border-line px-3 py-2">
                    <div className="min-w-0 text-sm">
                      <div className="truncate font-medium">{l.title}</div>
                      <div className="truncate text-xs text-fg-muted">
                        {l.benchmark.name} → {l.reflector.name}
                      </div>
                    </div>
                    <div className="w-24 shrink-0">
                      <Field label={t("netInterval")}>
                        <Input
                          type="number"
                          min={1}
                          step="1"
                          value={l.interval_days ?? ""}
                          disabled={!can}
                          onChange={(e) =>
                            setD((x) => ({
                              ...x,
                              edm: (x.edm ?? []).map((y) =>
                                y.id === l.id
                                  ? {
                                      ...y,
                                      interval_days: e.target.value === "" ? undefined : Number(e.target.value),
                                    }
                                  : y,
                              ),
                            }))
                          }
                        />
                      </Field>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Container>
        </div>
      </div>
      <SettingsSaveBar changes={changes} saving={save.isPending} can={can} reason={can ? undefined : reason} onSave={onSave} onReset={() => setD(saved)} />
      {json && <JsonDialog d={d} disabled={!can} onClose={() => setJson(false)} onApply={setD} />}
    </>
  );
}

function JsonDialog({ d, disabled, onClose, onApply }: { d: NetworkDoc; disabled: boolean; onClose: () => void; onApply: (d: NetworkDoc) => void }) {
  const t = useT(deformationMessages);
  const [text, setText] = useState(() => JSON.stringify(d, null, 2));
  let parsed: NetworkDoc | null = null;
  let error: string | null = null;
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) parsed = v as NetworkDoc;
    else error = t("netJsonNotObject");
  } catch (e) {
    error = (e as Error).message;
  }
  return (
    <Dialog
      open
      size="xl"
      title={t("netEditJson")}
      description={t("netEditJsonHint")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("netCancel")}</Button>
          <Button variant="primary" disabled={disabled || !parsed} disabledReason={error ?? undefined} onClick={() => (onApply(parsed!), onClose())}>
            {t("netApply")}
          </Button>
        </>
      }
    >
      <Field label={t("netEditJson")} error={error}>
        <Textarea rows={24} spellCheck={false} className="font-mono text-xs" value={text} readOnly={disabled} invalid={!!error} onChange={(e) => setText(e.target.value)} />
      </Field>
    </Dialog>
  );
}
