import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ArrowLeft, ArrowRight, BookOpen, X } from "lucide-react";
import { Link } from "react-router";
import type { Region } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/i18n";
import { IconButton } from "@openkaldera/ui";
import type { RegisteredApp } from "../registry";
import { AboutSection, type ConsoleSupport } from "./AboutSection";
import { AppHelpSection } from "./AppHelpSection";
import { Markdown } from "./Markdown";
import { helpMessages } from "./messages";
import { loadRunbooks, type Runbook } from "./runbooks";
import { RunbooksSection } from "./RunbooksSection";
import { ShortcutsSection } from "./ShortcutsSection";

const FOCUSABLE = "a[href], button:not([disabled]), input, select, textarea, summary, [tabindex]:not([tabindex='-1'])";

/** Keeps Tab inside the panel: from the last control to the first, and back with Shift+Tab. */
function trapTab(e: KeyboardEvent, panel: HTMLElement | null) {
  const items = [...(panel?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
  if (items.length === 0) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

/**
 * The help centre: a modal panel on the right with the open app's help, the shortcuts, the runbooks and About.
 * Focus stays inside while it is open, Escape or the backdrop closes it, and focus returns to what opened it.
 */
export function HelpDrawer({
  open,
  onClose,
  app,
  region,
  support,
  returnFocus,
}: {
  open: boolean;
  onClose: () => void;
  app: RegisteredApp | undefined;
  region: Region;
  support?: ConsoleSupport;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const t = useT(helpMessages);
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [runbooks, setRunbooks] = useState<Runbook[] | null>(null);
  const [reading, setReading] = useState<Runbook | null>(null);

  useEffect(() => {
    if (open && !runbooks) loadRunbooks().then(setRunbooks, () => setRunbooks([]));
  }, [open, runbooks]);

  useEffect(() => {
    if (!open) {
      setReading(null);
      return;
    }
    const back = returnFocus?.current ?? (document.activeElement as HTMLElement | null);
    return () => back?.focus();
  }, [open, returnFocus]);

  // On opening, and on moving into or out of a runbook, focus goes to the first thing to read or press.
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current?.querySelector<HTMLElement>("button"))?.focus());
  }, [reading, open]);

  if (!open) return null;
  const hasTopics = app?.kind === "builtin" && !!app.def.help?.topics?.length;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-black/30" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          } else if (e.key === "Tab") trapTab(e, panel.current);
        }}
        className="relative flex h-full w-[30rem] max-w-full flex-col border-s border-line bg-surface text-fg shadow-xl motion-safe:animate-[drawer-in_150ms_ease-out]"
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
          <h2 id={titleId} className="type-heading text-fg">
            {reading ? reading.title : t("helpTitle")}
          </h2>
          <IconButton icon={X} label={t("closeHelp")} onClick={onClose} className="max-sm:size-11" />
        </div>
        {reading ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <button
              type="button"
              data-autofocus
              onClick={() => setReading(null)}
              className="mb-3 flex items-center gap-1.5 rounded-md px-1 py-1 text-sm font-semibold text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <ArrowLeft aria-hidden className="size-4" />
              {t("back")}
            </button>
            <Markdown source={reading.source.replace(/^#\s.*\n/, "")} />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {/* The full help centre (apps/help): this panel is the quick, in-place part of it. */}
            <Link
              to={app ? `/help?from=${encodeURIComponent(app.summary.id)}` : "/help"}
              onClick={onClose}
              className="mx-5 mt-4 flex items-center gap-3 rounded-xl border border-accent/30 bg-accent-soft px-4 py-3 text-accent hover:bg-accent-soft-2 focus-visible:outline-2 focus-visible:outline-accent"
            >
              <BookOpen aria-hidden className="size-5 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{t("openCentre")}</span>
                <span className="block text-xs text-fg-muted">{t("openCentreBody")}</span>
              </span>
              <ArrowRight aria-hidden className="size-4 shrink-0" />
            </Link>
            <AppHelpSection app={app} />
            <ShortcutsSection />
            <RunbooksSection runbooks={runbooks} onOpen={setReading} autofocus={!hasTopics} />
            <AboutSection region={region} support={support} />
          </div>
        )}
      </div>
    </div>
  );
}
