import { useState } from "react";
import { Link } from "react-router";
import { clsx } from "clsx";
import { Filter, ListPlus, Users } from "lucide-react";
import { Button, Container, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { useGroups, useOrganisations } from "../api/hooks";
import type { Group, Organisation } from "../api/schemas";
import { CELL, HEAD } from "../shared/list";
import { usePerms } from "../shared/perms";
import { GROUP_HEX, GroupDot } from "../shared/ui";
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
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
          {(["static", "dynamic"] as const).map((kind) => {
            const list = groups.data.filter((g) => g.kind === kind).sort((a, b) => b.member_count - a.member_count);
            const title = t(kind === "static" ? "groupsStatic" : "groupsDynamic");
            return (
              list.length > 0 && (
                <Container key={kind} title={title} description={t(kind === "static" ? "groupExplain" : "segmentExplain")} flush>
                  <table aria-label={title} className="w-full border-collapse text-sm">
                    <thead>
                      <tr>
                        <th scope="col" className={HEAD}>{t("fGroupName")}</th>
                        <th scope="col" className={clsx(HEAD, "w-44")}>{t("colMembers")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((g) => (
                        <GroupRow key={g.id} g={g} max={max} orgs={orgs.data} />
                      ))}
                    </tbody>
                  </table>
                </Container>
              )
            );
          })}
        </div>
      )}
      <GroupForm open={creating !== null} group={null} kind={creating ?? "static"} onClose={() => setCreating(null)} />
    </>
  );
}

function GroupRow({ g, max, orgs }: { g: Group; max: number; orgs: Organisation[] }) {
  const ruleText = useRuleText(orgs);
  const about = [g.description, g.kind === "dynamic" && g.rules ? ruleText(g.rules) : ""].filter(Boolean);
  return (
    <tr className="hover:bg-surface-2/60">
      <th scope="row" className={CELL}>
        <div className="flex items-baseline gap-2.5">
          <GroupDot colour={g.colour} />
          <div className="min-w-0">
            <Link to={`/broadcast/groups/${g.id}`} className="font-medium text-link hover:underline">
              {g.display_name}
            </Link>
            {about.map((x) => (
              <p key={x} className="text-xs text-fg-muted">{x}</p>
            ))}
          </div>
        </div>
      </th>
      <td className={CELL}>
        <div className="flex items-center gap-3">
          <span className="w-8 text-end font-semibold tabular-nums text-fg">{fmt.num(g.member_count)}</span>
          <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
            <span className="block h-full rounded-full" style={{ width: `${(100 * g.member_count) / max}%`, background: GROUP_HEX[g.colour] }} />
          </span>
        </div>
      </td>
    </tr>
  );
}
