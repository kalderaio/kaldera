import { clsx } from "clsx";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button, Container, Flashbar } from "@openkaldera/ui";
import { useTasks } from "../../api/client";
import type { Task } from "../../api/schemas";
import { isOverdue, openBlockers } from "../../model/tasks";
import { TaskLink } from "../../shared/taskActions";
import { dueText, usePT } from "../../shared/text";
import { usePermissionsFor, useToday } from "../../shared/usePlanner";
import { StatusSwitch } from "../StatusControls";
import { Checklist } from "./Checklist";
import { Dependencies } from "./Dependencies";
import { Discussion } from "./Discussion";
import { Fields } from "./Fields";
import { Links } from "./Links";
import { Subtasks } from "./Subtasks";

type Part = "checklist" | "subtasks" | "dependencies" | "links";

/** A task's content, on its own page in two columns or in the side panel in one. Empty parts are buttons until used. */
export function TaskBody({ task, panel }: { task: Task; panel?: boolean }) {
  const t = usePT();
  const todayDay = useToday();
  const perms = usePermissionsFor();
  const list = useTasks();
  const [opened, setOpened] = useState<Part | null>(null);
  const [shown, setShown] = useState<Part[]>([]);
  const canEdit = perms.can("planner.tasks.update");
  const all = list.data ?? [];
  const byId = new Map(all.map((x) => [x.id, x]));
  const blockers = openBlockers(task, byId);
  const subtasks = all.filter((x) => x.parent_id === task.id);
  const parts: { id: Part; label: string; used: boolean; allowed: boolean; body: ReactNode }[] = [
    { id: "checklist", label: t("checklist"), used: task.checklist.length > 0, allowed: canEdit, body: <Checklist task={task} canEdit={canEdit} /> },
    { id: "subtasks", label: t("subtasks"), used: subtasks.length > 0, allowed: canEdit && !task.parent_id && perms.can("planner.tasks.create"), body: <Subtasks task={task} subtasks={subtasks} canEdit={canEdit && perms.can("planner.tasks.create")} todayDay={todayDay} /> },
    { id: "dependencies", label: t("dependencies"), used: task.depends_on.length > 0 || all.some((x) => x.depends_on.includes(task.id)), allowed: canEdit, body: <Dependencies task={task} all={all} canEdit={canEdit} /> },
    { id: "links", label: t("links"), used: task.links.length > 0, allowed: canEdit, body: <Links task={task} canEdit={canEdit} /> },
  ];
  const visible = (p: (typeof parts)[number]) => p.used || shown.includes(p.id);
  const addable = parts.filter((p) => p.allowed && !visible(p));

  const head = (
    <div className={clsx("flex flex-wrap items-center gap-x-3 gap-y-2", panel && "px-4 pt-3")}>
      <StatusSwitch task={task} />
      {task.due && <span className={clsx("text-sm", isOverdue(task, todayDay) ? "font-semibold text-bad" : "text-fg-muted")}>{dueText(t, task.due, todayDay, task.status === "done")}</span>}
    </div>
  );
  const alerts = (
    <div className={clsx("flex flex-col gap-2 empty:hidden", panel && "px-4 pt-3")}>
      {task.status === "blocked" && <Flashbar tone="bad" title={t("blockedTitle")}>{task.blocked_reason || t("blockedNoReason")}</Flashbar>}
      {blockers.length > 0 && task.status !== "done" && (
        <Flashbar tone="warn" title={t("waitingForTitle", { count: blockers.length })}>
          {blockers.map((b, i) => (
            <span key={b.id}>
              {i > 0 && ", "}
              <TaskLink id={b.id} className="text-link hover:underline">{b.title}</TaskLink>
            </span>
          ))}
        </Flashbar>
      )}
    </div>
  );
  const sections = (
    <>
      {parts.filter(visible).map((p) => (
        <Reveal key={p.id} focus={opened === p.id}>{p.body}</Reveal>
      ))}
      {addable.length > 0 && (
        <div role="group" aria-label={t("addToTask")} className={clsx("flex flex-wrap items-center gap-1", panel && "border-t border-line px-4 py-2")}>
          {addable.map((p) => (
            <Button
              key={p.id}
              size="sm"
              variant="ghost"
              onClick={() => {
                setShown((s) => [...s, p.id]);
                setOpened(p.id);
              }}
            >
              <Plus aria-hidden className="size-4" />
              {p.label}
            </Button>
          ))}
        </div>
      )}
      <Discussion task={task} canEdit={canEdit} />
    </>
  );
  const fields = <Fields task={task} parent={task.parent_id ? byId.get(task.parent_id) : undefined} canEdit={canEdit} />;
  const description = task.description && <p className="whitespace-pre-wrap break-words text-sm text-fg">{task.description}</p>;

  if (panel)
    return (
      <div className="flex flex-col pb-4">
        {head}
        {alerts}
        {description && <div className="px-4 pt-3">{description}</div>}
        <div className="px-4 py-3">{fields}</div>
        <div className="flex flex-col [--d-header-y:0.375rem] [--d-pad:1rem] [&_section]:rounded-none [&_section]:border-x-0 [&_section]:border-b-0 [&_section]:shadow-none">{sections}</div>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      {head}
      {alerts}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-4">
          {description && <Container title={t("fieldDescription")}>{description}</Container>}
          {sections}
        </div>
        <div className="min-w-0 max-lg:order-first">
          <Container title={t("details")} className="lg:sticky lg:top-0">{fields}</Container>
        </div>
      </div>
    </div>
  );
}

function Reveal({ focus, children }: { focus: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) box.current?.querySelector<HTMLElement>("input, select, [role=combobox]")?.focus();
  }, [focus]);
  return <div ref={box}>{children}</div>;
}
