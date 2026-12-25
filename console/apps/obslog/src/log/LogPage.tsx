/**
 * The shifts of the last days as a grid: a row per post, a cell per shift, filled by how many observations it holds
 * and marked when signed. Below, the same shifts as a list.
 */
import { Link } from "react-router";
import { Lock } from "lucide-react";
import { VolcanoMissing } from "@openkaldera/registry";
import { Badge, Card, EmptyState, ErrorState, Loading, PageHeader, useNow } from "@openkaldera/ui";
import { usePosts, useShifts } from "../api/hooks";
import type { Shift } from "../api/schemas";
import { op } from "../shared/paths";
import { useVolcano } from "../shared/volcano";
import { fmt, useOT } from "../text";

const DAY = 86_400_000;
const DAYS = 7;

export function LogPage() {
  const t = useOT();
  const now = useNow(60_000);
  const { query, volcano, missing, tz } = useVolcano();
  const posts = usePosts(volcano?.id ?? "");
  const from = new Date(Math.floor((now - DAYS * DAY) / 3_600_000) * 3_600_000).toISOString();
  const shifts = useShifts({ volcano: volcano?.id, from, limit: 500 });

  if (query.isPending) return <Loading label={t("loading")} />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const list = (shifts.data ?? []).filter((s) => s.volcano === volcano.id || !s.volcano);
  const names = new Map((posts.data ?? []).map((p) => [p.id, p.display_name]));
  const rows = [...new Set([...(posts.data ?? []).filter((p) => p.active).map((p) => p.id), ...list.map((s) => s.post_id)])];

  return (
    <>
      <PageHeader title={t("shiftsTitle")} description={t("shiftsDescription", { volcano: volcano.display_name })} />
      {shifts.isError ? (
        <ErrorState error={shifts.error} onRetry={() => shifts.refetch()} />
      ) : shifts.isPending ? (
        <Loading label={t("loading")} />
      ) : list.length === 0 ? (
        <EmptyState title={t("noShifts")} description={t("noShiftsBody")} />
      ) : (
        <>
          <Card className="mb-4 p-4">
            <h2 className="mb-1 text-sm font-semibold text-fg">{t("shiftGridTitle", { days: DAYS })}</h2>
            <p className="mb-3 text-xs text-fg-muted">{t("shiftGridHint")}</p>
            <ShiftGrid rows={rows} names={names} shifts={list} from={Date.parse(from)} to={now} tz={tz} />
          </Card>
          <Card>
            <ul className="divide-y divide-line">
              {list.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                  <Link to={op(`shifts/${encodeURIComponent(s.id)}`)} className="min-w-0 font-semibold text-link hover:underline">
                    {names.get(s.post_id) ?? s.post_id}
                  </Link>
                  <span className="text-sm text-fg">
                    {fmt.date(s.start, tz)} · {fmt.time(s.start, tz)}–{fmt.time(s.end, tz)}
                  </span>
                  <span className="text-sm text-fg-muted">{t("entryCount", { count: s.entry_count })}</span>
                  {s.observers.length > 0 && <span className="truncate text-xs text-fg-muted">{s.observers.join(", ")}</span>}
                  <span className="ms-auto">
                    {s.status === "signed" ? (
                      <Badge tone="ok">
                        <Lock aria-hidden className="size-3" />
                        {t("shiftSignedBy", { who: s.signed_by })}
                      </Badge>
                    ) : (
                      <Badge tone={Date.parse(s.end) < now ? "warn" : "info"}>{t(Date.parse(s.end) < now ? "shiftUnsigned" : "shiftOpen")}</Badge>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </>
  );
}

function ShiftGrid({ rows, names, shifts, from, to, tz }: { rows: string[]; names: Map<string, string>; shifts: Shift[]; from: number; to: number; tz: string }) {
  const t = useOT();
  const span = to - from;
  const most = Math.max(1, ...shifts.map((s) => s.entry_count));
  const days = Array.from({ length: DAYS + 1 }, (_, i) => to - (DAYS - i) * DAY).filter((d) => d >= from);
  return (
    <div className="flex flex-col gap-2">
      {rows.map((post) => (
        <div key={post} className="grid grid-cols-[minmax(0,7rem)_1fr] items-center gap-2 sm:grid-cols-[minmax(0,12rem)_1fr]">
          <span className="truncate text-xs font-medium text-fg">{names.get(post) ?? post}</span>
          <div className="relative h-8 rounded bg-surface-2">
            {shifts
              .filter((s) => s.post_id === post)
              .map((s) => {
                const a = Math.max(from, Date.parse(s.start));
                const b = Math.min(to, Date.parse(s.end));
                if (b <= a) return null;
                const signed = s.status === "signed";
                const label = t("shiftCell", { post: names.get(post) ?? post, from: fmt.dateTime(s.start, tz), count: s.entry_count, status: t(signed ? "shiftSigned" : "shiftOpen") });
                return (
                  <Link
                    key={s.id}
                    to={op(`shifts/${encodeURIComponent(s.id)}`)}
                    aria-label={label}
                    title={label}
                    className="absolute inset-y-0.5 rounded-sm border focus-visible:outline-2 focus-visible:outline-accent"
                    style={{
                      left: `${((a - from) / span) * 100}%`,
                      width: `max(4px, calc(${((b - a) / span) * 100}% - 2px))`,
                      background: `color-mix(in srgb, var(--c-accent) ${20 + (s.entry_count / most) * 70}%, transparent)`,
                      borderColor: signed ? "var(--c-fg)" : "transparent",
                    }}
                  />
                );
              })}
          </div>
        </div>
      ))}
      <div className="grid grid-cols-[minmax(0,7rem)_1fr] gap-2 sm:grid-cols-[minmax(0,12rem)_1fr]">
        <span />
        <div className="relative h-4 text-xs text-fg-muted">
          {days.slice(0, -1).map((d) => (
            <span key={d} className="absolute -translate-x-1/2 whitespace-nowrap max-sm:[&:nth-child(even)]:hidden" style={{ left: `${((d - from) / span) * 100}%` }}>
              {fmt.date(d, tz).replace(/,? \d{4}$/, "")}
            </span>
          ))}
        </div>
      </div>
      <p className="flex flex-wrap items-center gap-3 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1">
          <span aria-hidden className="inline-block h-3 w-5 rounded-sm border border-fg" style={{ background: "color-mix(in srgb, var(--c-accent) 55%, transparent)" }} />
          {t("legendSigned")}
        </span>
        <span className="inline-flex items-center gap-1">
          <span aria-hidden className="inline-block h-3 w-5 rounded-sm" style={{ background: "color-mix(in srgb, var(--c-accent) 55%, transparent)" }} />
          {t("legendOpen")}
        </span>
        <span>{t("legendShade")}</span>
      </p>
    </div>
  );
}
