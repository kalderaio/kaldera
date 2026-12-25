import { Plus } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Button, Container, Input } from "@openkaldera/ui";
import type { Layer, VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { Num, type Edit } from "./fields";
import { SearchVolume } from "./SearchVolume";
import { VelocityProfile } from "./visuals";

/** The velocity model as layers against depth, beside the search volume around the summit. */
export function Velocity({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const loc = d.location ?? {};
  const layers = loc.model?.layers ?? [];
  const summitKm = (loc.summit?.elevation_m ?? 0) / 1000;
  const setLoc = (p: Partial<NonNullable<VolcanoDoc["location"]>>) => set((x) => ({ ...x, location: { ...x.location, ...p } }));
  const setLayers = (l: Layer[]) => setLoc({ model: { ...loc.model, layers: l } });
  const edit = (i: number, p: Partial<Layer>) => setLayers(layers.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const num = (v: string) => (v === "" ? 0 : Number(v));
  return (
    <Container title={t("velocityTitle")} description={loc.model?.name ? t("modelLine", { name: loc.model.name, version: loc.model.version ?? 1 }) : t("velocityDescription")}>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_17rem]">
        {layers.length > 0 ? (
          <VelocityProfile layers={layers} summitKm={summitKm} maxDepthKm={loc.max_depth_km ?? 0} label={t("velocityTitle")} />
        ) : (
          <p className="text-sm text-fg-muted">{t("noLayers", { vp: formatNumber(loc.vp_km_s ?? 0, { maximumFractionDigits: 2 }) })}</p>
        )}
        <div className="flex min-w-0 flex-col gap-2">
          <table className="w-full text-sm">
            <caption className="sr-only">{t("layersTable")}</caption>
            <thead className="text-xs text-fg-muted">
              <tr>
                <th className="pb-1 text-start font-normal">{t("layerTop")}</th>
                <th className="pb-1 text-start font-normal">{t("layerVp")}</th>
                <th className="pb-1 text-start font-normal">{t("layerVpVs")}</th>
                <th className="pb-1">
                  <span className="sr-only">{t("layerActions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {layers.map((l, i) => (
                <tr key={i}>
                  <td className="pe-1 pb-1">
                    <Input aria-label={`${t("layerTop")} ${i + 1}`} type="number" step="any" value={l.top_km} disabled={disabled} onChange={(e) => edit(i, { top_km: num(e.target.value) })} />
                  </td>
                  <td className="pe-1 pb-1">
                    <Input aria-label={`${t("layerVp")} ${i + 1}`} type="number" step="any" value={l.vp_km_s} invalid={!(l.vp_km_s > 0)} disabled={disabled} onChange={(e) => edit(i, { vp_km_s: num(e.target.value) })} />
                  </td>
                  <td className="pe-1 pb-1">
                    <Input
                      aria-label={`${t("layerVpVs")} ${i + 1}`}
                      type="number"
                      step="any"
                      value={l.vp_vs ?? ""}
                      disabled={disabled}
                      onChange={(e) => edit(i, { vp_vs: e.target.value === "" ? undefined : Number(e.target.value) })}
                    />
                  </td>
                  <td className="pb-1">
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setLayers(layers.filter((_, j) => j !== i))} aria-label={t("removeLayer", { n: i + 1 })}>
                      ×
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => {
              const last = layers.at(-1);
              setLayers([...layers, { top_km: (last?.top_km ?? -summitKm) + 2, vp_km_s: (last?.vp_km_s ?? 3) + 0.5, vp_vs: last?.vp_vs ?? 1.73 }]);
            }}
          >
            <Plus aria-hidden className="size-4" />
            {t("addLayer")}
          </Button>
        </div>
      </div>
      <div className="mt-4 grid items-end gap-3 border-t border-line pt-4 sm:grid-cols-[minmax(0,1fr)_220px]">
        <div className="grid grid-cols-2 gap-3">
          <Num label={t("radiusKm")} value={loc.radius_km} onChange={(v) => setLoc({ radius_km: v })} disabled={disabled} />
          <Num label={t("maxDepthKm")} value={loc.max_depth_km} onChange={(v) => setLoc({ max_depth_km: v })} disabled={disabled} />
          <Num label={t("halfspaceVp")} value={loc.vp_km_s} onChange={(v) => setLoc({ vp_km_s: v })} disabled={disabled} />
          <Num label={t("halfspaceVpVs")} value={loc.vp_vs} onChange={(v) => setLoc({ vp_vs: v })} disabled={disabled} />
        </div>
        {loc.summit && (
          <SearchVolume
            radiusKm={loc.radius_km ?? 10}
            depthKm={loc.max_depth_km ?? 15}
            summitM={loc.summit.elevation_m ?? 0}
            label={t("searchVolumeValue", { radius: loc.radius_km ?? "–", depth: loc.max_depth_km ?? "–" })}
          />
        )}
      </div>
    </Container>
  );
}
