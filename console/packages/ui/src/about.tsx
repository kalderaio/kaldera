import { Info } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";
import { IconButton } from "./primitives/Button";

/** What a page is for: the question it answers, and a sentence on how. */
export type PageAbout = { question: string; body?: string };

/**
 * An info button beside a short page title. A workspace's bar has no room for a sentence, so what the page answers
 * opens under the button, on click so that it works by touch and keyboard too.
 */
export function AboutButton({ question, body }: PageAbout) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        box.current?.querySelector("button")?.focus();
      } else if (box.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <IconButton size="sm" icon={Info} label={format(uiMessages, "aboutPage")} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} />
      <div role="status" className="contents">
        {open && (
          <div id={id} className="absolute start-0 top-full z-20 mt-1 w-[min(20rem,70vw)] rounded-lg border border-line bg-surface p-3 text-sm shadow-card">
            <p className="font-semibold text-fg">{question}</p>
            {body && <p className="mt-1 text-fg-muted">{body}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
