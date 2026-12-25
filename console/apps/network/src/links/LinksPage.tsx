import { useState } from "react";
import { ArrowRight, Pencil, Plus, Trash2 } from "lucide-react";
import { format, useT } from "@openkaldera/app-sdk";
import { resourceName, usePermissions } from "@openkaldera/sdk";
import { Button, Container, EmptyState, FilterBar, PageHeader, StatTile, Table, TableFooter, Td, TextLink, Th, IconButton } from "@openkaldera/ui";
import { DeleteDialog, LINK_KINDS, LinkDialog, registryMessages, removeLink, siteLabel, type Link as RegLink, type Site } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { probeText } from "../probeText";
import { LinkDot } from "../places/LinkDot";
import { WithNetwork, type NetworkData } from "../shared/data";
import { FilterSelect, useUrlFilters } from "../shared/filters";
import { carriedBy, linkRows, type LinkFilter } from "../shared/model";

/** Every communications link: its probe state, what it is checked with, and which stations depend on it. */
export function LinksPage() {
  return <WithNetwork>{(d) => <Links {...d} />}</WithNetwork>;
}

function Links({ doc, probes, now }: NetworkData) {
  const t = useT(networkMessages);
  // A link is created between two sites the caller operates; the dialog offers any, the registry checks both ends.
  const siteNames = doc.sites.map((s) => s.name || resourceName("site", s.id));
  const create = usePermissions(siteNames, ["registry.links.create"]);
  const createReason = siteNames.some((n) => n && create.can("registry.links.create", n)) ? undefined : create.reason("registry.links.create");
  const [f, setF] = useUrlFilters(["q", "kind", "state"] as const);
  const [editing, setEditing] = useState<RegLink | "new" | null>(null);
  const [removing, setRemoving] = useState<RegLink | null>(null);
  const filter: LinkFilter = { q: f.q, kind: f.kind, state: f.state as LinkFilter["state"] };
  const rows = linkRows(doc, probes, filter);
  const all = linkRows(doc, probes, { q: "", kind: "", state: "" });
  const linkName = (id: string) => doc.links.find((l) => l.id === id)?.name || resourceName("link", id);
  const linkPerms = usePermissions(rows.map((r) => linkName(r.link.id)), ["registry.links.update", "registry.links.delete"]);
  const canLink = (p: string, id: string) => linkPerms.can(p, linkName(id) ?? "");
  const actionsCol = rows.some((r) => canLink("registry.links.update", r.link.id) || canLink("registry.links.delete", r.link.id));
  const count = (s: string) => all.filter((r) => r.state === s).length;
  const kindLabel = (k: string) => format(registryMessages, `linkKind.${k}` as never);
  const place = (s: Site | undefined, id: string) =>
    s ? (
      <TextLink to={`/network/sites/${encodeURIComponent(s.id)}`}>
        {siteLabel(s)}
      </TextLink>
    ) : (
      <span className="font-mono text-xs text-fg-muted">{id}</span>
    );

  return (
    <>
      <PageHeader
        title={t("linksTitle")}
        description={t("linksDescription")}
        actions={
          <Button variant="primary" onClick={() => setEditing("new")} disabled={!!createReason} disabledReason={createReason}>
            <Plus aria-hidden className="size-4" />
            {t("addLink")}
          </Button>
        }
      />

      <div className="mb-[var(--d-gap-l)] grid grid-cols-2 gap-[var(--d-gap)] xl:grid-cols-4">
        {(["stopped", "ok", "unknown", "unprobed"] as const).map((s) => (
          <button key={s} type="button" onClick={() => setF("state", f.state === s ? "" : s)} aria-pressed={f.state === s} className="rounded-xl text-left focus-visible:outline-2 focus-visible:outline-accent aria-pressed:ring-2 aria-pressed:ring-accent">
            <StatTile label={t(`linkTile_${s}`)} value={count(s)} hint={t(`linkTileHint_${s}`)} tone={s === "stopped" && count(s) > 0 ? "bad" : undefined} />
          </button>
        ))}
      </div>

      <Container flush>
        <FilterBar label={t("filterLinks")} value={f.q} onChange={(v) => setF("q", v)} placeholder={t("filterLinksPlaceholder")} count={rows.length} />
        <div className="flex flex-wrap items-center gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-2 border-b border-line px-[var(--d-pad)] py-2.5">
          <FilterSelect label={t("kind")} value={f.kind} onChange={(v) => setF("kind", v)} options={[{ value: "", label: t("any") }, ...LINK_KINDS.map((k) => ({ value: k, label: kindLabel(k) }))]} />
          <FilterSelect
            label={t("status")}
            value={f.state}
            onChange={(v) => setF("state", v)}
            options={[{ value: "", label: t("any") }, ...(["stopped", "ok", "unknown", "unprobed"] as const).map((s) => ({ value: s, label: t(`linkTile_${s}`) }))]}
          />
        </div>
        {rows.length === 0 ? (
          <EmptyState title={t("noLinksMatch")} description={t("noMatchBody")} />
        ) : (
          <>
            <Table label={t("linksTitle")}>
              <thead>
                <tr>
                  <Th>{t("linkEnds")}</Th>
                  <Th>{t("kind")}</Th>
                  <Th>{t("status")}</Th>
                  <Th>{t("probeCol")}</Th>
                  <Th>{t("carries")}</Th>
                  {actionsCol && <Th align="right">{t("actions")}</Th>}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ link, from, to, probe, state, carries }) => (
                  <tr key={link.id} className="hover:bg-surface-2/60">
                    <Td>
                      <span className="inline-flex flex-wrap items-center gap-1.5 font-medium">
                        {place(from, link.from_site_id)}
                        <ArrowRight aria-label={t("towards")} className="size-3.5 text-fg-subtle" />
                        {place(to, link.to_site_id)}
                      </span>
                      <div className="font-mono text-xs text-fg-subtle">{link.id}</div>
                    </Td>
                    <Td>{kindLabel(link.kind)}</Td>
                    <Td>
                      <LinkDot state={state} />
                      {probe && <div className="text-xs text-fg-muted">{probeText(probe, now)}</div>}
                    </Td>
                    <Td mono className="text-xs text-fg-muted">
                      {link.probe?.target ?? probe?.target ?? t("noProbe")}
                      {!link.probe && probe?.target && <div className="font-sans text-fg-subtle">{t("probeFromGateway")}</div>}
                    </Td>
                    <Td>{carries.length ? carries.map((s) => s.code).join(", ") : <span className="text-fg-subtle">—</span>}</Td>
                    {actionsCol && (
                      <Td align="right">
                        <span className="inline-flex gap-1">
                          {canLink("registry.links.update", link.id) && <IconButton variant="ghost" icon={Pencil} label={`${t("actionEdit")}: ${link.id}`} title={t("actionEdit")} onClick={() => setEditing(link)} />}
                          {canLink("registry.links.delete", link.id) && <IconButton variant="ghost" icon={Trash2} label={`${t("actionRemove")}: ${link.id}`} title={t("actionRemove")} onClick={() => setRemoving(link)} />}
                        </span>
                      </Td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
            <TableFooter shown={rows.length} total={all.length} noun={t("linksNoun")} />
          </>
        )}
      </Container>

      {editing && <LinkDialog key={editing === "new" ? "new" : editing.id} open onClose={() => setEditing(null)} doc={doc} link={editing === "new" ? undefined : editing} />}
      <DeleteDialog
        open={removing !== null}
        title={t("removeLinkTitle")}
        body={removing ? t("removeLinkBody", { stations: carriedBy(doc, removing).map((s) => s.code).join(", ") || t("none") }) : ""}
        confirmLabel={t("actionRemove")}
        onClose={() => setRemoving(null)}
        run={(reason) => removeLink(removing!.id, reason)}
      />
    </>
  );
}
