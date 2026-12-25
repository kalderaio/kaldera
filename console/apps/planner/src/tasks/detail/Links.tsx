import { useState } from "react";
import { ExternalLink, Plus, X } from "lucide-react";
import { Button, Container, IconButton, Input } from "@kalderaio/ui";
import { usePatchTask } from "../../api/client";
import type { Task } from "../../api/schemas";
import { usePT } from "../../shared/text";

/** Attachments as links: documents, photos and data live where they are kept. */
export function Links({ task, canEdit }: { task: Task; canEdit: boolean }) {
  const t = usePT();
  const patch = usePatchTask();
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const valid = /^https?:\/\/\S+$/.test(url.trim());
  if (!canEdit && task.links.length === 0) return null;
  return (
    <Container title={t("links")}>
      {task.links.length > 0 && (
        <ul className="mb-3 flex flex-col gap-1">
          {task.links.map((l) => (
            <li key={l.id} className="flex items-center gap-2">
              <ExternalLink aria-hidden className="size-4 shrink-0 text-fg-subtle" />
              <a href={l.url} target="_blank" rel="noreferrer noopener" className="min-w-0 flex-1 truncate text-sm text-link hover:underline">
                {l.title}
              </a>
              {canEdit && <IconButton variant="ghost" size="sm" icon={X} label={t("removeItem", { item: l.title })} onClick={() => patch.mutate({ id: task.id, patch: { links: task.links.filter((x) => x.id !== l.id) } })} />}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            patch.mutate({ id: task.id, patch: { links: [...task.links, { title: title.trim() || url.trim(), url: url.trim() }] } }, { onSuccess: () => (setTitle(""), setUrl("")) });
          }}
        >
          <Input aria-label={t("linkTitle")} placeholder={t("linkTitle")} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          <Input aria-label={t("linkUrl")} placeholder={t("linkUrlPlaceholder")} type="url" value={url} onChange={(e) => setUrl(e.target.value)} invalid={!!url && !valid} />
          <Button type="submit" size="sm" disabled={!valid}>
            <Plus aria-hidden className="size-4" />
            {t("addLink")}
          </Button>
        </form>
      )}
    </Container>
  );
}
