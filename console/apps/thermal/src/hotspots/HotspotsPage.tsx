import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { displayZone, zoneName } from "@openkaldera/app-sdk";
import { ErrorState, Loading, Select, Table, Td, Th, useNow } from "@openkaldera/ui";
import { useHotspots, useImports, useVolcanoes, useVrp } from "../api/client";
import type { Hotspot } from "../api/schemas";
import { ThermalPage, useThermalPermissions, useTT, useVolcano } from "../shared/frame";
import { mw, num, Panel, when } from "../shared/ui";
import { HotspotMap, MapKey } from "../visual/HotspotMap";
import { VrpChart, VrpKey } from "../visual/VrpChart";

const DAYS = [7, 30, 90, 365] as const;
const DAY = 86_400_000;

export function HotspotsPage() {
  const t = useTT();
  const { volcano } = useVolcano();
  const perms = useThermalPermissions();
  const now = useNow(60_000);
  const [params, setParams] = useSearchParams();
  const days = DAYS.find((d) => String(d) === params.get("days")) ?? 30;
  const from = new Date(Math.floor((now - days * DAY) / DAY) * DAY).toISOString();
  const hs = useHotspots(volcano?.id ?? null, from);
  const vrp = useVrp(volcano?.id ?? null, from);
  const vols = useVolcanoes();
  const tuning = vols.data?.find((v) => v.id === volcano?.id)?.tuning;
  const [sel, setSel] = useState<string | null>(null);
  const actions = (
    <Select aria-label={t("window")} width="auto" value={String(days)} onChange={(e) => { const p = new URLSearchParams(params); p.set("days", e.target.value); setParams(p, { replace: true }); }}
      options={DAYS.map((d) => ({ value: String(d), label: t("lastDays", { n: d }) }))} />
  );
  const body = (() => {
    if (hs.error || vrp.error) return <ErrorState error={hs.error ?? vrp.error} onRetry={() => { void hs.refetch(); void vrp.refetch(); }} />;
    if (!hs.data || !vrp.data || !volcano) return <Loading label={t("loading")} />;
    const list = [...hs.data.hotspots].reverse();
    return (
      <div className="flex flex-col gap-[min(1.25rem,var(--d-gap-l))]">
        <div className="grid items-start gap-[min(1.25rem,var(--d-gap-l))] xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Panel id="th-map" title={t("mapTitleDays", { n: days })}>
            <HotspotMap volcano={volcano} radiusKm={hs.data.volcano.radius_km} hotspots={hs.data.hotspots} now={now} selected={sel} height={560} />
            <div className="mt-2"><MapKey /></div>
          </Panel>
          <div className="flex min-w-0 flex-col gap-[min(1.25rem,var(--d-gap-l))]">
            <Panel id="th-vrp" title={t("vrpTitle")}>
              <VrpChart vrp={vrp.data} warning={tuning?.alarm.warning_vrp_mw ?? null} height={220} />
              <div className="mt-2"><VrpKey /></div>
              {tuning && <p className="mt-2 text-xs text-fg-muted">{t("vrpRule", { radius: num(tuning.radius_km, 1), conf: t(`conf_${tuning.min_confidence}`), h: tuning.alarm.new_within_h, mw: mw(tuning.alarm.warning_vrp_mw, 0) })}</p>}
            </Panel>
            <Panel id="th-list" title={t("hotspotsList", { n: list.length })}>
              {list.length === 0 ? <p className="text-sm text-fg-muted">{t("noHotspots")}</p> : (
                <div className="max-h-80 overflow-auto [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
                  <Table label={t("hotspotsList", { n: list.length })}>
                    <thead>
                      <tr><Th>{t("acquired", { zone: zoneName(displayZone()) })}</Th><Th>{t("satellite")}</Th><Th align="right">{t("frp")}</Th><Th align="right">{t("brightness")}</Th><Th align="right">{t("distance")}</Th><Th>{t("confidence")}</Th></tr>
                    </thead>
                    <tbody>
                      {list.slice(0, 300).map((h: Hotspot) => (
                        <tr key={h.id} className={`border-t border-line ${sel === h.id ? "bg-accent-soft" : ""}`} onMouseEnter={() => setSel(h.id)} onMouseLeave={() => setSel(null)}>
                          <Td>{when(h.acquired_at)}</Td>
                          <Td>{h.satellite} <span className="text-xs text-fg-muted">{h.source} · {h.daynight === "N" ? t("night") : t("day")}</span></Td>
                          <Td align="right">{mw(h.frp_mw)}</Td>
                          <Td align="right">{h.brightness_k === null ? "—" : `${num(h.brightness_k, 1)} K`}</Td>
                          <Td align="right">{num(h.distance_km, 1)} km</Td>
                          <Td>{t(`conf_${h.confidence as "low"}`)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              )}
            </Panel>
          </div>
        </div>
        <Imports canImport={perms.can("thermal.hotspots.import")} />
      </div>
    );
  })();
  return <ThermalPage title={t("hotspotsTitle")} description={t("hotspotsDescription")} actions={actions}>{body}</ThermalPage>;
}

function Imports({ canImport }: { canImport: boolean }) {
  const t = useTT();
  const im = useImports();
  if (!im.data) return null;
  return (
    <Panel id="th-imports" title={t("importsTitle")} actions={canImport ? <Link to="/thermal/import" className="text-sm text-link hover:underline">{t("importFirms")}</Link> : undefined}>
      <p className="mb-2 text-sm text-fg-muted">{im.data.fetcher.enabled ? t("fetcherOn") : t("fetcherOff")}</p>
      {im.data.imports.length === 0 ? <p className="text-sm text-fg-muted">{t("noImports")}</p> : (
        <div className="overflow-x-auto">
          <Table label={t("importsTitle")}>
            <thead><tr><Th>{t("when")}</Th><Th>{t("file")}</Th><Th align="right">{t("rows")}</Th><Th align="right">{t("matched")}</Th><Th align="right">{t("inserted")}</Th><Th align="right">{t("duplicates")}</Th><Th align="right">{t("rejected")}</Th><Th>{t("by")}</Th></tr></thead>
            <tbody>
              {im.data.imports.slice(0, 10).map((r) => (
                <tr key={r.id} className="border-t border-line">
                  <Td>{when(r.created_at)}</Td><Td>{r.filename}</Td><Td align="right">{r.rows}</Td><Td align="right">{r.matched}</Td><Td align="right">{r.inserted}</Td><Td align="right">{r.duplicates}</Td><Td align="right">{r.rejected}</Td><Td>{r.created_by}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </Panel>
  );
}
