import type { LucideIcon } from "lucide-react";
import { NavLink, type To } from "react-router";

/** The ways to look at the same things, as links in the page's bar. */
export function ViewTabs({ label, tabs }: { label: string; tabs: { to: To; icon: LucideIcon; label: string }[] }) {
  return (
    <nav aria-label={label} className="flex max-w-full gap-0.5 overflow-x-auto rounded-control bg-surface-2 p-0.5 max-sm:w-full">
      {tabs.map((x) => (
        <NavLink
          key={x.label}
          to={x.to}
          end
          className={({ isActive }) =>
            `inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm font-medium focus-visible:-outline-offset-2 max-sm:flex-1 ${isActive ? "bg-surface text-fg shadow-xs" : "text-fg-muted hover:text-fg"}`
          }
        >
          <x.icon aria-hidden className="size-4 max-sm:hidden" />
          {x.label}
        </NavLink>
      ))}
    </nav>
  );
}
