import { Suspense, useEffect, useRef, useState, type RefObject } from "react";
import type { AssistantPanelProps } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/i18n";
import { Spinner } from "@openkaldera/ui";
import { AppBoundary } from "../AppBoundary";
import { shellMessages } from "../messages";
import type { RegisteredApp } from "../registry";

const WIDTH_KEY = "kal.assistant.width";
const MIN_W = 320;
const MAX_W = 720;

function storedWidth(): number {
  try {
    const w = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(w) && w >= MIN_W && w <= MAX_W ? w : 384;
  } catch {
    return 384;
  }
}

/** Whether the key event toggles the assistant: ⌘I or Ctrl+I, also while typing. */
export const isAssistantKey = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "i";

/**
 * The assistant's chat from the app that provides it. Beside a workspace page it is a docked, resizable pane, so the
 * charts stay in view; over other pages it is a side drawer. Neither traps focus: the page stays usable. On opening,
 * focus goes to the panel's [data-autofocus] control; Escape closes it and focus returns to the top-bar button.
 */
export function AssistantHost({
  app,
  open,
  placement,
  page,
  onClose,
  returnFocus,
}: {
  app: RegisteredApp;
  open: boolean;
  placement: AssistantPanelProps["placement"];
  page: AssistantPanelProps["page"];
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const t = useT(shellMessages);
  const panel = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(storedWidth);

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // Optional.
    }
  }, [width]);

  useEffect(() => {
    if (!open) return;
    const back = returnFocus.current;
    const focusFirst = () => panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const id = requestAnimationFrame(focusFirst);
    // The panel loads lazily: focus once its first control appears.
    const watch = new MutationObserver(() => {
      if (panel.current?.querySelector("[data-autofocus]") && !panel.current.contains(document.activeElement)) {
        focusFirst();
        watch.disconnect();
      }
    });
    if (panel.current) watch.observe(panel.current, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(id);
      watch.disconnect();
      if (back?.isConnected && (document.activeElement === document.body || panel.current?.contains(document.activeElement))) back.focus();
    };
  }, [open, returnFocus]);

  if (app.kind !== "builtin" || !app.def.assistantPanel || !open) return null;
  const Panel = app.def.assistantPanel;
  const body = (
    <AppBoundary appName={app.summary.name}>
      <Suspense fallback={<div className="p-4"><Spinner label={t("loadingApp", { app: app.summary.name })} /></div>}>
        <Panel page={page} placement={placement} onClose={onClose} />
      </Suspense>
    </AppBoundary>
  );
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[aria-modal='true']")) {
      e.stopPropagation();
      onClose();
    }
  };

  if (placement === "docked") {
    const resize = (next: number) => setWidth(Math.round(Math.min(MAX_W, Math.max(MIN_W, next))));
    return (
      <aside
        ref={panel}
        aria-label={app.summary.name}
        data-density="compact"
        onKeyDown={onKeyDown}
        style={{ width }}
        className="relative flex h-full shrink-0 flex-col border-s border-line bg-surface text-fg"
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("assistantResize")}
          aria-valuemin={MIN_W}
          aria-valuemax={MAX_W}
          aria-valuenow={width}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") (e.preventDefault(), resize(width + 32));
            else if (e.key === "ArrowRight") (e.preventDefault(), resize(width - 32));
          }}
          onPointerDown={(e) => {
            const x0 = e.clientX;
            const w0 = width;
            const move = (ev: PointerEvent) => resize(w0 + (x0 - ev.clientX));
            const up = () => {
              window.removeEventListener("pointermove", move);
              window.removeEventListener("pointerup", up);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
          }}
          className="absolute inset-y-0 -start-1 z-10 w-2 cursor-col-resize hover:bg-accent/30 focus-visible:bg-accent/40 focus-visible:outline-none"
        />
        {body}
      </aside>
    );
  }
  return (
    <aside
      ref={panel}
      aria-label={app.summary.name}
      data-density="compact"
      onKeyDown={onKeyDown}
      className="fixed inset-y-0 end-0 top-12 z-40 flex w-[28rem] max-w-full flex-col border-s border-line bg-surface text-fg shadow-xl motion-safe:animate-[drawer-in_150ms_ease-out]"
    >
      {body}
    </aside>
  );
}
