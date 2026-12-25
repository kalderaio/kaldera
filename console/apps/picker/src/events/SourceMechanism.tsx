/** An imported event's source in another agency's catalogue, and the analyst's saved focal mechanism. */
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Badge, Card, CardHeader } from "@openkaldera/ui";
import type { CatalogEvent } from "../api";
import { pickerMessages } from "../messages";
import { Beachball } from "../picker/dock/panels/Beachball";
import { savedResult } from "../picker/tools/mechanism";
import { localTime } from "../shared/util";
import { Item } from "./OriginCard";

export function SourceMechanism({ event: e, timeZone }: { event: CatalogEvent; timeZone: string }) {
  const t = useT(pickerMessages);
  const s = e.source;
  const m = e.focal_mechanism;
  if (!s && !m) return null;
  const deg = (v: number) => `${formatNumber(Math.round(v))}°`;
  return (
    <div className={`mb-4 grid gap-4 ${s && m ? "xl:grid-cols-2" : ""}`}>
      {s && (
        <Card>
          <CardHeader title={t("sourceTitle")} description={t("sourceBody")} actions={<Badge tone="info">{s.agency}</Badge>} />
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 px-4 pb-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <dt className="type-eyebrow">{t("sourcePublicId")}</dt>
              <dd className="mt-0.5 break-all font-mono text-sm text-fg">{s.public_id}</dd>
            </div>
            <Item label={t("sourceAgency")} value={s.agency} hint={s.author ? t("sourceAuthor", { author: s.author }) : undefined} />
            <Item label={t("sourceType")} value={s.quakeml_type || "–"} />
            <Item label={t("sourceFrom")} value={s.uri || "–"} />
            <Item label={t("sourceImported")} value={s.imported_at ? localTime(s.imported_at, timeZone).slice(0, 16) : "–"} hint={s.imported_by || undefined} />
          </dl>
        </Card>
      )}
      {m && (
        <Card>
          <CardHeader
            title={t("mechanismTitle")}
            description={[m.method, m.origin_method && t("mechanismFromOrigin", { method: m.origin_method }), m.author].filter(Boolean).join(" · ")}
            actions={m.quality ? <Badge tone="neutral">{t("mechanismQuality", { q: m.quality })}</Badge> : undefined}
          />
          <div className="grid items-center gap-4 px-4 pb-4 sm:grid-cols-[160px_minmax(0,1fr)]">
            <div className="w-40">
              <Beachball
                result={savedResult(m)}
                motions={[]}
                label={t("mechanismBall", { strike: deg(m.nodal_plane_1.strike), dip: deg(m.nodal_plane_1.dip), rake: deg(m.nodal_plane_1.rake) })}
                upLabel=""
                downLabel=""
              />
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
              <Item label={t("mechanismPlane1")} value={`${deg(m.nodal_plane_1.strike)} / ${deg(m.nodal_plane_1.dip)} / ${deg(m.nodal_plane_1.rake)}`} />
              <Item label={t("mechanismPlane2")} value={`${deg(m.nodal_plane_2.strike)} / ${deg(m.nodal_plane_2.dip)} / ${deg(m.nodal_plane_2.rake)}`} />
              <Item label={t("mechanismMisfit")} value={formatNumber(m.misfit, { style: "percent", maximumFractionDigits: 0 })} hint={t("mechanismPolarities", { count: m.station_polarity_count })} />
              <Item label={t("mechanismUncertainty")} value={m.plane_uncertainty_deg != null ? `± ${deg(m.plane_uncertainty_deg)}` : "–"} />
            </dl>
          </div>
        </Card>
      )}
    </div>
  );
}
