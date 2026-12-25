import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { z } from "zod";
import { CalendarClock, Wrench } from "lucide-react";
import { defineMessages, formatDateTime, useT } from "@openkaldera/i18n";
import { apiFetch, usePlatformPermissions } from "@openkaldera/sdk";
import { Badge, Container, type Tone } from "@openkaldera/ui";

const PLANNER = "/api/planner/v1";

const scheduleSchema = z.object({
  id: z.string(),
  title: z.string(),
  station: z.string().nullish().transform((v) => v ?? ""),
  asset_id: z.string().nullish().transform((v) => v ?? ""),
  state: z.enum(["overdue", "due_soon", "ok", "never"]),
  next_due: z.string().nullish().transform((v) => v || null),
  last_done: z.string().nullish().transform((v) => v || null),
  log: z.array(z.object({ by: z.string() }).passthrough()).nullish().transform((v) => v ?? []),
});
const taskSchema = z.object({ id: z.string(), title: z.string(), status: z.string(), due: z.string().nullish().transform((v) => v || null) });

const messages = defineMessages("registry.maintenance", {
  en: {
    title: "Maintenance",
    description: "Recurring work from the Planner.",
    openPlanner: "Open in Planner",
    nextDue: "Next due",
    lastDone: "Last done",
    openTasks: "Open tasks",
    none: "No maintenance is planned here.",
    never: "Never",
    state_overdue: "Overdue",
    state_due_soon: "Due soon",
    state_ok: "Up to date",
    state_never: "Never done",
    unavailable: "The Planner cannot be reached.",
  },
  id: {
    title: "Pemeliharaan",
    description: "Pekerjaan berkala dari Perencana.",
    openPlanner: "Buka di Perencana",
    nextDue: "Jatuh tempo berikutnya",
    lastDone: "Terakhir dikerjakan",
    openTasks: "Tugas terbuka",
    none: "Belum ada pemeliharaan yang direncanakan di sini.",
    never: "Belum pernah",
    state_overdue: "Terlambat",
    state_due_soon: "Segera jatuh tempo",
    state_ok: "Terkini",
    state_never: "Belum pernah",
    unavailable: "Perencana tidak dapat dihubungi.",
  },
});

const TONE: Record<z.infer<typeof scheduleSchema>["state"], Tone> = { overdue: "bad", due_soon: "warn", ok: "ok", never: "neutral" };
const RANK = { overdue: 0, never: 1, due_soon: 2, ok: 3 } as const;

/**
 * What the Planner keeps for a station, place or piece of equipment: its maintenance schedules (next due, last done)
 * and the open tasks about it, linking into the Planner. Shown only to those who may read the Planner's maintenance.
 */
export function MaintenancePanel({ station, site, asset }: { station?: string; site?: string; asset?: string }) {
  const t = useT(messages);
  const perms = usePlatformPermissions(["planner.maintenance.list", "planner.tasks.list"]);
  const allowed = perms.can("planner.maintenance.list");
  const q = new URLSearchParams();
  if (asset) q.set("asset", asset);
  else if (site) q.set("site", site);
  else if (station) q.set("station", station);
  const schedules = useQuery({
    queryKey: ["planner", "maintenance", "panel", q.toString()],
    queryFn: () => apiFetch(`${PLANNER}/maintenance?${q}`, z.object({ schedules: z.array(scheduleSchema) })).then((r) => r.schedules),
    enabled: allowed && q.size > 0,
    staleTime: 30_000,
  });
  const tq = new URLSearchParams(q);
  for (const s of ["todo", "in_progress", "blocked"]) tq.append("status", s);
  const tasks = useQuery({
    queryKey: ["planner", "tasks", "panel", tq.toString()],
    queryFn: () => apiFetch(`${PLANNER}/tasks?${tq}`, z.object({ tasks: z.array(taskSchema) })).then((r) => r.tasks),
    enabled: allowed && perms.can("planner.tasks.list") && q.size > 0,
    staleTime: 30_000,
  });
  if (!allowed || q.size === 0) return null;
  const list = [...(schedules.data ?? [])].sort((a, b) => RANK[a.state] - RANK[b.state] || (a.next_due ?? "").localeCompare(b.next_due ?? ""));
  const next = list.map((s) => s.next_due).filter((d): d is string => !!d).sort()[0];
  const last = list.map((s) => s.last_done).filter((d): d is string => !!d).sort().at(-1);
  const open = tasks.data ?? [];
  const day = (d: string) => formatDateTime(new Date(`${d}T00:00:00`), { day: "numeric", month: "short", year: "numeric" });
  return (
    <Container
      title={t("title")}
      description={t("description")}
      actions={
        <Link to={`/planner/maintenance${station ? `?station=${encodeURIComponent(station)}` : ""}`} className="text-sm font-medium text-link hover:underline">
          {t("openPlanner")}
        </Link>
      }
    >
      {schedules.isError ? (
        <p className="text-sm text-fg-muted">{t("unavailable")}</p>
      ) : schedules.isPending ? (
        <p className="text-sm text-fg-muted">…</p>
      ) : list.length === 0 && open.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("none")}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-3 gap-3 text-sm">
            <div>
              <dt className="text-xs text-fg-muted">{t("nextDue")}</dt>
              <dd className="font-medium tabular-nums text-fg">{next ? day(next) : "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-fg-muted">{t("lastDone")}</dt>
              <dd className="font-medium tabular-nums text-fg">{last ? day(last) : t("never")}</dd>
            </div>
            <div>
              <dt className="text-xs text-fg-muted">{t("openTasks")}</dt>
              <dd className="font-medium tabular-nums text-fg">{open.length}</dd>
            </div>
          </dl>
          {list.length > 0 && (
            <ul className="flex flex-col divide-y divide-line">
              {list.map((s) => (
                <li key={s.id} className="flex items-center gap-2 py-1.5 text-sm">
                  <Wrench aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
                  <Link to={`/planner/maintenance/${encodeURIComponent(s.id)}`} className="min-w-0 flex-1 truncate text-link hover:underline">{s.title}</Link>
                  <Badge tone={TONE[s.state]}>{t(`state_${s.state}`)}</Badge>
                </li>
              ))}
            </ul>
          )}
          {open.length > 0 && (
            <ul className="flex flex-col gap-1">
              {open.slice(0, 5).map((x) => (
                <li key={x.id} className="flex items-center gap-2 text-sm">
                  <CalendarClock aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
                  <Link to={`/planner/tasks/${encodeURIComponent(x.id)}`} className="min-w-0 flex-1 truncate text-link hover:underline">{x.title}</Link>
                  {x.due && <span className="shrink-0 text-xs tabular-nums text-fg-muted">{day(x.due)}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Container>
  );
}
