import { useId, useSyncExternalStore } from "react";
import { Maximize2, Plus, X } from "lucide-react";
import { Link } from "react-router";
import { usePublishedAssistantContext, useT, type AssistantPanelProps } from "@openkaldera/app-sdk";
import { IconButton } from "@openkaldera/ui";
import { useConversation } from "./api";
import { Chat } from "./chat/Chat";
import { assistantMessages } from "./messages";

// The conversation the panel shows, kept in memory while the console is open (it survives closing the panel).
let current: string | null = null;
const listeners = new Set<() => void>();
export function setPanelConversation(id: string | null) {
  current = id;
  listeners.forEach((l) => l());
}
const usePanelConversation = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
    () => null,
  );

/** The assistant beside or over the page the person is on, with that page's context. */
export function AssistantPanel({ page, placement, onClose }: AssistantPanelProps) {
  const t = useT(assistantMessages);
  const titleId = useId();
  const conversation = usePanelConversation();
  const ctx = usePublishedAssistantContext();
  const detail = useConversation(conversation);
  const full = conversation ? `/assistant/c/${encodeURIComponent(conversation)}` : "/assistant";
  return (
    <section aria-labelledby={titleId} className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-1 border-b border-line px-3 py-1.5">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-sm font-semibold text-fg">
            {t("appName")}
          </h2>
          {detail.data && <p className="truncate text-xs text-fg-muted">{detail.data.title}</p>}
        </div>
        <IconButton icon={Plus} label={t("newConversation")} disabled={!conversation} onClick={() => setPanelConversation(null)} />
        <Link
          to={full}
          aria-label={t("openFull")}
          title={t("openFull")}
          className="flex size-7 items-center justify-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
          onClick={() => placement === "drawer" && onClose()}
        >
          <Maximize2 aria-hidden className="size-4" />
        </Link>
        <IconButton icon={X} label={t("closePanel")} shortcut="Esc" onClick={onClose} />
      </header>
      <Chat conversation={conversation} onConversation={setPanelConversation} page={page} pageContext={ctx} compact app={page?.app} />
    </section>
  );
}
