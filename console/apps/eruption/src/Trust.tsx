import { Avatar, useAvatarVersions, useLiveFeeds } from "@openkaldera/sdk";
import { shortDuration } from "@openkaldera/ui";
import type { PartState, Rota } from "./api";
import { feedsAt } from "./Camera";
import { sending, type Station } from "./model";
import { useET, type Clock } from "./shared";

const NAMED = 3;

/** Whether the rest of the page can be believed: silence from a dead station looks like a quiet volcano. */
export function Trust({ stations, healthState, sites, rota, rotaState, nameOf, clock }: { stations: Station[]; healthState: PartState; sites: Set<string> | null; rota: Rota | undefined; rotaState: PartState; nameOf: (email: string) => string; clock: Clock }) {
  const t = useET();
  const live = useLiveFeeds();
  const feeds = feedsAt(live.data?.feeds ?? [], sites);
  const silent = stations.filter((s) => !sending(s));
  const names = silent.slice(0, NAMED).map((s) => s.code).join(", ");
  const newest = Math.min(...stations.map((s) => s.state?.age ?? Infinity));
  const relayDown = feeds.length > 0 && feeds.every((f) => !f.state);
  const duty = (rota?.teams ?? []).map((x) => x.on_duty).filter((d) => d.primary);
  const people = [...new Set(duty.flatMap((d) => [d.primary, d.secondary]).filter(Boolean))];
  const versions = useAvatarVersions(people);
  const until = duty.map((d) => d.until).sort()[0];
  return (
    <section aria-labelledby="trust" className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 rounded-xl border border-line bg-surface px-4 py-2 text-sm text-fg">
      <h2 id="trust" className="font-semibold">{t("trust")}</h2>
      {healthState === "down" || healthState === "forbidden" ? (
        <span className="font-medium text-warn">{t("trustUnknown")}</span>
      ) : healthState === "loading" ? (
        <span className="text-fg-muted">{t("loading")}</span>
      ) : stations.length === 0 ? (
        <span className="font-medium text-warn">{t("trustNoStations")}</span>
      ) : (
        <span className={silent.length ? "font-medium text-bad" : "text-ok"}>
          {t("trustStations", { sending: stations.length - silent.length, total: stations.length })}
          {silent.length > 0 && `, ${t("trustSilent", { names: silent.length > NAMED ? t("trustSilentMore", { names, count: silent.length - NAMED }) : names })}`}
        </span>
      )}
      {Number.isFinite(newest) && <span className="tabular-nums">{t("trustNewest", { time: shortDuration(newest) })}</span>}
      {feeds.length > 0 && <span className={relayDown ? "font-medium text-warn" : ""}>{relayDown ? t("trustRelay") : t("trustCameras", { live: feeds.filter((f) => f.state?.ready).length, total: feeds.length })}</span>}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:ms-auto">
        <span className="font-semibold">{until ? t("onDuty", { time: clock(until) }) : rotaState === "loading" ? t("loading") : t(rotaState === "ok" ? "onDutyNone" : "onDutyUnknown")}</span>
        {people.map((p) => (
          <span key={p} className="inline-flex items-center gap-1.5">
            <Avatar email={p} version={versions.get(p.toLowerCase()) ?? null} size={22} />
            {nameOf(p)}
          </span>
        ))}
      </span>
    </section>
  );
}
