import { useMemo } from "react";
import { useT } from "@openkaldera/app-sdk";
import { Container, TextLink } from "@openkaldera/ui";
import { siteLabel, type HazardMap, type NetworkDocument } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { zoneContents } from "./hazards";

/** The places and links each hazard zone holds: what an eruption could take, and where not to send people. */
export function HazardPanel({ doc, maps }: { doc: NetworkDocument; maps: HazardMap[] }) {
  const t = useT(networkMessages);
  const zones = useMemo(() => maps.flatMap((m) => zoneContents(doc, m).map((z) => ({ ...z, key: `${m.title}/${z.zone}` }))), [doc, maps]);
  return (
    <Container title={t("hazardTitle")} description={t("hazardDescription")} flush>
      <ul className="divide-y divide-line text-sm">
        {zones.map((z) => (
          <li key={z.key} className="px-[var(--d-pad)] py-3">
            <p className="flex items-center gap-2 font-medium text-fg">
              <span aria-hidden className="size-3 rounded-sm" style={{ background: z.color }} />
              {z.zone}
            </p>
            {z.sites.length > 0 ? (
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                {z.sites.map((id) => (
                  <li key={id}><TextLink to={`/network/sites/${encodeURIComponent(id)}`}>{siteLabel(doc.sites.find((s) => s.id === id)!)}</TextLink></li>
                ))}
              </ul>
            ) : (
              <p className="text-fg-muted">{t("hazardNoPlaces")}</p>
            )}
            {z.links.length > 0 && <p className="mt-1 text-fg-muted">{t("hazardLinks", { count: z.links.length })}</p>}
          </li>
        ))}
      </ul>
    </Container>
  );
}
