import { usePermissions } from "@openkaldera/sdk";
import { siteResource } from "@openkaldera/registry";

/** Whether the caller may change or delete each place, asked in one batch for the whole list. */
export function useManageablePlaces(ids: readonly string[]): (id: string) => boolean {
  const perms = usePermissions(ids.map(siteResource), ["registry.sites.update", "registry.sites.delete"]);
  return (id) => {
    const r = siteResource(id);
    return !!r && (perms.can("registry.sites.update", r) || perms.can("registry.sites.delete", r));
  };
}
