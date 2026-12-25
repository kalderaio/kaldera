import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Building2, GraduationCap, HeartPulse, Home, Landmark, Mountain, Newspaper, Plus, Search, Shield, Siren, Users, type LucideIcon } from "lucide-react";
import { Button, EmptyState, ErrorState, inputClass, Loading, PageHeader } from "@openkaldera/ui";
import { useContacts, useOrganisations } from "../api/hooks";
import { ORG_TYPES, type OrgType } from "../api/schemas";
import { reachOf } from "../contacts/consent";
import { usePerms } from "../shared/perms";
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
    const m = new Map<OrgType, { orgs: number; contacts: number }>();
    for (const o of orgs.data ?? []) {
      const x = m.get(o.type) ?? { orgs: 0, contacts: 0 };
      x.orgs += 1;
      x.contacts += o.contact_count;
      m.set(o.type, x);
    }
    return m;
  }, [orgs.data]);
  const list = (orgs.data ?? [])
    .filter((o) => (!type || o.type === type) && (!q.trim() || `${o.display_name} ${o.region}`.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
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
        <div className="flex flex-col gap-6">
          <ul aria-label={t("orgTypes")} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {ORG_TYPES.filter((ty) => counts.has(ty)).map((ty) => {
              const Icon = ORG_ICON[ty];
              const c = counts.get(ty)!;
              const on = type === ty;
              return (
                <li key={ty}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => setParams(on ? {} : { type: ty }, { replace: true })}
                    className={clsx("flex w-full flex-col gap-1 rounded-xl border p-3 text-start shadow-card", on ? "border-accent bg-accent-soft" : "border-line bg-surface hover:bg-surface-2")}
                  >
                    <span className="flex items-center gap-2 text-sm font-medium text-fg">
                      <Icon aria-hidden className="size-4 text-fg-muted" />
                      {t(`org_${ty}`)}
                    </span>
                    <span className="type-figure text-xl text-fg">{fmt.num(c.orgs)}</span>
                    <span className="text-xs text-fg-muted">{t("contactsCount", { count: c.contacts })}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <section aria-label={t("orgsTitle")} className="rounded-xl border border-line bg-surface shadow-card">
            <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
              <div className="relative min-w-48 flex-1 md:max-w-md">
                <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
                <input type="search" aria-label={t("searchOrgs")} placeholder={t("searchOrgs")} value={q} onChange={(e) => setQ(e.target.value)} className={clsx(inputClass, "ps-9")} />
              </div>
              <span className="text-sm tabular-nums text-fg-muted">{t("pageOf", { shown: list.length, total: orgs.data.length })}</span>
            </div>
            {list.length === 0 ? (
              <EmptyState icon={Building2} title={t("noOrgs")} description={t("noOrgsBody")} />
            ) : (
              <ul className="divide-y divide-line">
                {list.map((o) => {
                  const Icon = ORG_ICON[o.type];
                  const members = contacts.data.filter((c) => c.organisation_id === o.id);
                  const wa = members.filter((c) => reachOf(c, "whatsapp") === "in").length;
                  return (
                    <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-2">
                        <Icon aria-hidden className="size-4 text-fg-muted" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <Link to={`/broadcast/organisations/${o.id}`} className="font-medium text-link hover:underline">
                          {o.display_name}
                        </Link>
                        <div className="text-xs text-fg-muted">{[t(`org_${o.type}`), o.region].filter(Boolean).join(" · ")}</div>
                      </div>
                      <div className="flex items-center gap-4 text-sm tabular-nums">
                        <span className="text-fg">{t("contactsCount", { count: o.contact_count })}</span>
                        <span className="text-xs text-fg-muted max-sm:hidden">{t("waOptedIn", { count: wa })}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
      <OrgForm open={creating} org={null} onClose={() => setCreating(false)} />
    </>
  );
}
