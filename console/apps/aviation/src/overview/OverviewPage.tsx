import { useMemo } from "react";
import { Link } from "react-router";
import { AlarmClock, CheckCircle2, FilePen, MailWarning, Plus, ShieldCheck } from "lucide-react";
import { buttonClass, Card, Container, EmptyState, ErrorState, Loading, PageHeader, StatTile, useNow } from "@openkaldera/ui";
import { useNotices, useObservations, useVolcanoStates } from "../api/hooks";
import { useAlertLevels, useRegistryVolcanoes, type PublicLevel, type RegistryVolcano } from "../api/platform";
import type { Notice, VolcanoState } from "../api/schemas";
import { CodeBlock, CodeChip, LevelBlock } from "../shared/codes";
import { CodeTimeline } from "../shared/CodeTimeline";
import { DeliveryBar } from "../shared/DeliveryBar";
import { usePerms } from "../shared/perms";
import { DueLine } from "../shared/DueLine";
import { PlumeProfile, type Column } from "../shared/PlumeProfile";
import { fmt, useAT } from "../text";
import { ap } from "../shared/paths";

const DAY = 86_400_000;

export function OverviewPage() {
  const t = useAT();
  const perms = usePerms();
  const now = useNow(60_000);
  const vols = useRegistryVolcanoes();
  const states = useVolcanoStates();
  const recent = useNotices({});
  const ids = useMemo(() => (vols.data ?? []).map((v) => v.id), [vols.data]);
  const levels = useAlertLevels(ids);
  const canCompose = perms.can("aviation.notices.create");

  if (vols.isPending || states.isPending) return <Loading label={t("loading")} />;
  const error = vols.error ?? states.error;
  if (error)
    return (
      <>
        <PageHeader title={t("appName")} description={t("overviewDescription")} />
        <ErrorState error={error} onRetry={() => void (vols.refetch(), states.refetch())} />
      </>
    );

  const byId = new Map((states.data ?? []).map((s) => [s.volcano, s]));
  const volcanoes = vols.data ?? [];
  const all = recent.data ?? [];
  const overdue = volcanoes.filter((v) => byId.get(v.id)?.due.state === "overdue").length;
  const soon = volcanoes.filter((v) => byId.get(v.id)?.due.state === "soon").length;
  const pending = all.filter((n) => n.status === "pending_approval").length;
  const failing = all.filter((n) => n.status === "sent" && n.delivery && n.delivery.failed > 0 && now - Date.parse(n.sent_at!) < 7 * DAY).length;

  return (
    <>
      <PageHeader
        title={t("appName")}
        description={t("overviewDescription")}
        actions={
          canCompose && (
            <Link to={ap("compose")} className={buttonClass("primary")}>
              <Plus aria-hidden className="size-4" />
              {t("composeVona")}
            </Link>
          )
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t("tileOverdue")} value={fmt.num(overdue)} tone={overdue ? "bad" : "neutral"} icon={AlarmClock} hint={overdue ? t("tileOverdueHint") : t("tileNothing")} />
        <StatTile label={t("tileSoon")} value={fmt.num(soon)} tone={soon ? "warn" : "neutral"} icon={AlarmClock} hint={t("tileSoonHint")} />
        <StatTile label={t("tilePending")} value={fmt.num(pending)} tone={pending ? "info" : "neutral"} icon={ShieldCheck} hint={t("tilePendingHint")} />
        <StatTile label={t("tileFailing")} value={fmt.num(failing)} tone={failing ? "bad" : "neutral"} icon={MailWarning} hint={t("tileFailingHint")} />
      </div>

      {volcanoes.length === 0 ? (
        <Card>
          <EmptyState title={t("noVolcanoes")} description={t("noVolcanoesBody")} headingLevel={2} />
        </Card>
      ) : (
        <div className="mb-6 grid grid-cols-1 gap-4 xl:grid-cols-2 xl:[&>*:last-child:nth-child(odd)]:col-span-2">
          {volcanoes.map((v, i) => (
            <VolcanoCard key={v.id} volcano={v} state={byId.get(v.id) ?? null} level={levels[i]?.data?.current ?? null} levelError={!!levels[i]?.error} now={now} canCompose={canCompose} />
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[3fr_2fr]">
        <Container title={t("timelineTitle")} description={t("timelineDescription", { days: 120 })}>
          {volcanoes.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("noVolcanoes")}</p>
          ) : (
            <CodeTimeline
              from={now - 120 * DAY}
              to={now}
              linkTo={(id) => ap(`notices/${id}`)}
              lanes={volcanoes.map((v) => ({
                key: v.id,
                label: v.display_name,
                history: byId.get(v.id)?.history ?? [],
                ticks: all.filter((n) => n.volcano === v.id && n.status === "sent").map((n) => ({ at: n.sent_at!, id: n.id, label: t("tickLabel", { number: n.number ?? "", code: t(`code_${n.current_code}`) }), test: !!n.status_indicator })),
              }))}
            />
          )}
        </Container>
        <Container title={t("recentTitle")} actions={<Link to={ap("notices")} className="text-sm font-medium text-link hover:underline">{t("seeAll")}</Link>} flush>
          <RecentList notices={all.slice(0, 6)} />
        </Container>
      </div>
    </>
  );
}

function VolcanoCard({ volcano: v, state, level, levelError, now, canCompose }: { volcano: RegistryVolcano; state: VolcanoState | null; level: { level: PublicLevel; since: string } | null; levelError: boolean; now: number; canCompose: boolean }) {
  const t = useAT();
  const last = state?.last_notice ?? null;
  const levelChanged = !!(level && last && Date.parse(level.since) > Date.parse(last.sent_at));
  const open = state?.open ?? null;
  const obs = useObservations({ volcano: v.id, from: new Date(Math.floor(now / 3_600_000) * 3_600_000 - DAY).toISOString() });
  const seen = (obs.data ?? []).find((o) => o.height_m !== null);
  const observed = seen ? { topM: seen.height_ref === "abv_source" ? seen.height_m! + (v.elevation_m ?? 0) : seen.height_m!, label: t("plumeObservedMark", { ago: fmt.ago(seen.observed_at) }) } : null;
  const ref = last?.cloud_ref === "abv_source" ? (v.elevation_m ?? 0) : 0;
  const column: Column = last?.cloud_height_m != null ? { kind: "height", topM: last.cloud_height_m + ref, above: false, movement: last.movement } : { kind: last && last.movement !== "no_cloud" ? "unknown" : "none", topM: null, above: false, movement: last?.movement ?? "no_cloud" };
  return (
    <Card>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="type-subheading text-fg">{v.display_name}</h2>
          <p className="text-xs text-fg-muted">{[v.gvp_number && t("volcanoNumber", { number: v.gvp_number }), v.elevation_m !== null && t("summitM", { m: fmt.num(v.elevation_m) }), v.country].filter(Boolean).join(" · ")}</p>
        </div>
        {canCompose &&
          (open ? (
            <Link to={ap(open.status === "draft" ? `compose/${open.id}` : `notices/${open.id}`)} className="text-sm font-medium text-link hover:underline">
              {open.status === "draft" ? t("continueDraft") : t("reviewPending")}
            </Link>
          ) : (
            <Link to={ap(`compose?volcano=${encodeURIComponent(v.id)}`)} className="inline-flex items-center gap-1 text-sm font-medium text-link hover:underline">
              <FilePen aria-hidden className="size-4" />
              {t("composeFor")}
            </Link>
          ))}
      </header>
      <div className="@container">
        <div className="grid grid-cols-1 items-start gap-4 p-4 @4xl:grid-cols-2">
          <PlumeProfile summitM={v.elevation_m} code={state?.colour_code ?? "unassigned"} column={column} observed={observed} height={210} caption={last ? t("plumeLastNotice", { number: last.number }) : t("plumeNoNotice")} />
          <div className="flex min-w-0 flex-col gap-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <CodeBlock code={state?.colour_code ?? "unassigned"} caption={t("aviationCode")} />
              <LevelBlock level={level?.level ?? null} caption={t("publicLevel")} empty={levelError ? t("levelUnavailable") : t("levelNone")} />
            </div>
            <CodeTimeline compact from={now - 120 * DAY} to={now} lanes={[{ key: v.id, label: v.display_name, history: state?.history ?? [] }]} />
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-xs text-fg-muted">{t("latestVona")}</dt>
                <dd className="text-fg">
                  {last ? (
                    <Link to={ap(`notices/${last.id}`)} className="font-medium text-link hover:underline">
                      {t("latestLine", { number: last.number, ago: fmt.ago(last.sent_at) })}
                    </Link>
                  ) : (
                    t("noVonaYet")
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-fg-muted">{t("nextNotice")}</dt>
                <dd>
                  <DueLine due={state?.due ?? { state: "none", due_at: null, reason: null }} code={state?.colour_code ?? "unassigned"} />
                </dd>
              </div>
            </dl>
            {levelChanged && (
              <p className="flex items-start gap-2 rounded-md bg-warn-soft px-3 py-2 text-sm text-fg">
                <AlarmClock aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
                {t("levelChangedSince", { level: t(`level_${level!.level}`) })}
              </p>
            )}
            {open?.status === "pending_approval" && (
              <p className="flex items-center gap-2 text-sm text-fg-muted">
                <CheckCircle2 aria-hidden className="size-4 text-info" />
                {t("awaitingApproval")}
              </p>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}

function RecentList({ notices }: { notices: Notice[] }) {
  const t = useAT();
  if (notices.length === 0) return <EmptyState title={t("noNotices")} description={t("noNoticesBody")} />;
  return (
    <ul className="divide-y divide-line">
      {notices.map((n) => (
        <li key={n.id}>
          <Link to={ap(n.status === "draft" ? `compose/${n.id}` : `notices/${n.id}`)} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
            <CodeChip code={n.current_code} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-fg">
                {n.volcano_name || n.volcano} {n.number ? `· ${n.number}` : ""}
                {n.status_indicator ? ` · ${n.status_indicator}` : ""}
              </span>
              <span className="block text-xs text-fg-muted">
                {t(`status_${n.status}`)} · {fmt.ago(n.sent_at ?? n.updated_at)}
              </span>
            </span>
            {n.delivery && (
              <span className="w-28">
                <DeliveryBar totals={n.delivery} />
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
