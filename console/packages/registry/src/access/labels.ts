import { useT } from "@openkaldera/i18n";
import { accessUiMessages } from "./messages";
import { describeResource, principalId, principalKind } from "./model";

type Key = keyof (typeof accessUiMessages)["en"];

/** Labels for roles, resources and principals in the current language. */
export function useAccessLabels() {
  const t = useT(accessUiMessages);
  const has = (k: string): k is Key => k in accessUiMessages.en;
  return {
    t,
    role: (role: string) => (has(`role_${role}`) ? t(`role_${role}` as Key) : role),
    roleHint: (role: string) => (has(`roleHint_${role}`) ? t(`roleHint_${role}` as Key) : ""),
    resource: (name: string) => {
      const { type, id } = describeResource(name);
      return has(`type_${type}`) ? t(`type_${type}` as Key, { id }) : t("type_other", { id });
    },
    principal: (principal: string, groupNames?: ReadonlyMap<string, string>) => {
      const kind = principalKind(principal);
      if (kind === "everyone") return t("everyone");
      const id = principalId(principal);
      return kind === "group" ? (groupNames?.get(id) ?? id) : id;
    },
  };
}
