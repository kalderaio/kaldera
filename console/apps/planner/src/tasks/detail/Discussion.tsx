import { useState } from "react";
import { AtSign, Clock } from "lucide-react";
import { Button, Container, ErrorState, FormField, Input, Select, Tabs, Textarea } from "@kalderaio/ui";
import { useComment, useLogTime } from "../../api/client";
import type { Activity, Task } from "../../api/schemas";
import { handleOf, splitMentions } from "../../model/mentions";
import { Avatar } from "../../shared/bits";
import { fmt, usePT, type PT } from "../../shared/text";
import { usePeople, useToday } from "../../shared/usePlanner";

type Tab = "comments" | "activity" | "time";

export function Discussion({ task, canEdit }: { task: Task; canEdit: boolean }) {
  const t = usePT();
  const [tab, setTab] = useState<Tab>("comments");
  return (
    <Container flush>
      <div className="px-3 pt-2">
        <Tabs
          label={t("discussion")}
          panelId="task-discussion"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: "comments", label: t("commentsTab", { count: task.comments.length }) },
            { id: "activity", label: t("activityTab") },
            { id: "time", label: t("timeTab", { hours: fmt.hours(task.logged_hours) }) },
          ]}
        />
      </div>
      <div role="tabpanel" id="task-discussion" aria-labelledby={`task-discussion-tab-${tab}`} className="p-5">
        {tab === "comments" && <Comments task={task} canEdit={canEdit} />}
        {tab === "activity" && <ActivityLog task={task} />}
        {tab === "time" && <TimeLog task={task} canEdit={canEdit} />}
      </div>
    </Container>
  );
}

function Comments({ task, canEdit }: { task: Task; canEdit: boolean }) {
  const t = usePT();
  const people = usePeople();
  const comment = useComment();
  const [body, setBody] = useState("");
  const submit = () => body.trim() && comment.mutate({ id: task.id, body: body.trim() }, { onSuccess: () => setBody("") });
  return (
    <div className="flex flex-col gap-4">
      {task.comments.length === 0 && <p className="text-sm text-fg-subtle">{t("noComments")}</p>}
      <ol className="flex flex-col gap-4">
        {task.comments.map((c) => (
          <li key={c.id} className="flex gap-3">
            <Avatar email={c.by} size="md" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className="font-medium text-fg">{people.nameOf(c.by)}</span>
                <time dateTime={c.at} title={fmt.dateTime(c.at)} className="text-xs text-fg-muted">
                  {fmt.ago(c.at)}
                </time>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg">
                {splitMentions(c.body, people.list).map((part, i) =>
                  part.email ? (
                    <span key={i} className="rounded bg-accent-soft px-1 font-medium text-accent" title={people.nameOf(part.email)}>
                      {part.text}
                    </span>
                  ) : (
                    <span key={i}>{part.text}</span>
                  ),
                )}
              </p>
            </div>
          </li>
        ))}
      </ol>
      {canEdit && (
        <form
          className="flex flex-col gap-2 border-t border-line pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <FormField label={t("addComment")} description={t("commentHint")} stretch>
            <Textarea
              value={body}
              rows={3}
              maxLength={4000}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          </FormField>
          <div className="flex flex-wrap items-center gap-2">
            <AtSign aria-hidden className="size-4 text-fg-subtle" />
            <Select
              width="auto"
              aria-label={t("mention")}
              value=""
              placeholder={t("mention")}
              options={people.list.map((p) => ({ value: p.email, label: p.display_name }))}
              onChange={(e) => setBody((b) => `${b}${b && !b.endsWith(" ") ? " " : ""}@${handleOf(e.target.value)} `)}
            />
            <Button type="submit" variant="primary" size="sm" className="ms-auto" loading={comment.isPending} disabled={!body.trim()}>
              {t("postComment")}
            </Button>
          </div>
          {comment.isError && <ErrorState error={comment.error} />}
        </form>
      )}
    </div>
  );
}

function activityText(t: PT, a: Activity, nameOf: (e: string) => string): string {
  const who = nameOf(a.by);
  switch (a.kind) {
    case "created":
      return t("actCreated", { who });
    case "status":
      return t("actStatus", { who, from: t(`status_${a.from as Task["status"]}`), to: t(`status_${a.to as Task["status"]}`) });
    case "assignees":
      return t("actAssignees", { who, to: a.to ? a.to.split(",").map(nameOf).join(", ") : t("unassigned") });
    case "due":
      return t("actDue", { who, to: a.to ? fmt.day(a.to) : t("noDue") });
    case "priority":
      return t("actPriority", { who, to: t(`priority_${a.to as Task["priority"]}`) });
    case "title":
      return t("actTitle", { who, to: a.to });
    case "comment":
      return t("actComment", { who });
    case "time":
      return t("actTime", { who, hours: fmt.hours(Number(a.to)) });
    case "recurred":
      return t("actRecurred", { who });
    default:
      return t("actOther", { who });
  }
}

function ActivityLog({ task }: { task: Task }) {
  const t = usePT();
  const people = usePeople();
  return (
    <ol className="relative flex flex-col gap-3 border-s border-line ps-4">
      {[...task.activity].reverse().map((a) => (
        <li key={a.id} className="relative text-sm">
          <span aria-hidden className="absolute -start-[1.32rem] top-1.5 size-2 rounded-full bg-fg-subtle" />
          <span className="text-fg">{activityText(t, a, people.nameOf)}</span>{" "}
          <time dateTime={a.at} title={fmt.dateTime(a.at)} className="text-xs text-fg-muted">
            {fmt.ago(a.at)}
          </time>
        </li>
      ))}
    </ol>
  );
}

function TimeLog({ task, canEdit }: { task: Task; canEdit: boolean }) {
  const t = usePT();
  const people = usePeople();
  const todayDay = useToday();
  const logTime = useLogTime();
  const [hours, setHours] = useState("");
  const [day, setDay] = useState(todayDay);
  const [note, setNote] = useState("");
  const h = Number(hours);
  const valid = h >= 0.25 && h <= 24 && day <= todayDay;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted">{t("effortValue", { logged: fmt.hours(task.logged_hours), estimate: fmt.hours(task.estimate_hours) })}</p>
      {task.time_entries.length > 0 ? (
        <ul className="divide-y divide-line">
          {[...task.time_entries].reverse().map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm">
              <Clock aria-hidden className="size-4 text-fg-subtle" />
              <span className="w-14 font-medium tabular-nums text-fg">{t("hoursShort", { hours: fmt.hours(e.hours) })}</span>
              <span className="text-fg">{people.nameOf(e.by)}</span>
              <span className="text-fg-muted">{fmt.day(e.day)}</span>
              {e.note && <span className="min-w-0 basis-full truncate ps-7 text-fg-muted sm:basis-auto sm:ps-0">{e.note}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-fg-subtle">{t("noTime")}</p>
      )}
      {canEdit && (
        <form
          className="grid gap-2 border-t border-line pt-4 sm:grid-cols-[6rem_10rem_minmax(0,1fr)_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            logTime.mutate({ id: task.id, hours: h, day, note: note.trim() }, { onSuccess: () => (setHours(""), setNote("")) });
          }}
        >
          <FormField label={t("hours")} stretch>
            <Input type="number" min={0.25} max={24} step={0.25} inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} />
          </FormField>
          <FormField label={t("day")} stretch>
            <Input type="date" max={todayDay} value={day} onChange={(e) => setDay(e.target.value)} />
          </FormField>
          <FormField label={t("note")} stretch>
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </FormField>
          <Button type="submit" loading={logTime.isPending} disabled={!valid}>
            {t("logTime")}
          </Button>
          {logTime.isError && <div className="sm:col-span-4"><ErrorState error={logTime.error} /></div>}
        </form>
      )}
    </div>
  );
}
