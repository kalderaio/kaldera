import { useT } from "@openkaldera/app-sdk";
import { Badge, StatusBadge } from "@openkaldera/ui";
import { stationsMessages } from "./messages";
import type { Key } from "./text";

const KIND_KEY = (kind: string) => `kind_${kind.replace(/-/g, "_")}` as Key;

export function flagKind(t: (k: Key) => string, kind: string): string {
  const k = KIND_KEY(kind);
  const text = t(k);
  return text.endsWith(k) ? kind : text;
}

/** Severity with the shared encoding: fault and warning use the state colours, information never looks like a problem. */
export function SeverityBadge({ severity }: { severity: string }) {
  const t = useT(stationsMessages);
  if (severity === "fault") return <StatusBadge status="stopped">{t("sev_fault")}</StatusBadge>;
  if (severity === "warning") return <StatusBadge status="late">{t("sev_warning")}</StatusBadge>;
  return <Badge tone="info">{t("sev_info")}</Badge>;
}
