import { clsx } from "clsx";
import { ChevronDown, ChevronUp, Maximize2, Minimize2, SlidersHorizontal } from "lucide-react";
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { format } from "@openkaldera/i18n";
import { AboutButton, type PageAbout } from "./about";
import { FigureButton } from "./figure/FigureButton";
import { GuideButton, GuideContext } from "./guide";
import { uiMessages } from "./messages";
import { usePageTitle } from "./pageTitle";
import { Button, IconButton } from "./primitives/Button";
import { storedFold, storeFold } from "./primitives/panels";

const LARGE = "(min-width: 1024px)";

const subscribeTo = (query: string) => (onChange: () => void) => {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const m = window.matchMedia(query);
  m.addEventListener?.("change", onChange);
  return () => m.removeEventListener?.("change", onChange);
};
const subscribeLarge = subscribeTo(LARGE);

/** Whether the window is wide enough for a workspace to fill it; below that, pages stack and scroll. */
export function useLargeScreen(): boolean {
  return useSyncExternalStore(subscribeLarge, () => typeof window.matchMedia === "function" && window.matchMedia(LARGE).matches);
}

const SMALL = "(max-width: 767px)";
const subscribeSmall = subscribeTo(SMALL);

/** Whether the window is too narrow for the side navigation, which is then a drawer. */
export function useSmallScreen(): boolean {
  return useSyncExternalStore(subscribeSmall, () => typeof window.matchMedia === "function" && window.matchMedia(SMALL).matches);
}

export type WorkspacePane = {
  label: string;
  children: ReactNode;
  defaultOpen?: boolean;
  /** Remembers whether the pane is open, across visits. */
  storageKey?: string;
  /** Set both when the page keeps the fold itself, for example in the address. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/**
 * A full-height analysis page, for a route with `layout: "workspace"`: a bar with the title, the controls and the
 * actions that is always in view; an optional side pane of settings with its own scrolling; the body, which takes the
 * rest; and an optional pane under it for tables. On small screens everything stacks and the page scrolls.
 */
export function Workspace({
  title,
  about,
  controls,
  actions,
  side,
  bottom,
  children,
}: {
  /** A name of a word or two, as in the side navigation: the bar holds the controls too. */
  title: string;
  /** What the page answers, behind an info button beside the title. */
  about?: PageAbout;
  /** What the page shows: station or volcano, time range. */
  controls?: ReactNode;
  actions?: ReactNode;
  side?: WorkspacePane;
  bottom?: WorkspacePane;
  children: ReactNode;
}) {
  usePageTitle(title);
  const id = useId();
  const guide = useContext(GuideContext);
  const [sideOpen, setSideOpen] = usePane(side);
  const [bottomOpen, setBottomOpen] = usePane(bottom);
  // A folded table asks the server for nothing until it is first opened.
  const bottomSeen = useRef(false);
  bottomSeen.current ||= bottomOpen;
  return (
    <div className="flex flex-col gap-[var(--d-gap-s)] lg:h-[calc(100dvh-3rem)] lg:gap-0">
      <header className="flex shrink-0 flex-wrap items-center gap-x-[var(--d-gap-l)] gap-y-2 lg:border-b lg:border-line lg:bg-surface lg:px-[min(1rem,var(--d-pad))] lg:py-1.5">
        <div className="flex items-center gap-1">
          <h1 className="text-lg font-semibold text-fg">{title}</h1>
          {about && <AboutButton {...about} />}
        </div>
        {controls && <div className="flex min-w-0 flex-wrap items-center gap-x-[var(--d-gap)] gap-y-2">{controls}</div>}
        {(actions || side || guide) && (
          <div className="ms-auto flex flex-wrap items-center gap-2">
            {actions}
            {side && (
              <Button size="sm" variant={sideOpen ? "secondary" : "ghost"} aria-expanded={sideOpen} aria-controls={`${id}-side`} onClick={() => setSideOpen(!sideOpen)}>
                <SlidersHorizontal aria-hidden className="size-4" />
                {side.label}
              </Button>
            )}
            <GuideButton />
          </div>
        )}
      </header>
      <div className="flex min-h-0 flex-col gap-[var(--d-gap-s)] lg:flex-1 lg:flex-row lg:gap-0">
        {side && (
          <section
            id={`${id}-side`}
            aria-label={side.label}
            hidden={!sideOpen}
            className="relative rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] lg:w-[22rem] lg:shrink-0 lg:overflow-y-auto lg:rounded-none lg:border-y-0 lg:border-s-0"
          >
            {side.children}
          </section>
        )}
        <div className="flex min-w-0 flex-col gap-[var(--d-gap-s)] lg:min-h-0 lg:flex-1 lg:gap-0">
          <div className="relative flex min-w-0 flex-col lg:min-h-0 lg:flex-1 lg:overflow-y-auto">{children}</div>
          {bottom && (
            <section aria-label={bottom.label} className="shrink-0 rounded-xl border border-line bg-surface lg:rounded-none lg:border-x-0 lg:border-b-0">
              <h2>
                <button
                  type="button"
                  aria-expanded={bottomOpen}
                  aria-controls={`${id}-bottom`}
                  onClick={() => setBottomOpen(!bottomOpen)}
                  className="flex min-h-8 w-full items-center gap-2 px-[min(1rem,var(--d-pad))] text-start text-sm font-semibold text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  {bottomOpen ? <ChevronDown aria-hidden className="size-4 text-fg-muted" /> : <ChevronUp aria-hidden className="size-4 text-fg-muted" />}
                  {bottom.label}
                </button>
              </h2>
              <div id={`${id}-bottom`} hidden={!bottomOpen} className="relative border-t border-line px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] lg:max-h-[28dvh] lg:overflow-y-auto">
                {bottomSeen.current && bottom.children}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** A pane can appear after the page, once there is something to list: its own default and stored fold count from then. */
function usePane(pane: WorkspacePane | undefined): [boolean, (open: boolean) => void] {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const key = pane?.storageKey;
  const stored = useMemo(() => (key ? storedFold(key) : undefined), [key]);
  const set = (open: boolean) => {
    setChosen(open);
    if (key) storeFold(key, open);
  };
  return [pane?.open ?? chosen ?? stored ?? pane?.defaultOpen ?? true, pane?.onOpenChange ?? set];
}

/** The room inside an element's padding. */
function innerHeightOf(el: HTMLElement): number {
  const css = getComputedStyle(el);
  return Math.floor(el.clientHeight - (parseFloat(css.paddingTop) || 0) - (parseFloat(css.paddingBottom) || 0));
}

/**
 * Takes the height left in a flex column and tells its content how many pixels that is, for charts that draw at a
 * fixed height. On small screens, and until measured, that is `fallback` and the content sets the box's height.
 */
export function FillHeight({ fallback, min = 0, className, children }: { fallback: number; min?: number; className?: string; children: (height: number) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const large = useLargeScreen();
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (large && box.current) setHeight(innerHeightOf(box.current));
  }, [large]);
  useEffect(() => {
    const el = box.current;
    if (!large || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setHeight(innerHeightOf(el)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [large]);
  return (
    // The content never sizes the box on large screens (basis 0, its own overflow), so measuring cannot loop.
    <div ref={box} style={large ? { minHeight: min } : undefined} className={clsx("relative min-w-0 lg:flex-[1_1_0px] lg:overflow-y-auto lg:overflow-x-hidden", className)}>
      {children(large && height > 0 ? height : fallback)}
    </div>
  );
}

export type StackedChart = {
  id: string;
  title: string;
  actions?: ReactNode;
  /** Its share of the height next to the other charts; 1 when left out. */
  weight?: number;
  /** The least height of the chart itself, in pixels: past that the stack scrolls. */
  minHeight?: number;
  /** The height on small screens. */
  fallback?: number;
  /** A legend under the chart; the chart gets the height it leaves. */
  footer?: ReactNode;
  render: (height: number) => ReactNode;
};

/** One chart of a workspace: a title bar over a chart that fills the panel. `onEnlarge` adds the enlarge button. */
export function ChartPanel({ chart: c, enlarged = false, onEnlarge, className, style }: { chart: StackedChart; enlarged?: boolean; onEnlarge?: () => void; className?: string; style?: CSSProperties }) {
  const id = useId();
  return (
    <section data-figure-root aria-labelledby={id} style={style} className={clsx("flex min-w-0 flex-col rounded-xl border border-line bg-surface lg:rounded-none lg:border-x-0 lg:border-t-0", className)}>
      <header className="flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-x-[var(--d-gap)] gap-y-1 px-[min(1rem,var(--d-pad))] pt-1">
        <h2 id={id} className="min-w-0 text-sm font-semibold text-fg">
          {c.title}
        </h2>
        <div data-figure-actions className="flex flex-wrap items-center gap-2">
          {c.actions}
          <FigureButton always title={c.title} />
          {onEnlarge && (
            <IconButton
              size="sm"
              icon={enlarged ? Minimize2 : Maximize2}
              label={enlarged ? format(uiMessages, "showAllCharts") : format(uiMessages, "enlargeChart", { title: c.title })}
              onClick={onEnlarge}
            />
          )}
        </div>
      </header>
      <FillHeight min={c.minHeight ?? 120} fallback={c.fallback ?? 200} className="px-[min(1rem,var(--d-pad))] pb-1">
        {c.render}
      </FillHeight>
      {c.footer && <div className="shrink-0 px-[min(1rem,var(--d-pad))] pb-1.5 text-xs text-fg-muted">{c.footer}</div>}
    </section>
  );
}

/**
 * Charts that share the height of a workspace, one above another or in two columns. Any one can be enlarged to take
 * all of it.
 */
export function ChartStack({ charts, columns = 1, enlarged, onEnlarge }: { charts: StackedChart[]; columns?: 1 | 2; enlarged: string | null; onEnlarge: (id: string | null) => void }) {
  const one = charts.find((c) => c.id === enlarged);
  const grid = columns === 2 && !one;
  return (
    <div className={clsx("flex min-w-0 flex-col gap-[var(--d-gap-s)] lg:min-h-0 lg:flex-1 lg:gap-0 lg:overflow-y-auto", grid && "lg:grid lg:auto-rows-[minmax(min-content,1fr)] lg:grid-cols-2")}>
      {(one ? [one] : charts).map((c) => (
        <ChartPanel
          key={c.id}
          chart={c}
          enlarged={!!one}
          onEnlarge={charts.length > 1 ? () => onEnlarge(one ? null : c.id) : undefined}
          style={{ "--grow": c.weight ?? 1 } as CSSProperties}
          className={grid ? "lg:odd:border-e" : "lg:shrink-0 lg:grow-[var(--grow)] lg:basis-0"}
        />
      ))}
    </div>
  );
}
