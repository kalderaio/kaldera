import { formatRelative } from "@openkaldera/i18n";
import { StatusGlyph, type Freshness } from "@openkaldera/ui";
import type { Live } from "../model";
import { useAcquisitionT } from "../text";

export const neverSeen = (iso: string) => !iso || iso.startsWith("0001-");

/** "ST01 online · agent 0.1.0 · seen 2 minutes ago", from the station's last heartbeat. */
export function StationLine({ code, live }: { code: string; live: Live }) {
  const t = useAcquisitionT();
  if (!live.stations) return <p className="text-xs text-fg-muted">{t("stationNoAccess", { code })}</p>;
  const st = live.stations.get(code);
  const status: Freshness = !st || st.status !== "online" ? "stopped" : st.components.some((c) => !c.ok) ? "late" : "ok";
  const parts = [st ? t(`station_${st.status}`, { code }) : t("stationNotReporting", { code })];
  if (st?.agent_version) parts.push(t("agentVersion", { version: st.agent_version }));
  if (st && !neverSeen(st.last_seen)) parts.push(t("seenAgo", { ago: formatRelative(st.last_seen, live.now) }));
  const bad = st?.components.filter((c) => !c.ok) ?? [];
  if (bad.length) parts.push(t("componentsFailing", { names: bad.map((c) => c.name).join(", ") }));
  return (
    <p className="flex items-center gap-1.5 text-xs text-fg-muted">
      <StatusGlyph status={status} />
      <span className="min-w-0">{parts.join(" · ")}</span>
    </p>
  );
}
