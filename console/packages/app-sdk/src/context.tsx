import { createContext, useContext } from "react";
import type { AppManifest } from "./manifest";
import type { AppSummary, Notification, Project, Region } from "./types";

/** One app's help with its message keys resolved to text in the current language. */
export type ResolvedAppHelp = {
  app: AppSummary;
  summary: string | null;
  topics: { title: string; body: string }[];
  shortcuts: { keys: string[]; action: string; group?: string }[];
};

/** The app catalog, as seen by first-party apps. Third-party apps never get this. */
export type AppCatalogApi = {
  apps: AppSummary[];
  external: AppManifest[];
  installFromUrl: (manifestUrl: string) => Promise<AppSummary>;
  uninstall: (id: string) => Promise<void>;
};

/** What the shell provides to every first-party app. */
export type ShellContextValue = {
  /** The app whose page is showing, or null on the console home page. */
  app: AppSummary | null;
  project: Project;
  region: Region;
  projects: Project[];
  regions: Region[];
  /** The signed-in principal (user:<email>, service:<name>); what it may do is asked with usePermissions. */
  user: { subject: string; principal: string } | null;
  /** Navigates within the console. Paths are absolute console paths ("/stations/ST01"). */
  navigate: (to: string) => void;
  notify: (n: Notification) => void;
  /** Opens the console's help centre (the open app's help and shortcuts first). Absent outside the console frame. */
  openHelp?: () => void;
  /** Every first-party app's help, resolved, for the help centre. Absent outside the console frame. */
  appHelp?: () => ResolvedAppHelp[];
  catalog: AppCatalogApi;
};

export const ShellContext = createContext<ShellContextValue | null>(null);

export function useShell(): ShellContextValue {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used inside the console shell");
  return ctx;
}

export const useProject = (): Project => useShell().project;
export const useRegion = (): Region => useShell().region;
export const useNotify = (): ShellContextValue["notify"] => useShell().notify;
export const useCurrentApp = (): AppSummary | null => useShell().app;

/** Navigates relative to the current app: useAppNavigate()("sites/S1") goes to /<app>/sites/S1. */
export function useAppNavigate(): (path: string) => void {
  const { app, navigate } = useShell();
  return (path: string) => navigate(path.startsWith("/") ? path : `${app?.basePath ?? ""}/${path}`);
}
