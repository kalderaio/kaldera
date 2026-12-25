import { clsx } from "clsx";
import { LayoutGrid } from "lucide-react";
import { useShell, type AppSummary } from "@openkaldera/app-sdk";

export function useConsoleApps(): AppSummary[] {
  return [...useShell().catalog.apps].sort((a, b) => a.name.localeCompare(b.name));
}

export function AppIconOf({ app, className }: { app: AppSummary | undefined; className?: string }) {
  const Icon = app?.icon ?? LayoutGrid;
  return <Icon aria-hidden className={clsx("size-4 shrink-0", className)} />;
}
