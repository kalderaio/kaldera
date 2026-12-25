import { useState } from "react";
import { Link } from "react-router";
import { Filter, ListPlus, Users } from "lucide-react";
import { Badge, Button, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { useGroups, useOrganisations } from "../api/hooks";
import type { Group, Organisation } from "../api/schemas";
import { usePerms } from "../shared/perms";
import { GROUP_HEX } from "../shared/ui";
import { fmt, useBT } from "../text";
import { GroupForm } from "./GroupForm";
import { useRuleText } from "./ruleText";

export function GroupsPage() {
  const t = useBT();
  const perms = usePerms();
  const groups = useGroups();
  const orgs = useOrganisations();
  const [creating, setCreating] = useState<null | "static" | "dynamic">(null);
  const failed = [groups, orgs].find((x) => x.isError);
  const max = Math.max(1, ...(groups.data ?? []).map((g) => g.member_count));
  return (
    <>
      <PageHeader
        title={t("groupsTitle")}
        description={t("groupsDescription")}
        actions={
          perms.can("broadcast.contacts.update") && (
            <>
              <Button onClick={() => setCreating("dynamic")}>
                <Filter aria-hidden className="size-4" />
                {t("newSegment")}
              </Button>
              <Button variant="primary" onClick={() => setCreating("static")}>
                <ListPlus aria-hidden className="size-4" />
                {t("newGroup")}
              </Button>
            </>
          )
        }
      />
      {failed ? (
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      ) : !groups.data || !orgs.data ? (
        <Loading />
      ) : groups.data.length === 0 ? (
        <EmptyState icon={Users} title={t("noGroups")} description={t("noGroupsBody")} headingLevel={2} />
      ) : (
        <div className="flex flex-col gap-8">
          {(["static", "dynamic"] as const).map((kind) => {
            const list = groups.data.filter((g) => g.kind === kind).sort((a, b) => b.member_count - a.member_count);
            return (
              list.length > 0 && (
                <section key={kind} aria-labelledby={`gk-${kind}`}>
                  <div className="mb-3">
                    <h2 id={`gk-${kind}`} className="type-heading text-fg">
                      {t(kind === "static" ? "groupsStatic" : "groupsDynamic")}
                    </h2>
                    <p className="text-sm text-fg-muted">{t(kind === "static" ? "groupExplain" : "segmentExplain")}</p>
                  </div>
                  <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {list.map((g) => (
                      <GroupTile key={g.id} g={g} max={max} orgs={orgs.data} />
                    ))}
                  </ul>
                </section>
              )
            );
          })}
        </div>
      )}
      <GroupForm open={creating !== null} group={null} kind={creating ?? "static"} onClose={() => setCreating(null)} />
    </>
  );
}

function GroupTile({ g, max, orgs }: { g: Group; max: number; orgs: Organisation[] }) {
  const t = useBT();
  const ruleText = useRuleText(orgs);
  return (
    <li className="relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border border-line bg-surface p-4 pt-5 shadow-card">
      <span aria-hidden className="absolute inset-x-0 top-0 h-1.5" style={{ background: GROUP_HEX[g.colour] }} />
      <div className="flex items-start justify-between gap-2">
        <h3 className="type-subheading min-w-0">
          <Link to={`/broadcast/groups/${g.id}`} className="text-link hover:underline">
            {g.display_name}
          </Link>
        </h3>
        <Badge tone={g.kind === "dynamic" ? "info" : "neutral"}>{t(g.kind === "dynamic" ? "kindSegment" : "kindList")}</Badge>
      </div>
      {g.description && <p className="line-clamp-2 text-sm text-fg-muted">{g.description}</p>}
      {g.kind === "dynamic" && g.rules && <p className="text-xs text-fg-muted">{ruleText(g.rules)}</p>}
      <div className="mt-auto flex items-center gap-3">
        <span className="type-figure text-2xl text-fg">{fmt.num(g.member_count)}</span>
        <span className="text-xs text-fg-muted">{t("membersWord", { count: g.member_count })}</span>
        <span aria-hidden className="ms-auto h-1.5 w-24 overflow-hidden rounded-full bg-surface-2">
          <span className="block h-full rounded-full" style={{ width: `${(100 * g.member_count) / max}%`, background: GROUP_HEX[g.colour] }} />
        </span>
      </div>
    </li>
  );
}
