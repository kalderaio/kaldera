import { Link } from "react-router";
import { Images, LayoutGrid, MonitorPlay } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { useCamerasT } from "../text";

export type ViewId = "live" | "wall" | "gallery";

/** An app path ("live?cam=…") made absolute under the app's base. */
export function useAppPath(): (rel: string) => string {
  const base = useCurrentApp()?.basePath ?? "/cameras";
  return (rel) => (rel ? `${base}/${rel}` : base);
}

/** One click between the three ways of watching; each link carries the camera and moment along. */
export function ViewSwitch({ current, hrefs, compact = false }: { current: ViewId; hrefs: Record<ViewId, string>; compact?: boolean }) {
  const t = useCamerasT();
  const path = useAppPath();
  const items: { id: ViewId; label: string; icon: typeof Images }[] = [
    { id: "live", label: t("navLive"), icon: MonitorPlay },
    { id: "wall", label: t("navWall"), icon: LayoutGrid },
    { id: "gallery", label: t("navGallery"), icon: Images },
  ];
  return (
    <nav aria-label={t("views")} className="inline-flex shrink-0 overflow-hidden rounded-md border border-line bg-surface">
      {items.map(({ id, label, icon: Icon }) => (
        <Link
          key={id}
          to={path(hrefs[id])}
          aria-current={id === current ? "page" : undefined}
          title={label}
          className={`inline-flex h-8 items-center gap-1.5 px-2.5 text-sm focus-visible:relative focus-visible:outline-2 focus-visible:outline-accent ${id === current ? "bg-accent-soft font-medium text-fg" : "text-fg-muted hover:bg-surface-2 hover:text-fg"}`}
        >
          <Icon aria-hidden className="size-4" />
          <span className={compact ? "sr-only" : "max-sm:sr-only"}>{label}</span>
        </Link>
      ))}
    </nav>
  );
}
