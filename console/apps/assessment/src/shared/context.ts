/** The volcano the pages show (chosen in the top bar), and who the user is and may do. */
import { useChosenVolcano } from "@openkaldera/registry";
import { useCurrentApp, useShell } from "@openkaldera/app-sdk";
import { resourceName, usePermissions } from "@openkaldera/sdk";
import { useVolcanoes } from "../api/assessments";
import { ASSESSMENT_PERMISSIONS, rightsOf } from "./format";

export function useVolcano() {
  const q = useVolcanoes();
  const chosen = useChosenVolcano(q.data);
  return { query: q, ...chosen, tz: chosen.volcano?.timezone ?? "UTC" };
}

export function useRights() {
  const user = useShell().user;
  const perms = usePermissions(resourceName("catalogue", "main"), ASSESSMENT_PERMISSIONS);
  return { subject: user?.subject ?? "", pending: perms.pending, ...rightsOf((p) => perms.can(p)) };
}

/** An absolute path inside the app ("/assessment/reports/…"), whatever page links from where. */
export function useAppPath(): (p: string) => string {
  const base = useCurrentApp()?.basePath ?? "/assessment";
  return (p: string) => (p ? `${base}/${p}` : base);
}
