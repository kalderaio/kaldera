import { useMemo, useState } from "react";
import clsx from "clsx";
import { useSearchParams } from "react-router";
import { Plus, Trash2 } from "lucide-react";
import { formatDateTime } from "@openkaldera/i18n";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { SettingsHistoryButton, SettingsSaveBar, SettingsTransfer, usePlatformPermissions, useSaveSettingsDoc, useSettingsDocs, type SettingsEntry } from "@openkaldera/sdk";
import { Button, Container, Dialog, EmptyState, ErrorState, Field, Input, Loading, PageHeader, tabId, Tabs } from "@openkaldera/ui";
import { SETTINGS_BASE, useArrays } from "./api";
import { ArrayGeometry } from "./ArrayGeometry";
import { infrasoundMessages } from "./messages";
import { bearingTo, countChanges, localXY, newArraysDoc, setIn, type ArrayDoc, type ArraysDoc, type ElementDoc } from "./model";

const UPDATE = "infrasound.settings.update";
const TABS = ["arrays", "processing"] as const;
type Tab = (typeof TABS)[number];
type Section = "processing" | "detection" | "alarm";

/** Each volcano's arrays: the elements and their positions, how windows are made, how arrivals are told apart, and
 * when explosions raise an alarm. */
export function SettingsPage() {
  const t = useT(infrasoundMessages);
  const notify = useNotify();
  const docs = useSettingsDocs(SETTINGS_BASE);
  const perms = usePlatformPermissions([UPDATE]);
  const can = perms.can(UPDATE);
  const reason = perms.reason(UPDATE);
  const [picked, setPicked] = useState<string | null>(null);
  const [fresh, setFresh] = useState<SettingsEntry | null>(null);
  const [adding, setAdding] = useState(false);
  const [newId, setNewId] = useState("");
  const header = (
    <PageHeader
      title={t("settingsTitle")}
      description={t("settingsDescription")}
      actions={
        <>
          {can && (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden className="size-4" />
              {t("addVolcano")}
            </Button>
          )}
          <SettingsTransfer base={SETTINGS_BASE} filename="infrasound-arrays.json" canImport={can} importReason={reason} onNotice={notify} />
        </>
      }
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
  const scopes = [...new Set([...docs.data.keys(), ...(fresh && !docs.data.has(fresh.scope) ? [fresh.scope] : [])])].sort();
  const scope = picked && scopes.includes(picked) ? picked : (scopes[0] ?? null);
  const entry = scope ? (docs.data.get(scope) ?? (fresh?.scope === scope ? fresh : undefined)) : undefined;
  const valid = /^[a-z0-9][a-z0-9-]{0,62}$/.test(newId);
  return (
    <>
      {header}
      {scopes.length > 1 && (
        <nav aria-label={t("volcanoes")} className="mb-4 flex flex-wrap gap-2">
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
      {entry ? <Editor key={`${entry.scope}:${entry.version}`} entry={entry} can={can} reason={reason} /> : <EmptyState title={t("settingsEmpty")} description={t("settingsEmptyHint")} />}
      <Dialog
        open={adding}
        title={t("addVolcano")}
        onClose={() => setAdding(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAdding(false)}>
              {t("cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={!valid || scopes.includes(newId)}
              onClick={() => {
                setFresh({ scope: newId, version: 0, doc: newArraysDoc(), updated_by: "", updated_at: new Date().toISOString(), note: "" });
                setPicked(newId);
                setAdding(false);
                setNewId("");
              }}
            >
              {t("create")}
            </Button>
          </>
        }
      >
        <Field label={t("volcanoId")} hint={t("volcanoIdHint")} error={newId && !valid ? t("volcanoIdInvalid") : null}>
          <Input value={newId} onChange={(e) => setNewId(e.target.value.trim())} />
        </Field>
      </Dialog>
    </>
  );
}

const numOrUndef = (s: string): number | undefined => (s.trim() === "" || !Number.isFinite(Number(s)) ? undefined : Number(s));

function NumField({ label, value, placeholder, disabled, onChange, hint }: { label: string; value: number | undefined; placeholder: string; disabled: boolean; onChange: (v: number | undefined) => void; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" inputMode="decimal" step="any" value={value ?? ""} placeholder={placeholder} disabled={disabled} onChange={(e) => onChange(numOrUndef(e.target.value))} />
    </Field>
  );
}

const FIELDS: Record<Section, { key: string; pair?: 0 | 1; base?: string; def: number }[]> = {
  processing: [
    { key: "band_lo", base: "band_hz", pair: 0, def: 0.5 },
    { key: "band_hi", base: "band_hz", pair: 1, def: 5 },
    { key: "window_s", def: 30 },
    { key: "step_s", def: 10 },
    { key: "lag_s", def: 120 },
  ],
  detection: [
    { key: "min_correlation", def: 0.6 },
    { key: "vel_lo", base: "velocity_m_s", pair: 0, def: 280 },
    { key: "vel_hi", base: "velocity_m_s", pair: 1, def: 450 },
    { key: "baz_tolerance_deg", def: 10 },
    { key: "max_residual_s", def: 0.05 },
    { key: "gap_s", def: 20 },
    { key: "explosion_max_s", def: 30 },
    { key: "explosion_min_reduced_pa", def: 1 },
    { key: "degassing_min_s", def: 120 },
  ],
  alarm: [
    { key: "window_min", def: 30 },
    { key: "watch_reduced_pa", def: 5 },
    { key: "warning_reduced_pa", def: 50 },
  ],
};

function Editor({ entry, can, reason }: { entry: SettingsEntry; can: boolean; reason?: string }) {
  const t = useT(infrasoundMessages);
  const notify = useNotify();
  const saved = useMemo(() => structuredClone(entry.doc) as ArraysDoc, [entry]);
  const [d, setD] = useState<ArraysDoc>(saved);
  const [sel, setSel] = useState(0);
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? "arrays";
  const setTab = (x: Tab) => setParams((p) => { p.set("tab", x); return p; }, { replace: true });
  const save = useSaveSettingsDoc(SETTINGS_BASE);
  const live = useArrays();
  const changes = entry.version === 0 ? Math.max(1, countChanges(saved, d)) : countChanges(saved, d);
  const off = !can;
  const arr: ArrayDoc | undefined = d.arrays[Math.min(sel, d.arrays.length - 1)];
  const setArr = (p: Partial<ArrayDoc>) => setD((x) => ({ ...x, arrays: x.arrays.map((a, i) => (i === Math.min(sel, x.arrays.length - 1) ? { ...a, ...p } : a)) }));
  const setEl = (j: number, p: Partial<ElementDoc>) => arr && setArr({ elements: arr.elements.map((e, i) => (i === j ? cleanEl({ ...e, ...p }) : e)) });
  const sectionValue = (sec: Section, f: (typeof FIELDS)[Section][number]): number | undefined => {
    const s = d[sec] as Record<string, unknown> | undefined;
    const v = s?.[f.base ?? f.key];
    return f.pair !== undefined ? (Array.isArray(v) ? (v[f.pair] as number) : undefined) : (v as number | undefined);
  };
  const setSection = (sec: Section, f: (typeof FIELDS)[Section][number], v: number | undefined) =>
    setD((x) => {
      if (f.pair === undefined) return { ...x, [sec]: setIn(x[sec] as Record<string, unknown>, f.key, v) };
      const fields = FIELDS[sec].filter((g) => g.base === f.base);
      const cur = (x[sec] as Record<string, unknown> | undefined)?.[f.base!] as [number, number] | undefined;
      const pair: [number, number] = cur ? [...cur] : [fields[0]!.def, fields[1]!.def];
      pair[f.pair] = v ?? fields[f.pair]!.def;
      return { ...x, [sec]: setIn(x[sec] as Record<string, unknown>, f.base!, pair) };
    });

  const liveArr = live.data?.arrays.find((a) => a.id === arr?.id);
  const placed = (arr?.elements ?? []).map((e) => {
    if (e.lon !== undefined && e.lat !== undefined) return { sid: `${e.station}.${e.location ?? ""}`, lon: e.lon, lat: e.lat };
    const known = liveArr?.elements.find((x) => x.sid.startsWith(`${e.station}.${e.location ?? ""}.`));
    return known ? { sid: known.sid, lon: known.lon, lat: known.lat } : null;
  });
  const have = placed.filter((p): p is { sid: string; lon: number; lat: number } => p !== null);
  const xy = localXY(have);
  const centre = have.length ? { lon: have.reduce((s, p) => s + p.lon, 0) / have.length, lat: have.reduce((s, p) => s + p.lat, 0) / have.length } : null;
  const ventPos = d.vent ?? live.data?.volcanoes.find((v) => v.id === entry.scope)?.vent ?? null;
  const vent = centre && ventPos ? bearingTo(centre, ventPos) : null;

  const onSave = (note: string) =>
    save.mutate(
      { scope: entry.scope, version: entry.version, doc: d, note },
      {
        onSuccess: (e) => notify({ type: "success", header: t("settingsSaved", { version: e.version }) }),
        onError: (e) => notify({ type: "error", header: t("settingsSaveFailed"), content: e.message }),
      },
    );
  const cellInput = "w-full min-w-0";
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-fg-muted">
        {entry.version > 0 ? (
          <>
            <span>{t("versionLine", { version: entry.version, who: entry.updated_by, when: formatDateTime(entry.updated_at) })}</span>
            <SettingsHistoryButton base={SETTINGS_BASE} scope={entry.scope} label={entry.scope} current={entry.version} canRollback={can} onNotice={notify} />
          </>
        ) : (
          <span>{t("newVolcanoLine")}</span>
        )}
      </div>
      <Tabs label={t("settingsTitle")} panelId="infrasound-settings" value={tab} onChange={setTab} tabs={[{ id: "arrays", label: t("arraysTitle") }, { id: "processing", label: t("tabProcessing") }]} />
      <div role="tabpanel" id="infrasound-settings" aria-labelledby={tabId("infrasound-settings", tab)} className="mt-5">
      {tab === "arrays" && (
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        <div className="min-w-0">
          <Container
            title={t("arraysTitle")}
            actions={
              <Button
                size="sm"
                disabled={off}
                onClick={() => {
                  setD((x) => ({ ...x, arrays: [...x.arrays, { id: `A${x.arrays.length + 1}`, channel: "BDF", elements: [{ station: "" }, { station: "" }, { station: "" }] }] }));
                  setSel(d.arrays.length);
                }}
              >
                <Plus aria-hidden className="size-4" />
                {t("addArray")}
              </Button>
            }
          >
            {d.arrays.length > 1 && (
              <div role="group" aria-label={t("arraysTitle")} className="mb-4 flex flex-wrap gap-2">
                {d.arrays.map((a, i) => (
                  <button key={i} type="button" aria-pressed={i === sel} onClick={() => setSel(i)} className={clsx("rounded-md border px-2.5 py-1 text-sm", i === sel ? "border-accent bg-accent-soft" : "border-line text-fg-muted")}>
                    {a.name || a.id || "—"}
                  </button>
                ))}
              </div>
            )}
            {arr && (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <Field label={t("fieldId")}>
                    <Input value={arr.id} disabled={off} onChange={(e) => setArr({ id: e.target.value })} />
                  </Field>
                  <Field label={t("fieldName")}>
                    <Input value={arr.name ?? ""} disabled={off} onChange={(e) => setArr({ name: e.target.value || undefined })} />
                  </Field>
                  <Field label={t("fieldChannel")}>
                    <Input value={arr.channel ?? ""} disabled={off} onChange={(e) => setArr({ channel: e.target.value.toUpperCase() || undefined })} />
                  </Field>
                  <Field label={t("fieldSeismic")} hint={t("fieldSeismicHint")}>
                    <Input value={arr.seismic ?? ""} disabled={off} onChange={(e) => setArr({ seismic: e.target.value || undefined })} />
                  </Field>
                </div>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-sm">
                    <caption className="mb-2 text-start text-xs text-fg-muted">{t("elementsHint")}</caption>
                    <thead className="text-xs text-fg-muted">
                      <tr className="border-b border-line">
                        <th className="px-1 py-1.5 text-start font-normal">{t("colStation")}</th>
                        <th className="px-1 py-1.5 text-start font-normal">{t("colLocation")}</th>
                        <th className="px-1 py-1.5 text-start font-normal">{t("colLon")}</th>
                        <th className="px-1 py-1.5 text-start font-normal">{t("colLat")}</th>
                        <th className="px-1 py-1.5 text-start font-normal">{t("colElevation")}</th>
                        <th className="px-1 py-1.5 font-normal">
                          <span className="sr-only">{t("actions")}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {arr.elements.map((e, j) => (
                        <tr key={j} className="border-b border-line last:border-0">
                          <td className="min-w-28 px-1 py-1">
                            <Input aria-label={t("elementField", { n: j + 1, field: t("colStation") })} className={cellInput} value={e.station} disabled={off} onChange={(ev) => setEl(j, { station: ev.target.value.toUpperCase() })} />
                          </td>
                          <td className="w-16 px-1 py-1">
                            <Input aria-label={t("elementField", { n: j + 1, field: t("colLocation") })} className={cellInput} value={e.location ?? ""} disabled={off} onChange={(ev) => setEl(j, { location: ev.target.value.toUpperCase() || undefined })} />
                          </td>
                          {(["lon", "lat", "elevation_m"] as const).map((k) => (
                            <td key={k} className="min-w-24 px-1 py-1">
                              <Input
                                aria-label={t("elementField", { n: j + 1, field: t(k === "lon" ? "colLon" : k === "lat" ? "colLat" : "colElevation") })}
                                className={cellInput}
                                type="number"
                                step="any"
                                value={e[k] ?? ""}
                                placeholder={k === "elevation_m" ? "" : t("fromMetadata")}
                                disabled={off}
                                onChange={(ev) => setEl(j, { [k]: numOrUndef(ev.target.value) })}
                              />
                            </td>
                          ))}
                          <td className="px-1 py-1 text-end">
                            <Button size="sm" variant="ghost" disabled={off || arr.elements.length <= 3} aria-label={t("removeElement", { n: j + 1 })} onClick={() => setArr({ elements: arr.elements.filter((_, i) => i !== j) })}>
                              <Trash2 aria-hidden className="size-4" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-3 flex flex-wrap justify-between gap-2">
                  <Button size="sm" disabled={off || arr.elements.length >= 30} onClick={() => setArr({ elements: [...arr.elements, { station: "" }] })}>
                    <Plus aria-hidden className="size-4" />
                    {t("addElement")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={off || d.arrays.length <= 1}
                    onClick={() => {
                      setD((x) => ({ ...x, arrays: x.arrays.filter((_, i) => i !== Math.min(sel, x.arrays.length - 1)) }));
                      setSel(0);
                    }}
                  >
                    <Trash2 aria-hidden className="size-4" />
                    {t("removeArray")}
                  </Button>
                </div>
              </>
            )}
          </Container>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Container title={t("previewTitle")} description={t("previewHint", { placed: have.length, n: arr?.elements.length ?? 0 })} flush>
            <div className="p-3">
              <ArrayGeometry elements={have.map((p, i) => ({ sid: p.sid, x: xy[i]!.x, y: xy[i]!.y }))} vent={vent} label={t("geometryLabel", { array: arr?.name || arr?.id || "" })} maxHeight={360} />
            </div>
          </Container>
          <Container title={t("ventTitle")} description={t("ventHint")}>
            <div className="grid grid-cols-2 gap-3">
              {(["lon", "lat"] as const).map((k) => (
                <NumField
                  key={k}
                  label={t(k === "lon" ? "colLon" : "colLat")}
                  value={d.vent?.[k]}
                  placeholder={t("fromRegistry")}
                  disabled={off}
                  onChange={(v) =>
                    setD((x) => {
                      const nv = { ...(x.vent ?? {}), [k]: v } as { lon?: number; lat?: number };
                      const out = { ...x };
                      if (nv.lon === undefined && nv.lat === undefined) delete out.vent;
                      else out.vent = nv as { lon: number; lat: number };
                      return out;
                    })
                  }
                />
              ))}
            </div>
          </Container>
        </div>
      </div>
      )}
      {tab === "processing" && (
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
          {([["processing", "alarm"], ["detection"]] as const).map((column) => (
            <div key={column[0]} className="flex min-w-0 flex-col gap-4">
              {column.map((sec) => (
                <Container key={sec} title={t(`section_${sec}`)} description={t(`section_${sec}_hint`)}>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {FIELDS[sec].map((f) => (
                      <NumField key={f.key} label={t(`f_${f.key}` as "f_window_s")} value={sectionValue(sec, f)} placeholder={String(f.def)} disabled={off} onChange={(v) => setSection(sec, f, v)} />
                    ))}
                  </div>
                </Container>
              ))}
            </div>
          ))}
        </div>
      )}
      </div>
      <SettingsSaveBar changes={changes} saving={save.isPending} can={can} reason={reason} onSave={onSave} onReset={() => setD(saved)} />
    </>
  );
}

function cleanEl(e: ElementDoc): ElementDoc {
  const out: ElementDoc = { station: e.station };
  if (e.location) out.location = e.location;
  for (const k of ["lon", "lat", "elevation_m"] as const) if (e[k] !== undefined) out[k] = e[k];
  return out;
}
