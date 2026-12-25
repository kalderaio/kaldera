import { useState } from "react";
import { useNavigate } from "react-router";
import { ArrowRight, Plus } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Badge, Button, Container, EmptyState, Status, Table, Td, TextLink, Th } from "@openkaldera/ui";
import { dependents, isRetired, lifecycleLabel, LinkDialog, LocationPanel, placePath, ROLE_LABEL, routeOf, siteLabel, type NetworkDocument, type Site } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import type { LinkProbe } from "../linkProbes";
import { probeDot, probeText } from "../probeText";

export function SiteOverviewTab({ doc, site, linkReason, probes, now }: { doc: NetworkDocument; site: Site; linkReason: string | undefined; probes: Map<string, LinkProbe>; now: number }) {
  const t = useT(networkMessages);
  const navigate = useNavigate();
  const [linking, setLinking] = useState(false);
  const siteId = site.id;
  const instruments = doc.instruments.filter((i) => i.site_id === siteId);
  const channels = doc.sensor_channels.filter((c) => instruments.some((i) => i.id === c.instrument_id));
  const links = doc.links.filter((l) => l.from_site_id === siteId || l.to_site_id === siteId);
  const route = routeOf(doc, siteId);
  const relayed = dependents(doc, siteId);
  const installed = doc.assets.filter((a) => a.site_id === siteId);
  const nameOf = (id: string) => {
    const s = doc.sites.find((x) => x.id === id);
    return s ? siteLabel(s) : id;
  };
  return (
    <>
    <div className="mb-[var(--d-gap-l)]">
      <LocationPanel doc={doc} target={{ type: "site", id: site.id }} name={siteLabel(site)} onSelect={(id) => id !== site.id && navigate(placePath(doc, id))} />
    </div>
    <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-3">
      <Container title={t("instruments")} description={t("installedCount", { count: instruments.length })} flush className="xl:col-span-2">
        {instruments.length === 0 ? (
          <EmptyState title={t("noInstruments")} description={t("noInstrumentsBody")} />
        ) : (
          <Table label={t("instruments")}>
            <thead>
              <tr>
                <Th>{t("model")}</Th>
                <Th>{t("kind")}</Th>
                <Th>{t("serial")}</Th>
                <Th>{t("channels")}</Th>
              </tr>
            </thead>
            <tbody>
              {instruments.map((i) => (
                <tr key={i.id} className="hover:bg-surface-2/60">
                  <Td>{i.model}</Td>
                  <Td>{i.kind}</Td>
                  <Td mono>{i.serial}</Td>
                  <Td>
                    {channels
                      .filter((c) => c.instrument_id === i.id)
                      .map((c) => (
                        <Badge key={c.id}>{c.code}</Badge>
                      ))}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Container>

      <div className="flex flex-col gap-[var(--d-gap-l)]">
        <Container title={t("rolesTitle")} description={t("rolesDescription")}>
          {site.roles.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("noRoles")}</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {site.roles.map((r) => (
                <li key={r}>
                  <Badge tone="info">{ROLE_LABEL[r]}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Container>
        <Container
          title={t("communications")}
          description={t("communicationsDescription")}
          actions={
            !isRetired(site) ? (
              <Button size="sm" onClick={() => setLinking(true)} disabled={!!linkReason} disabledReason={linkReason}>
                <Plus aria-hidden className="size-4" />
                {t("addLink")}
              </Button>
            ) : undefined
          }
        >
          <ul className="flex flex-col gap-2 text-sm">
            {links.map((l) => {
              const p = probes.get(l.id);
              return (
                <li key={l.id} className="flex items-start justify-between gap-2">
                  <span>
                    {l.from_site_id === siteId ? t("linkTo", { name: nameOf(l.to_site_id) }) : t("linkFrom", { name: nameOf(l.from_site_id) })}
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-fg-muted">
                      <span aria-hidden className={`size-2 rounded-full ${probeDot(p)}`} />
                      {probeText(p, now) ?? t("linkNotProbed")}
                    </span>
                  </span>
                  <Badge tone="info">{l.kind}</Badge>
                </li>
              );
            })}
            {links.length === 0 && <li className="text-fg-muted">{t("noLinks")}</li>}
          </ul>
          {route.length > 1 && (
            <div className="mt-[var(--d-gap)] border-t border-line pt-[min(0.75rem,var(--d-pad))]">
              <h3 className="text-xs font-semibold text-fg-muted">{t("routeLabel")}</h3>
              <ol className="mt-1 flex flex-wrap items-center gap-1 text-sm">
                {route.map((s, i) => (
                  <li key={s.id} className="flex items-center gap-1">
                    {i > 0 && <ArrowRight aria-hidden className="size-3.5 text-fg-subtle" />}
                    <TextLink to={`/network/sites/${encodeURIComponent(s.id)}`}>
                      {siteLabel(s)}
                    </TextLink>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {relayed.length > 0 && (
            <div className="mt-[var(--d-gap)] border-t border-line pt-[min(0.75rem,var(--d-pad))]">
              <h3 className="text-xs font-semibold text-fg-muted">{t("relayedThrough")}</h3>
              <p className="mt-1 text-sm">{relayed.map(siteLabel).join(", ")}</p>
            </div>
          )}
        </Container>
      </div>

      <Container title={t("assetsHere")} description={t("assetsHereDescription")} flush className="xl:col-span-3">
        {installed.length === 0 ? (
          <EmptyState title={t("noAssetsHere")} description={t("noAssetsHereBody")} />
        ) : (
          <Table label={t("assetsHere")}>
            <thead>
              <tr>
                <Th>{t("tag")}</Th>
                <Th>{t("model")}</Th>
                <Th>{t("status")}</Th>
              </tr>
            </thead>
            <tbody>
              {installed.map((a) => (
                <tr key={a.id}>
                  <Td mono>{a.asset_tag}</Td>
                  <Td>{a.model}</Td>
                  <Td>
                    <Status tone={a.lifecycle === "installed" ? "ok" : a.lifecycle === "in_repair" ? "bad" : "neutral"}>{lifecycleLabel(a.lifecycle)}</Status>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Container>
    </div>
      {linking && <LinkDialog open onClose={() => setLinking(false)} doc={doc} from={site.id} />}
    </>
  );
}
