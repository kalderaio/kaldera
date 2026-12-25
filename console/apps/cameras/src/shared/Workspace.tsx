import type { ReactNode } from "react";
import { ViewSwitch, type ViewId } from "./ViewSwitch";

/**
 * A full-viewport page: one compact bar (title, the three views, actions), then the body taking the rest of the
 * height on large screens; on small screens it stacks and scrolls.
 */
export function Workspace({
  title,
  view,
  hrefs,
  leading,
  actions,
  children,
  kiosk = false,
}: {
  title: string;
  view: ViewId;
  hrefs: Record<ViewId, string>;
  leading?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  kiosk?: boolean;
}) {
  return (
    <div className={kiosk ? "clear-both flex h-[calc(100dvh/1.2-2rem-28px)] flex-col" : "flex flex-col gap-[var(--d-gap-s)] lg:h-[calc(100dvh-3rem)] lg:gap-0"}>
      <header className={`flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-2 ${kiosk ? "pb-2" : "lg:border-b lg:border-line lg:bg-surface lg:px-[min(0.75rem,var(--d-pad))] lg:py-2"}`}>
        {leading}
        <h1 className="text-lg font-semibold text-fg">{title}</h1>
        {!kiosk && <ViewSwitch current={view} hrefs={hrefs} />}
        {actions && <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
