/**
 * The side panel and its rail at the right of the charts. Docked beside the seismogram on wide screens, over it on
 * smaller ones, a sheet on phones. Nothing in it takes focus by itself, so picking keys keep working on the charts.
 */
import { useId, useRef, useState, type RefObject } from "react";
import clsx from "clsx";
import { Link2, Link2Off, PanelRightClose } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { IconButton } from "@openkaldera/ui";
import { useAlerts } from "../../api";
import { SEVERITY_STYLE, severityOf } from "../../alerts/format";
import { pickerMessages } from "../../messages";
import { dockContext, type DockInput } from "./context";
import { PANELS } from "./panels";
import { clampDock, DOCK_DEFAULT, DOCK_MAX, DOCK_MIN, type DockPanelId } from "./state";
import { DOCK_KEY, usePageVisible, useWide } from "./useDock";

export const DOCK_ID = "picker-dock";
const DOCKED_FROM = 1280;
const LG = 1024;

export function Dock({
  open,
  onToggle,
  onClose,
  width,
  onWidth,
  workspace,
  ctx: input,
}: {
  open: DockPanelId | null;
  onToggle: (id: DockPanelId) => void;
  onClose: () => void;
  width: number;
  onWidth: (px: number) => void;
  /** The row holding the charts and the panel: the panel's width is bounded by it. */
  workspace: RefObject<HTMLDivElement | null>;
  ctx: DockInput;
}) {
  const t = useT(pickerMessages);
  const docked = useWide(DOCKED_FROM);
  const large = useWide(LG);
  const visible = usePageVisible();
  const ctx = dockContext(input, visible);
  const buttons = useRef(new Map<DockPanelId, HTMLButtonElement>());
  const alerts = useAlerts(ctx.volcano?.id ?? null, "firing").data ?? [];
  const firing = alerts.length;
  const worst = alerts.some((a) => severityOf(a.severity) === "critical") ? "critical" : alerts.some((a) => severityOf(a.severity) === "warning") ? "warning" : "info";
  const titleId = useId();
  const def = PANELS.find((p) => p.id === open) ?? null;
  const w = clampDock(width, workspace.current?.clientWidth);

  const close = () => {
    const id = open;
    onClose();
    if (id) buttons.current.get(id)?.focus();
  };

  return (
    <>
      {def && (
        <section
          id={DOCK_ID}
          aria-labelledby={titleId}
          data-picker-dock=""
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            e.preventDefault();
            close();
          }}
          className={clsx(
            "flex min-h-0 flex-col border-line bg-surface",
            docked ? "relative shrink-0 border-s" : large ? "absolute inset-y-0 end-9 z-20 border-s shadow-xl" : "fixed bottom-0 end-10 top-12 z-40 w-[min(400px,calc(100vw-3rem))] border-x shadow-xl",
          )}
          style={large ? { width: w } : undefined}
        >
          {large && <Resizer width={w} workspace={workspace} onCommit={onWidth} label={t("dockResize")} />}
          <header className="flex h-[var(--d-header)] shrink-0 items-center gap-1 border-b border-line ps-[var(--d-pad)] pe-0.5">
            <def.icon aria-hidden className="size-4 text-fg-muted" />
            <h2 id={titleId} className="min-w-0 flex-1 truncate text-xs font-semibold text-fg">
              {t(def.title)}
            </h2>
            {def.timed && (
              <button
                type="button"
                aria-pressed={ctx.follow}
                title={ctx.follow ? t("dockFollowOn") : t("dockFollowOff")}
                onClick={() => ctx.setSettings({ dockFollow: !ctx.follow })}
                className={clsx(
                  "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-semibold",
                  ctx.follow ? "bg-accent-soft text-accent" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
                )}
              >
                {ctx.follow ? <Link2 aria-hidden className="size-3.5" /> : <Link2Off aria-hidden className="size-3.5" />}
                {t("dockFollow")}
              </button>
            )}
            <IconButton size="xs" label={t("dockHide", { key: DOCK_KEY })} icon={PanelRightClose} onClick={close} />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <def.Body ctx={ctx} />
          </div>
        </section>
      )}
      <div
        role="group"
        aria-label={t("dockRail")}
        className={clsx(
          "flex flex-col items-center gap-0.5",
          large ? "w-9 shrink-0 border-s border-line bg-surface py-1" : "fixed end-1 top-1/2 z-40 -translate-y-1/2 rounded-xl border border-line bg-surface p-1 shadow-card",
        )}
      >
        {PANELS.map((p) => {
          const on = open === p.id;
          const badge = p.id === "alerts" && firing > 0 ? firing : null;
          const label = badge ? `${t(p.title)} · ${t("sbAlertsFiring", { count: badge })}` : t(p.title);
          return (
            <button
              key={p.id}
              ref={(el) => {
                if (el) buttons.current.set(p.id, el);
                else buttons.current.delete(p.id);
              }}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={on}
              aria-controls={on ? DOCK_ID : undefined}
              onClick={() => onToggle(p.id)}
              className={clsx(
                "relative inline-flex size-7 items-center justify-center rounded-md transition-colors",
                on ? "bg-accent-soft text-accent" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
              )}
            >
              <p.icon aria-hidden className="size-4" />
              {on && large && <span aria-hidden className="absolute -start-1 inset-y-1.5 w-0.5 rounded-full bg-accent" />}
              {badge && <span aria-hidden className={clsx("absolute -end-0.5 -top-0.5 min-w-4 rounded-full px-1 text-center text-xs font-bold leading-4 text-white", SEVERITY_STYLE[worst].bar)}>{badge}</span>}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** The panel's start edge: drag shows a guide and commits on release (the charts resize once); arrows step it. */
function Resizer({ width, workspace, onCommit, label }: { width: number; workspace: RefObject<HTMLDivElement | null>; onCommit: (px: number) => void; label: string }) {
  const [drag, setDrag] = useState<{ x: number; px: number } | null>(null);
  const edge = useRef(0);
  const total = () => workspace.current?.clientWidth;
  const at = (clientX: number) => ({ x: clientX, px: clampDock(edge.current - clientX, total()) });
  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuemin={DOCK_MIN}
        aria-valuemax={DOCK_MAX}
        aria-valuenow={width}
        tabIndex={0}
        className="group absolute inset-y-0 -start-1 z-10 flex w-2 cursor-col-resize touch-none justify-center outline-none"
        onPointerDown={(e) => {
          edge.current = e.currentTarget.parentElement?.getBoundingClientRect().right ?? 0;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(at(e.clientX));
        }}
        onPointerMove={(e) => {
          if (drag) setDrag(at(e.clientX));
        }}
        onPointerUp={(e) => {
          if (!drag) return;
          e.currentTarget.releasePointerCapture(e.pointerId);
          onCommit(at(e.clientX).px);
          setDrag(null);
        }}
        onPointerCancel={() => setDrag(null)}
        onDoubleClick={() => onCommit(DOCK_DEFAULT)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 64 : 16;
          if (e.key === "ArrowLeft") onCommit(clampDock(width + step, total()));
          else if (e.key === "ArrowRight") onCommit(clampDock(width - step, total()));
          else if (e.key === "Home") onCommit(clampDock(DOCK_MAX, total()));
          else if (e.key === "End") onCommit(DOCK_MIN);
          else return;
          e.preventDefault();
        }}
      >
        <span aria-hidden className="h-full w-0.5 bg-transparent group-hover:bg-control group-focus-visible:bg-accent" />
      </div>
      {drag && <div aria-hidden className="pointer-events-none fixed inset-y-0 z-50 w-0.5 bg-accent" style={{ left: edge.current - drag.px - 1 }} />}
    </>
  );
}
