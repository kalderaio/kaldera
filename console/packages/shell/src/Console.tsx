import { StrictMode, Suspense, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Outlet, Route, Routes, useParams } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  isAllowedAppUrl,
  parseManifest,
  ShellContext,
  type AppDefinition,
  type AppManifest,
  type AppSummary,
  type Project,
  type Region,
  type ShellContextValue,
  type TokenProvider,
} from "@openkaldera/app-sdk";
import { createQueryClient, SessionProvider, useSession } from "@openkaldera/sdk";
import { EmptyState, Spinner } from "@openkaldera/ui";
import { format, useLocale, useT } from "@openkaldera/i18n";
import { ExternalApp } from "./ExternalApp";
import { Frame } from "./frame/Frame";
import type { ConsoleSupport } from "./help";
import { Home } from "./Home";
import { Inbox } from "./inbox/Inbox";
import { shellMessages } from "./messages";
import { AppRegistry, type RegisteredApp } from "./registry";
import { installChunkReload } from "./chunkReload";
import { SignIn } from "./SignIn";
import { StepUpHost } from "./StepUp";
import { LocalStorageAppStore, type InstalledAppStore } from "./store";
import { iamTokenExchange } from "./tokenProvider";

export type ConsoleConfig = {
  /** First-party apps compiled into this console. */
  apps: AppDefinition[];
  /** This installation's region. Apps receive it in their context; the console does not show or switch it. */
  region: Region;
  projects: Project[];
  /**
   * Show the project control in the top bar. Off until projects scope what the services return, since
   * switching would otherwise suggest different data. Apps still receive the first project.
   */
  showProjects?: boolean;
  /** Where installed third-party manifests are kept. Defaults to this browser's storage. */
  appStore?: InstalledAppStore;
  /** Issues scoped tokens for third-party apps. Defaults to the IAM token exchange. */
  tokenProvider?: TokenProvider;
  /** Support contact shown in the help centre. */
  support?: ConsoleSupport;
};

/** Mounts the console into a DOM element with every provider it needs. */
export function renderConsole(element: HTMLElement, config: ConsoleConfig): void {
  installChunkReload();
  const queryClient = createQueryClient();
  createRoot(element).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <BrowserRouter>
            <ConsoleApp config={config} />
          </BrowserRouter>
        </SessionProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}

/** The console's routes. Must be rendered inside a router, a QueryClientProvider and a SessionProvider. */
export function ConsoleApp({ config }: { config: ConsoleConfig }) {
  const store = useMemo(() => config.appStore ?? new LocalStorageAppStore(), [config.appStore]);
  const [externals, setExternals] = useState<AppManifest[]>([]);
  useEffect(() => {
    store.list().then(setExternals, () => setExternals([]));
  }, [store]);
  // Names and descriptions come from each app's catalog, so the registry is rebuilt when the language changes.
  const locale = useLocale();
  const registry = useMemo(() => new AppRegistry(config.apps, externals), [config.apps, externals, locale]);
  const tokenProvider = config.tokenProvider ?? iamTokenExchange;

  const installFromUrl = useCallback(
    async (raw: string): Promise<AppSummary> => {
      let url: URL;
      try {
        url = new URL(raw, window.location.origin);
      } catch {
        throw new Error(format(shellMessages, "installBadUrl"));
      }
      if (!isAllowedAppUrl(url, window.location.origin)) throw new Error(format(shellMessages, "installNotHttps"));
      let json: unknown;
      try {
        const res = await fetch(url, { credentials: "omit", cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        json = await res.json();
      } catch (err) {
        throw new Error(format(shellMessages, "installFetchFailed", { reason: err instanceof Error ? err.message : format(shellMessages, "installNetworkError") }));
      }
      const manifest = parseManifest(json, url.toString(), window.location.origin);
      const existing = registry.find(manifest.id);
      if (existing?.kind === "builtin") throw new Error(format(shellMessages, "installBuiltinClash", { id: manifest.id }));
      await store.install(manifest);
      const next = await store.list();
      setExternals(next);
      return new AppRegistry(config.apps, next).find(manifest.id)!.summary;
    },
    [registry, store, config.apps],
  );

  const uninstall = useCallback(
    async (id: string) => {
      await store.uninstall(id);
      setExternals(await store.list());
    },
    [store],
  );

  return (
    <>
    <StepUpHost />
    <Routes>
      <Route path="/sign-in" element={<SignIn />} />
      <Route element={<RequireSession />}>
        <Route
          element={
            <Frame
              registry={registry}
              region={config.region}
              projects={config.projects}
              showProjects={config.showProjects ?? false}
              externals={externals}
              installFromUrl={installFromUrl}
              uninstall={uninstall}
              support={config.support}
            />
          }
        >
          <Route index element={<Home registry={registry} />} />
          <Route path="/inbox" element={<Inbox registry={registry} />} />
          {registry.apps.flatMap((a) =>
            a.kind === "builtin" ? (a.def.redirects ?? []).map((r) => <Route key={`redirect:${r.from}`} path={r.from} element={<Navigate to={r.to} replace />} />) : [],
          )}
          {registry.apps
            .filter((a): a is Extract<RegisteredApp, { kind: "builtin" }> => a.kind === "builtin")
            .map((a) => (
              <Route key={a.summary.id} path={`${a.summary.basePath}/*`} element={<BuiltinApp app={a} />} />
            ))}
          <Route path="/ext/:appId/*" element={<ExternalAppRoute registry={registry} tokenProvider={tokenProvider} />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
    </>
  );
}

function RequireSession() {
  const { token } = useSession();
  if (!token) return <Navigate to="/sign-in" replace />;
  return <Outlet />;
}

function NotFound() {
  const t = useT(shellMessages);
  return (
    <EmptyState
      title={t("pageNotFound")}
      description={t("pageNotFoundBody")}
      headingLevel={1}
      action={
        <a href="/" className="text-sm font-semibold text-link hover:underline">
          {t("goHome")}
        </a>
      }
    />
  );
}

function BuiltinApp({ app }: { app: Extract<RegisteredApp, { kind: "builtin" }> }) {
  // Apps load their pages lazily, so each app is its own bundle and the console starts fast.
  return (
    <Suspense fallback={<Spinner label={format(shellMessages, "loadingApp", { app: app.summary.name })} />}>
      <Routes>
        {app.def.routes.map((r) =>
          r.path === "" ? <Route key="index" index element={r.element} /> : <Route key={r.path} path={r.path} element={r.element} />,
        )}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}

function ExternalAppRoute({ registry, tokenProvider }: { registry: AppRegistry; tokenProvider: TokenProvider }) {
  const { appId = "" } = useParams();
  const shell = useShellValue();
  const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
  const locale = useLocale();
  const app = registry.find(appId);
  if (!app || app.kind !== "external") return <NotFound />;
  return (
    <ExternalApp
      key={app.manifest.id}
      manifest={app.manifest}
      context={{
        app: { id: app.manifest.id, version: app.manifest.version },
        project: { id: shell.project.id, name: shell.project.name },
        region: { id: shell.region.id, name: shell.region.name },
        user: shell.user ? { subject: shell.user.subject } : null,
        theme,
        locale,
      }}
      tokenProvider={tokenProvider}
      navigate={shell.navigate}
      notify={shell.notify}
    />
  );
}

/** Frame-level context, so the external app route can read what the frame computed. */
function useShellValue(): ShellContextValue {
  const v = useContext(ShellContext);
  if (!v) throw new Error("outside the console frame");
  return v;
}

export { breadcrumbsFor } from "./frame/navigation";
