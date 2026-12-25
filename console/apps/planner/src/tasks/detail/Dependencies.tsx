import { Link } from "react-router";
import { X } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { Container, IconButton, Select } from "@kalderaio/ui";
import { usePatchTask } from "../../api/client";
import type { Task } from "../../api/schemas";
import { StatusPill } from "../../shared/bits";
import { usePT } from "../../shared/text";

/** What this task waits for, and what waits for it. */
export function Dependencies({ task, all, canEdit }: { task: Task; all: Task[]; canEdit: boolean }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const patch = usePatchTask();
  const byId = new Map(all.map((x) => [x.id, x]));
  const waitsFor = task.depends_on.map((d) => byId.get(d)).filter((x): x is Task => !!x);
  const blocks = all.filter((x) => x.depends_on.includes(task.id));
  // Candidates: same plan first, never itself, its subtasks or what already depends on it.
  const candidates = all
    .filter((x) => x.id !== task.id && x.parent_id !== task.id && !task.depends_on.includes(x.id) && !blocks.some((b) => b.id === x.id) && x.status !== "done")
    .sort((a, b) => Number(b.plan_id === task.plan_id && !!task.plan_id) - Number(a.plan_id === task.plan_id && !!task.plan_id) || a.title.localeCompare(b.title));
  if (!canEdit && waitsFor.length === 0 && blocks.length === 0) return null;
  const row = (x: Task, remove?: () => void) => (
    <li key={x.id} className="flex items-center gap-3 py-1.5">
      <StatusPill status={x.status} compact />
      <Link to={`${base}/tasks/${encodeURIComponent(x.id)}`} className="min-w-0 flex-1 truncate text-sm text-fg hover:underline">
        {x.title}
      </Link>
      {remove && <IconButton variant="ghost" size="sm" icon={X} label={t("removeDependency", { title: x.title })} onClick={remove} />}
    </li>
  );
  return (
    <Container title={t("dependencies")} description={t("dependenciesHint")}>
      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <h3 className="type-eyebrow mb-1">{t("waitsFor")}</h3>
          {waitsFor.length ? <ul>{waitsFor.map((x) => row(x, canEdit ? () => patch.mutate({ id: task.id, patch: { depends_on: task.depends_on.filter((d) => d !== x.id) } }) : undefined))}</ul> : <p className="py-1.5 text-sm text-fg-subtle">{t("nothing")}</p>}
          {canEdit && (
            <Select
              aria-label={t("addDependency")}
              value=""
              placeholder={t("addDependency")}
              options={candidates.map((x) => ({ value: x.id, label: x.title }))}
              onChange={(e) => e.target.value && patch.mutate({ id: task.id, patch: { depends_on: [...task.depends_on, e.target.value] } })}
              className="mt-2"
            />
          )}
          {patch.isError && <p role="alert" className="mt-2 text-sm text-bad">{patch.error.message}</p>}
        </div>
        <div>
          <h3 className="type-eyebrow mb-1">{t("blocks")}</h3>
          {blocks.length ? <ul>{blocks.map((x) => row(x))}</ul> : <p className="py-1.5 text-sm text-fg-subtle">{t("nothing")}</p>}
        </div>
      </div>
    </Container>
  );
}
