import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Building2, GraduationCap, HeartPulse, Home, Landmark, Mountain, Newspaper, Plus, Shield, Siren, Users, type LucideIcon } from "lucide-react";
import { Button, EmptyState, ErrorState, Loading, PageHeader, Pager, Select, usePaged } from "@openkaldera/ui";
import { useContacts, useOrganisations } from "../api/hooks";
import { CHANNEL_KINDS, ORG_TYPES, type Contact, type OrgType } from "../api/schemas";
import { reachOf } from "../contacts/consent";
import { CELL, HEAD, ListPanel, SearchBox, ShownCount } from "../shared/list";
import { usePerms } from "../shared/perms";
import { CHANNEL_HUE, CHANNEL_ICON } from "../shared/ui";
import { fmt, useBT } from "../text";
import { OrgForm } from "./OrgForm";

export const ORG_ICON: Record<OrgType, LucideIcon> = {
  disaster_management: Siren,
  local_government: Landmark,
  village: Home,
  school: GraduationCap,
  police: Shield,
  health: HeartPulse,
  media: Newspaper,
  observatory: Mountain,
  community: Users,
  other: Building2,
};

export function OrganisationsPage() {
  const t = useBT();
  const perms = usePerms();
  const orgs = useOrganisations();
  const contacts = useContacts();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const type = (params.get("type") ?? "") as OrgType | "";
  const [q, setQ] = useState("");
  const failed = [orgs, contacts].find((x) => x.isError);
  const counts = useMemo(() => {
    const m = new Map<OrgType, number>();
    for (const o of orgs.data ?? []) m.set(o.type, (m.get(o.type) ?? 0) + 1);
    return m;
  }, [orgs.data]);
  const list = (orgs.data ?? [])
    .filter((o) => (!type || o.type === type) && (!q.trim() || `${o.display_name} ${o.region}`.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
  const { rows, pager } = usePaged(list, `${type}|${q}`);
  return (
    <>
      <PageHeader
        title={t("orgsTitle")}
        description={t("orgsDescription")}
        actions={
          perms.can("broadcast.contacts.update") && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus aria-hidden className="size-4" />
              {t("newOrg")}
            </Button>
          )
        }
      />
      {failed ? (
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      ) : !orgs.data || !contacts.data ? (
        <Loading />
      ) : (
        <ListPanel
          label={t("orgsTitle")}
          filters={
            <>
              <SearchBox label={t("searchOrgs")} value={q} onChange={setQ} />
              <Select
                width="auto"
                aria-label={t("orgTypes")}
                value={type}
                onChange={(e) => setParams(e.target.value ? { type: e.target.value } : {}, { replace: true })}
                options={[{ value: "", label: t("anyOrgType") }, ...ORG_TYPES.filter((ty) => counts.has(ty)).map((ty) => ({ value: ty, label: `${t(`org_${ty}`)} (${fmt.num(counts.get(ty)!)})` }))]}
              />
              <ShownCount shown={list.length} total={orgs.data.length} />
            </>
          }
        >
          {list.length === 0 ? (
            <EmptyState icon={Building2} title={t("noOrgs")} description={t("noOrgsBody")} />
          ) : (
            <div className="relative overflow-x-auto">
              <table aria-label={t("orgsTitle")} className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD}>{t("colOrganisation")}</th>
                    <th scope="col" className={clsx(HEAD, "max-md:hidden")}>{t("fOrgType")}</th>
                    <th scope="col" className={clsx(HEAD, "max-lg:hidden")}>{t("fRegion")}</th>
                    <th scope="col" className={clsx(HEAD, "text-end")}>{t("contactsTitle")}</th>
                    <th scope="col" className={clsx(HEAD, "max-md:hidden")}>{t("colOptedIn")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => {
                    const Icon = ORG_ICON[o.type];
                    const members = contacts.data.filter((c) => c.organisation_id === o.id);
                    return (
                      <tr key={o.id} className="hover:bg-surface-2/60">
                        <th scope="row" className={clsx(CELL, "min-w-52")}>
                          <Link to={`/broadcast/organisations/${o.id}`} className="font-medium text-link hover:underline">
                            {o.display_name}
                          </Link>
                          <div className="text-xs text-fg-muted md:hidden">{[t(`org_${o.type}`), o.region].filter(Boolean).join(" · ")}</div>
                        </th>
                        <td className={clsx(CELL, "max-md:hidden")}>
                          <span className="inline-flex items-center gap-2 whitespace-nowrap">
                            <Icon aria-hidden className="size-4 text-fg-muted" />
                            {t(`org_${o.type}`)}
                          </span>
                        </td>
                        <td className={clsx(CELL, "text-fg-muted max-lg:hidden")}>{o.region || "—"}</td>
                        <td className={clsx(CELL, "text-end tabular-nums")}>{fmt.num(o.contact_count)}</td>
                        <td className={clsx(CELL, "max-md:hidden")}>
                          <OptedIn members={members} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {list.length > 0 && <Pager {...pager} noun={t("orgsNoun")} />}
        </ListPanel>
      )}
      <OrgForm open={creating} org={null} onClose={() => setCreating(false)} />
    </>
  );
}

/** How many of an organisation's people agreed to be reached, on each channel that has any. */
function OptedIn({ members }: { members: Contact[] }) {
  const t = useBT();
  const counts = CHANNEL_KINDS.map((ch) => ({ ch, n: members.filter((c) => reachOf(c, ch) === "in").length })).filter((x) => x.n > 0);
  if (counts.length === 0) return <span className="text-xs text-warn">{t("consentNone")}</span>;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {counts.map(({ ch, n }) => {
        const Icon = CHANNEL_ICON[ch];
        return (
          <li key={ch} title={t(`ch_${ch}`)} className="inline-flex items-center gap-1.5 tabular-nums">
            <Icon aria-hidden className="size-4" style={{ color: CHANNEL_HUE[ch] }} />
            <span className="sr-only">{t(`ch_${ch}`)}: </span>
            {fmt.num(n)}
          </li>
        );
      })}
    </ul>
  );
}
