import type { Organisation, SegmentRules } from "../api/schemas";
import { useGroups } from "../api/hooks";
import { useBT } from "../text";

/** A segment's rules as one sentence: "Region: Village 1 or Village 3 · Language: English". */
export function useRuleText(orgs: Organisation[]) {
  const t = useBT();
  const groups = useGroups();
  return (r: SegmentRules) => {
    const or = (xs: string[]) => xs.join(t("orJoin"));
    const parts: string[] = [];
    if (r.regions.length) parts.push(t("ruleTextRegion", { values: or(r.regions) }));
    if (r.org_types.length) parts.push(t("ruleTextOrgType", { values: or(r.org_types.map((x) => t(`org_${x}`))) }));
    if (r.organisations.length) parts.push(t("ruleTextOrg", { values: or(r.organisations.map((id) => orgs.find((o) => o.id === id)?.display_name ?? id)) }));
    if (r.groups.length) parts.push(t("ruleTextGroup", { values: or(r.groups.map((id) => groups.data?.find((g) => g.id === id)?.display_name ?? id)) }));
    if (r.languages.length) parts.push(t("ruleTextLanguage", { values: or(r.languages.map((l) => t(`lang_${l}`))) }));
    if (r.has_channel.length) parts.push(t("ruleTextChannel", { values: r.has_channel.map((c) => t(`ch_${c}`)).join(t("andJoin")) }));
    return parts.join(" · ");
  };
}
