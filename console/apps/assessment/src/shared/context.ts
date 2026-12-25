/** The volcano the pages show (?volcano=, else the first), and who the user is and may do. */
import { useSearchParams } from "react-router";
import { useCurrentApp, useShell } from "@kalderaio/app-sdk";
import { resourceName, usePermissions } from "@kalderaio/sdk";
import { useVolcanoes } from "../api/assessments";
import { ASSESSMENT_PERMISSIONS, rightsOf } from "./format";

export function useVolcano() {
  const [params] = useSearchParams();
  const q = useVolcanoes();
  const volcano = q.data?.find((v) => v.id === params.get("volcano")) ?? q.data?.[0] ?? null;
  return { query: q, volcano, tz: volcano?.timezone ?? "UTC" };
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
