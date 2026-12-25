import { Link } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { useVolcanoList } from "@openkaldera/registry";
import { Alert, buttonClass } from "@openkaldera/ui";
import { settingsMessages } from "../messages";

/** On the console home while the installation has no volcano, for whoever may add one. */
export function SetupInvite() {
  const t = useT(settingsMessages);
  const perms = usePlatformPermissions(["registry.volcanoes.create"]);
  const { volcanoes } = useVolcanoList();
  if (!volcanoes || volcanoes.length > 0 || !perms.can("registry.volcanoes.create")) return null;
  return (
    <Alert type="info" announce={false} header={t("setupInvite")} action={<Link to="/settings/setup" className={buttonClass("primary", "sm")}>{t("setupStart")}</Link>}>
      {t("setupInviteBody")}
    </Alert>
  );
}
