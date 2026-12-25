/**
 * The log now: every post drawn as its view of the volcano with its latest observation, its current shift and the
 * way to add an observation, then the last observations from all posts.
 */
import { Link } from "react-router";
import { Clock, Lock, Plus } from "lucide-react";
import { VolcanoMissing } from "@openkaldera/registry";
import { Badge, buttonClass, Card, EmptyState, ErrorState, Loading, PageHeader, useNow } from "@openkaldera/ui";
import { useEntries, usePosts } from "../api/hooks";
import type { Entry, Post } from "../api/schemas";
import { op } from "../shared/paths";
import { usePerms } from "../shared/perms";
import { useVolcano } from "../shared/volcano";
import { fmt, useOT } from "../text";
import { bearingName } from "../visual/geometry";
import { VolcanoView } from "../visual/VolcanoView";
import { EntryRow } from "./EntryRow";

const H = 3_600_000;

export function OverviewPage() {
  const t = useOT();
  const perms = usePerms();
  const now = useNow(60_000);
  const { query, volcano, missing, tz } = useVolcano();
  const posts = usePosts(volcano?.id ?? "");
  const from = new Date(Math.floor((now - 24 * H) / 60_000) * 60_000).toISOString();
  const entries = useEntries({ volcano: volcano?.id, from, limit: 300 }, !!volcano);
  const canWrite = perms.can("obslog.log.write");

  if (query.isPending) return <Loading label={t("loading")} />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const latest = new Map<string, Entry>();
  for (const e of entries.data ?? []) if (!latest.has(e.post_id)) latest.set(e.post_id, e);
  const names = new Map((posts.data ?? []).map((p) => [p.id, p.display_name]));
  const azimuths = new Map((posts.data ?? []).map((p) => [p.id, p.view_azimuth_deg]));
  const active = (posts.data ?? []).filter((p) => p.active);

  return (
    <>
      <PageHeader title={t("logTitle")} description={t("logDescription", { volcano: volcano.display_name })} />
      {posts.isError ? (
        <ErrorState error={posts.error} onRetry={() => posts.refetch()} />
      ) : posts.isPending ? (
        <Loading label={t("loading")} />
      ) : active.length === 0 ? (
        <EmptyState title={t("noPosts")} description={perms.can("obslog.posts.update") ? t("noPostsOwner") : t("noPostsBody")} />
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-4" aria-label={t("postsLabel")}>
          {active.map((p) => (
            <li key={p.id}>
              <PostCard post={p} latest={latest.get(p.id) ?? null} canWrite={canWrite} tz={tz} now={now} />
            </li>
          ))}
        </ul>
      )}
      <section className="mt-6" aria-labelledby="recent-title">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="recent-title" className="text-base font-semibold text-fg">
            {t("recentTitle")}
          </h2>
          <Link to={op(`log?volcano=${encodeURIComponent(volcano.id)}`)} className="text-sm font-medium text-link hover:underline">
            {t("allShifts")}
          </Link>
        </div>
        <Card>
          {entries.isError ? (
            <ErrorState error={entries.error} onRetry={() => entries.refetch()} />
          ) : entries.isPending ? (
            <Loading label={t("loading")} />
          ) : (entries.data ?? []).length === 0 ? (
            <EmptyState title={t("noRecent")} description={t("noRecentBody")} />
          ) : (
            <ul className="divide-y divide-line">
              {(entries.data ?? []).slice(0, 15).map((e) => (
                <li key={e.id}>
                  <EntryRow entry={e} postName={names.get(e.post_id) ?? e.post_id} azimuth={azimuths.get(e.post_id)} tz={tz} canWrite={canWrite} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>
    </>
  );
}

function PostCard({ post, latest, canWrite, tz, now }: { post: Post; latest: Entry | null; canWrite: boolean; tz: string; now: number }) {
  const t = useOT();
  const sh = post.current_shift;
  const stale = latest ? now - Date.parse(latest.observed_at) > 3 * H : true;
  return (
    <Card className="flex h-full flex-col">
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 pt-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-fg">{post.display_name}</h2>
          <p className="text-xs text-fg-muted">
            {post.distance_km !== null ? t("postWhere", { km: fmt.num(post.distance_km, 1), dir: t(`dir${bearingName(post.view_azimuth_deg + 180)}`) }) : t("postNoPlace")}
          </p>
        </div>
        {post.sample && <Badge tone="info">{t("sampleBadge")}</Badge>}
      </div>
      <div className="px-2">
        <VolcanoView postName={post.display_name} azimuth={post.view_azimuth_deg} view={latest} height={220} />
      </div>
      <div className="mt-auto flex flex-col gap-2 border-t border-line px-4 py-3">
        <p className={`flex items-center gap-1.5 text-xs ${stale ? "text-warn" : "text-fg-muted"}`}>
          <Clock aria-hidden className="size-3.5" />
          {latest ? t("lastEntry", { ago: fmt.ago(latest.observed_at), time: fmt.time(latest.observed_at, tz) }) : t("noEntryYet")}
        </p>
        {sh && (
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
            {sh.status === "signed" && <Lock aria-hidden className="size-3.5" />}
            {t("shiftLine", { from: fmt.time(sh.start, tz), to: fmt.time(sh.end, tz), count: sh.entry_count })}
            <span>·</span>
            <span className="font-medium text-fg">{t(sh.status === "signed" ? "shiftSigned" : "shiftOpen")}</span>
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {canWrite && sh?.status !== "signed" && (
            <Link to={op(`log/new?post=${encodeURIComponent(post.id)}`)} className={buttonClass("primary")}>
              <Plus aria-hidden className="size-4" />
              {t("addObservation")}
            </Link>
          )}
          {sh && sh.entry_count > 0 && (
            <Link to={op(`shifts/${encodeURIComponent(sh.id)}`)} className={buttonClass("secondary")}>
              {t("openShift")}
            </Link>
          )}
        </div>
      </div>
    </Card>
  );
}
