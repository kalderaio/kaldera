import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Bookmark, Search, SlidersHorizontal, Trash2, User, X } from "lucide-react";
import { useNotify } from "@kalderaio/app-sdk";
import { Button, Checkbox, ConfirmDialog, Dialog, ErrorState, FormField, IconButton, Input, Select, inputClass } from "@kalderaio/ui";
import { usePlans, useDeleteView, useSaveView, useViews } from "../api/client";
import { PRIORITIES, TASK_KINDS, TASK_STATUSES } from "../model/domain";
import { activeFilters, DUE_WINDOWS, filterToParams, GROUPS, parseFilter, SORTS, type TaskFilter } from "../model/tasks";
import { STATUS_ICON, STATUS_TEXT } from "../shared/bits";
import { usePT } from "../shared/text";
import { useMe, usePeople, useStations } from "../shared/usePlanner";

/** Built-in views everyone has; saved views are one's own, or shared by a colleague with everyone. */
export const BUILTIN_VIEWS = [
  { id: "mine", query: "assignee=me&status=todo&status=in_progress&status=blocked" },
  { id: "week", query: "due=week&status=todo&status=in_progress&status=blocked" },
  { id: "overdue", query: "due=overdue" },
  { id: "blocked", query: "status=blocked" },
  { id: "unassigned", query: "assignee=none&status=todo" },
] as const;

const canonical = (q: string) => filterToParams(parseFilter(new URLSearchParams(q))).toString();

export function FilterBar({ filter, setFilter, count, grouping = true, path }: { filter: TaskFilter; setFilter: (f: Partial<TaskFilter>) => void; count: number; grouping?: boolean; path: string }) {
  const t = usePT();
  const people = usePeople();
  const stations = useStations();
  const plans = usePlans();
  const views = useViews();
  const me = useMe();
  const mineViews = (views.data ?? []).filter((v) => !v.owner || v.owner === me);
  const sharedViews = (views.data ?? []).filter((v) => v.owner && v.owner !== me);
  const navigate = useNavigate();
  const search = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [more, setMore] = useState(false);
  const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null);
  const del = useDeleteView();
  const current = canonical(filterToParams(filter).toString());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      search.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const mine = filter.assignee.length === 1 && filter.assignee[0] === "me";
  const saved = (views.data ?? []).find((v) => canonical(v.query) === current);
  const builtin = BUILTIN_VIEWS.find((v) => canonical(v.query) === current);
  const viewValue = saved ? `saved:${saved.id}` : builtin ? `builtin:${builtin.id}` : "";
  const toggleStatus = (s: TaskFilter["status"][number]) => setFilter({ status: filter.status.includes(s) ? filter.status.filter((x) => x !== s) : [...filter.status, s] });
  const one = (v: string) => (v ? [v] : []);

  return (
    <div className="flex flex-col gap-3 border-b border-line px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-56 md:max-w-sm">
          <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
          <input ref={search} type="search" aria-label={t("searchTasks")} aria-keyshortcuts="/" value={filter.q} onChange={(e) => setFilter({ q: e.target.value })} placeholder={t("searchPlaceholder")} className={`${inputClass} ps-9`} />
        </div>
        <button type="button" aria-pressed={mine} onClick={() => setFilter({ assignee: mine ? [] : ["me"] })} className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-sm ${mine ? "border-accent bg-accent-soft font-medium text-accent" : "border-line text-fg-muted hover:bg-surface-2"}`}>
          <User aria-hidden className="size-3.5" />
          {t("filterMine")}
        </button>
        <div role="group" aria-label={t("filterStatus")} className="flex flex-wrap gap-1">
          {TASK_STATUSES.map((s) => {
            const Icon = STATUS_ICON[s];
            const on = filter.status.includes(s);
            return (
              <button
                key={s}
                type="button"
                aria-pressed={on}
                onClick={() => toggleStatus(s)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-sm ${on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:bg-surface-2"}`}
              >
                <Icon aria-hidden className={`size-3.5 ${STATUS_TEXT[s]}`} />
                {t(`status_${s}`)}
              </button>
            );
          })}
        </div>
        <span aria-live="polite" className="ms-auto text-sm tabular-nums text-fg-muted">
          {t("taskCount", { count })}
        </span>
      </div>
      <Button size="sm" variant="ghost" className="self-start md:hidden" aria-expanded={more} aria-controls="planner-filters" onClick={() => setMore((m) => !m)}>
        <SlidersHorizontal aria-hidden className="size-4" />
        {t("moreFilters", { count: activeFilters(filter) })}
      </Button>
      <div id="planner-filters" className={`flex-wrap items-center gap-2 md:flex ${more ? "flex" : "hidden"}`}>
        <Select width="auto" aria-label={t("filterKind")} value={filter.kind[0] ?? ""} onChange={(e) => setFilter({ kind: one(e.target.value) as TaskFilter["kind"] })} options={[{ value: "", label: t("anyKind") }, ...TASK_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))]} />
        <Select
          width="auto"
          aria-label={t("filterAssignee")}
          value={mine ? "me" : (filter.assignee[0] ?? "")}
          onChange={(e) => setFilter({ assignee: one(e.target.value) })}
          options={[{ value: "", label: t("anyone") }, { value: "me", label: t("me") }, { value: "none", label: t("unassigned") }, ...people.list.map((p) => ({ value: p.email, label: p.display_name }))]}
        />
        <Select width="auto" aria-label={t("filterStation")} value={filter.station[0] ?? ""} onChange={(e) => setFilter({ station: one(e.target.value) })} options={[{ value: "", label: t("anyStation") }, ...stations.codes.map((c) => ({ value: c, label: stations.label(c) }))]} />
        <Select width="auto" aria-label={t("filterDue")} value={filter.due} onChange={(e) => setFilter({ due: e.target.value as TaskFilter["due"] })} options={[{ value: "", label: t("anyDue") }, ...DUE_WINDOWS.map((w) => ({ value: w, label: t(`due_${w}`) }))]} />
        <Select width="auto" aria-label={t("filterPriority")} value={filter.priority[0] ?? ""} onChange={(e) => setFilter({ priority: one(e.target.value) as TaskFilter["priority"] })} options={[{ value: "", label: t("anyPriority") }, ...PRIORITIES.map((p) => ({ value: p, label: t(`priority_${p}`) }))]} />
        <Select width="auto" aria-label={t("filterPlan")} value={filter.plan} onChange={(e) => setFilter({ plan: e.target.value })} options={[{ value: "", label: t("anyPlan") }, ...(plans.data ?? []).map((p) => ({ value: p.id, label: p.title }))]} />
        {grouping && (
          <>
            <Select width="auto" aria-label={t("groupBy")} value={filter.group} onChange={(e) => setFilter({ group: e.target.value as TaskFilter["group"] })} options={GROUPS.map((g) => ({ value: g, label: t(`group_${g}`) }))} />
            <Select width="auto" aria-label={t("sortBy")} value={filter.sort} onChange={(e) => setFilter({ sort: e.target.value as TaskFilter["sort"] })} options={SORTS.map((s) => ({ value: s, label: t(`sort_${s}`) }))} />
          </>
        )}
        {activeFilters(filter) > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setFilter({ q: "", status: [], kind: [], priority: [], assignee: [], station: [], plan: "", due: "" })}>
            <X aria-hidden className="size-4" />
            {t("clearFilters")}
          </Button>
        )}
        <div className="ms-auto flex items-center gap-1.5">
          <Select
            width="auto"
            aria-label={t("savedViews")}
            value={viewValue}
            onChange={(e) => {
              const [kind, id] = e.target.value.split(":");
              const q = kind === "builtin" ? BUILTIN_VIEWS.find((v) => v.id === id)?.query : views.data?.find((v) => v.id === id)?.query;
              if (q !== undefined) navigate({ pathname: path, search: q }, { replace: true });
            }}
            options={[
              { value: "", label: t("viewsPick"), disabled: true },
              ...BUILTIN_VIEWS.map((v) => ({ value: `builtin:${v.id}`, label: t(`view_${v.id}`) })),
              ...mineViews.map((v) => ({ value: `saved:${v.id}`, label: v.shared ? t("viewSharedMark", { title: v.title }) : v.title })),
              ...sharedViews.map((v) => ({ value: `saved:${v.id}`, label: t("viewSharedBy", { title: v.title, who: people.nameOf(v.owner) }) })),
            ]}
          />
          {saved && saved.owner && saved.owner !== me ? null : saved ? (
            <IconButton variant="ghost" icon={Trash2} label={t("deleteView", { title: saved.title })} onClick={() => setDeleting(saved)} />
          ) : (
            activeFilters(filter) > 0 &&
            !builtin && <IconButton variant="ghost" icon={Bookmark} label={t("saveView")} onClick={() => setSaving(true)} />
          )}
        </div>
      </div>
      {saving && <SaveViewDialog query={current} onClose={() => setSaving(false)} />}
      <ConfirmDialog
        open={!!deleting}
        title={t("deleteViewTitle", { title: deleting?.title ?? "" })}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && del.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      />
    </div>
  );
}

function SaveViewDialog({ query, onClose }: { query: string; onClose: () => void }) {
  const t = usePT();
  const save = useSaveView();
  const notify = useNotify();
  const [title, setTitle] = useState("");
  const [shared, setShared] = useState(false);
  const submit = () =>
    title.trim() &&
    save.mutate(
      { title: title.trim(), query, shared },
      {
        onSuccess: () => {
          notify({ type: "success", header: t("viewSaved", { title: title.trim() }) });
          onClose();
        },
      },
    );
  return (
    <Dialog
      open
      size="sm"
      title={t("saveViewTitle")}
      description={t("saveViewBody")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!title.trim()} onClick={submit}>
            {t("save")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex flex-col gap-3"
      >
        <FormField label={t("viewName")} stretch>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
        </FormField>
        <div className="flex flex-col gap-1">
          <Checkbox checked={shared} onChange={setShared}>
            {t("viewShare")}
          </Checkbox>
          <p className="ps-6 text-xs text-fg-muted">{t("viewShareHint")}</p>
        </div>
        {save.isError && <ErrorState error={save.error} />}
      </form>
    </Dialog>
  );
}
