import { BookOpen, X } from "lucide-react";
import { createContext, useContext } from "react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";
import { IconButton } from "./primitives/Button";

/** What the open page shows and how to read it, in the reader's language. */
export type GuideTopic = { title: string; body: string };
export type Guide = { topics: GuideTopic[]; open: boolean; onOpenChange: (open: boolean) => void };

export const GuideContext = createContext<Guide | null>(null);
const PANE_ID = "page-guide";

/** Opens the page's guide beside its charts. Nothing on a page without one. The frame draws it in the breadcrumb row; an edge-to-edge page draws it in its own bar. */
export function GuideButton() {
  const guide = useContext(GuideContext);
  if (!guide) return null;
  return (
    <IconButton
      icon={BookOpen}
      label={format(uiMessages, "howToRead")}
      variant={guide.open ? "secondary" : "ghost"}
      aria-expanded={guide.open}
      aria-controls={guide.open ? PANE_ID : undefined}
      onClick={() => guide.onOpenChange(!guide.open)}
    />
  );
}

/** The guide itself: a pane that stays open while the page is used, beside it on large screens and above it on small ones. */
export function GuidePane({ guide, beside }: { guide: Guide; beside: boolean }) {
  return (
    <aside
      id={PANE_ID}
      aria-label={format(uiMessages, "howToRead")}
      className={beside ? "relative flex w-80 shrink-0 flex-col overflow-y-auto border-s border-line bg-surface p-4" : "relative mb-3 rounded-xl border border-line bg-surface p-4"}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg">{format(uiMessages, "howToRead")}</h2>
        <IconButton size="sm" icon={X} label={format(uiMessages, "closeHowToRead")} onClick={() => guide.onOpenChange(false)} />
      </div>
      <div className="grid gap-4 text-sm text-fg-muted">
        {guide.topics.map((tp) => (
          <section key={tp.title}>
            <h3 className="mb-1 text-sm font-semibold text-fg">{tp.title}</h3>
            <p>{tp.body}</p>
          </section>
        ))}
      </div>
    </aside>
  );
}
