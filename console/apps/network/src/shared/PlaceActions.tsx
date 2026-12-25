import { useState } from "react";
import { useNavigate } from "react-router";
import { Archive, ArchiveRestore, Pencil, Trash2, type LucideIcon } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { usePermissions } from "@openkaldera/sdk";
import { Button, IconButton } from "@openkaldera/ui";
import { DeleteDialog, deleteSite, isRetired, registryMessages, restoreSite, retireSite, SiteDialog, siteLabel, siteResource, useRegistryWrite, type NetworkDocument, type Site } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { busyEquipment, historyOf } from "./model";

/**
 * Edit, retire, restore or delete a place. Delete is offered only for a place with no history, as the
 * registry allows; anything else is retired. Retire explains up front when equipment must be moved first.
 * `labels` shows words next to the icons (page header); rows show icons with tooltips.
 */
export function PlaceActions({ doc, site, labels = false, afterDelete }: { doc: NetworkDocument; site: Site; labels?: boolean; afterDelete?: string }) {
  const t = useT(networkMessages);
  const tr = useT(registryMessages);
  const navigate = useNavigate();
  const [open, setOpen] = useState<"edit" | "retire" | "delete" | null>(null);
  const retired = isRetired(site);
  const history = historyOf(doc, site.id);
  const busy = busyEquipment(doc, site.id);
  const name = siteLabel(site);
  const restore = useRegistryWrite(() => restoreSite(site.id));
  const perms = usePermissions(siteResource(site), ["registry.sites.update", "registry.sites.delete"]);
  const canUpdate = perms.can("registry.sites.update");
  const canDelete = perms.can("registry.sites.delete");
  if (!canUpdate && !canDelete) return null;

  const btn = (icon: LucideIcon, label: string, onClick: () => void, variant: "secondary" | "ghost" | "danger" = labels ? "secondary" : "ghost", loading?: boolean) => {
    const Icon = icon;
    return labels ? (
      <Button variant={variant} onClick={onClick} loading={loading}>
        {!loading && <Icon aria-hidden className="size-4" />}
        {label}
      </Button>
    ) : (
      <IconButton variant={variant} icon={icon} label={`${label}: ${name}`} title={label} loading={loading} onClick={onClick} />
    );
  };

  return (
    <span className="inline-flex items-center gap-1">
      {canUpdate && !retired && btn(Pencil, t("actionEdit"), () => setOpen("edit"))}
      {canUpdate &&
        !retired &&
        history.length > 0 &&
        btn(Archive, t("actionRetire"), () => setOpen("retire"))}
      {canUpdate && retired && btn(ArchiveRestore, t("actionRestore"), () => restore.mutate(), undefined, restore.isPending)}
      {canDelete && history.length === 0 && btn(Trash2, t("actionDelete"), () => setOpen("delete"), labels ? "danger" : "ghost")}

      {open === "edit" && <SiteDialog key={site.id} open onClose={() => setOpen(null)} doc={doc} site={site} />}
      <DeleteDialog
        open={open === "retire"}
        title={t("retireTitle", { name })}
        body={busy.length > 0 ? `${t("retireBody")} ${t("retireBusy", { tags: busy.map((a) => a.asset_tag).join(", ") })}` : t("retireBody")}
        confirmLabel={tr("retireConfirm")}
        tone="primary"
        onClose={() => setOpen(null)}
        run={(reason) => retireSite(site.id, reason)}
      />
      <DeleteDialog
        open={open === "delete"}
        title={t("deleteTitle", { name })}
        body={t("deleteBody")}
        onClose={() => setOpen(null)}
        run={(reason) => deleteSite(site.id, reason)}
        onDeleted={() => afterDelete && navigate(afterDelete)}
      />
    </span>
  );
}
