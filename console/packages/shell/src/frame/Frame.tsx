import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router";
import {
  ALWAYS_ALLOWED_APPS,
  appGranted,
  pathAlwaysAllowed,
  ShellContext,
  type AppManifest,
  type AppSummary,
  type Notification,
  type Project,
  type Region,
  type ShellContextValue,
} from "@openkaldera/app-sdk";
import { useMe, usePlatformPermissions, useSession } from "@openkaldera/sdk";
import { Alert, AppLayout, BreadcrumbGroup, FlashbarStack, LogoMono, SideNavigation, Spinner, usePageTitleFor, useSmallScreen, useTheme, type FlashItem } from "@openkaldera/ui";
import { format, useDisplayZone, useT, zoneName } from "@openkaldera/i18n";
import { AppBoundary } from "../AppBoundary";
import { AssistantHost, isAssistantKey } from "../assistant/AssistantHost";
import { CommandPalette } from "../CommandPalette";
import { HelpDrawer, isTyping, type ConsoleSupport } from "../help";
import { pageTopics, resolveAppHelp } from "../help/resolveHelp";
import { shellMessages } from "../messages";
import { keepMessage, messageId } from "../inbox/api";
import type { AppMessage } from "../notifications";
import { useFavorites, useRecents, useStoredChoice } from "../preferences";
import type { AppRegistry } from "../registry";
import { GrantedRegistry, NoAccess } from "../NoAccess";
import { ServicesMenu } from "../ServicesMenu";
import { TopBar } from "../topbar";
import { ZoneMenu } from "../topbar/ZoneMenu";
import { useNewRelease } from "../consoleVersion";
import { UpdateBanner } from "../UpdateBanner";
import { breadcrumbsFor, routeFor, toSideNav } from "./navigation";
import { usePlatform } from "./usePlatform";
import { usePageZone } from "./usePageZone";
import { useVolcanoContext } from "./useVolcanoContext";

/**
 * The console frame around every page: top bar, side navigation, breadcrumbs, notifications, the command palette
 * and the help centre; or, with ?wall=1, the page alone for a wall display.
 */
export function Frame({
  registry,
  region,
  projects,
  showProjects,
  externals,
  installFromUrl,
  uninstall,
  support,
}: {
  registry: AppRegistry;
  region: Region;
  projects: Project[];
  showProjects: boolean;
  externals: AppManifest[];
  installFromUrl: (url: string) => Promise<AppSummary>;
  uninstall: (id: string) => Promise<void>;
  support?: ConsoleSupport;
}) {
  const location = useLocation();
  const pageTitle = usePageTitleFor(location.pathname);
  const navigate = useNavigate();
  const { signOut } = useSession();
  const me = useMe();
  const platform = usePlatform(support);
  const update = useNewRelease();
  const [theme, setTheme] = useTheme(platform.theme);
  // One installation, one region: the old stored region choice is dropped.
  useEffect(() => {
    try {
      localStorage.removeItem("kal.region");
    } catch {
      // Optional.
    }
  }, []);
  const [project, setProject] = useStoredChoice("kal.project", projects);
  const [favorites, toggleFavorite] = useFavorites();
  const current = registry.findByPath(location.pathname);
  const volcano = useVolcanoContext(current, !me.isPending);
  usePageZone(volcano.volcano?.id ?? null, platform.timeZone, !me.isPending);
  const zone = zoneName(useDisplayZone());
  const smallScreen = useSmallScreen();
  const recents = useRecents(current?.summary.id ?? null);
  const t = useT(shellMessages);
  const [servicesOpen, setServicesOpen] = useState(false);
  const servicesButton = useRef<HTMLButtonElement>(null);
  const closeServices = useCallback((returnFocus = true) => {
    setServicesOpen(false);
    // Focus goes back to the Services button, unless a link in the menu moved it somewhere new.
    if (returnFocus) requestAnimationFrame(() => servicesButton.current?.focus());
  }, []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(() => {
    try {
      return localStorage.getItem("kal.sidebar") !== "closed";
    } catch {
      return true;
    }
  });
  // One choice for every page: who reads along keeps the guide open from page to page.
  const [guideOpen, setGuideOpen] = useState(() => {
    try {
      return localStorage.getItem("kal.guide") === "open";
    } catch {
      return false;
    }
  });
  const showGuide = useCallback((open: boolean) => {
    setGuideOpen(open);
    try {
      localStorage.setItem("kal.guide", open ? "open" : "closed");
    } catch {
      // Optional.
    }
  }, []);
  const [flashes, setFlashes] = useState<FlashItem[]>([]);
  // Every message apps send stays in the notification centre for the session, and in the person's inbox.
  const [appMessages, setAppMessages] = useState<AppMessage[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpButton = useRef<HTMLButtonElement>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const assistantButton = useRef<HTMLButtonElement>(null);
  const assistantRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem("kal.sidebar", navOpen ? "open" : "closed");
    } catch {
      // Optional.
    }
  }, [navOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      } else if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        setHelpOpen((o) => !o);
      } else if (isAssistantKey(e) && assistantRef.current) {
        e.preventDefault();
        setAssistantOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Closing the menus on navigation, and clearing notifications that belonged to the previous page.
  useEffect(() => setServicesOpen(false), [location.pathname]);
  useEffect(() => setHelpOpen(false), [location.pathname]);
  // Each page move announces itself through the document title, and focus lands on the main content.
  useEffect(() => {
    const site = platform.shortName || "kaldera";
    document.title = current ? `${current.summary.name} · ${site}` : `${pageTitle ?? format(shellMessages, "consoleHome")} · ${site}`;
  }, [current, pageTitle, platform.shortName]);

  const dismiss = useCallback((id: string) => setFlashes((f) => f.filter((x) => x.id !== id)), []);
  const where = useRef({ app: "", path: "" });
  where.current = { app: current?.summary.id ?? "", path: location.pathname };
  const notify = useCallback(
    (n: Notification) => {
      const id = messageId();
      keepMessage(id, n, where.current.app, where.current.path);
      setFlashes((f) => [...f.slice(-4), { id, type: n.type, header: n.header, content: n.content }]);
      setAppMessages((m) => [...m.slice(-49), { id, type: n.type, header: n.header, content: n.content, at: Date.now() }]);
      if (n.type === "success" || n.type === "info") setTimeout(() => dismiss(id), 8_000);
    },
    [dismiss],
  );

  const user = useMemo(() => (me.data ? { subject: me.data.subject, principal: me.data.principal } : null), [me.data]);
  // Until IAM answers every app shows; if it cannot answer, the services' own checks still apply.
  const granted = useMemo(() => {
    const grant = me.data ? { apps: me.data.apps } : null;
    return registry.only((a) => appGranted(a.id, grant));
  }, [registry, me.data]);
  const openAlways = pathAlwaysAllowed(location.pathname) || (!!current && ALWAYS_ALLOWED_APPS.includes(current.summary.id));
  const blocked = !!current && !openAlways && !!me.data && !granted.find(current.summary.id);
  const checking = !!current && !openAlways && me.isPending;
  const page = blocked ? (
    <NoAccess app={current!.summary.name} support={platform.support} />
  ) : volcano.hold ? null : checking ? (
    <div className="flex justify-center py-16">
      <Spinner label={t("checkingAccess")} />
    </div>
  ) : (
    <Outlet />
  );
  const value = useMemo<ShellContextValue>(
    () => ({
      app: current?.summary ?? null,
      project,
      region,
      projects,
      regions: [region],
      user,
      navigate: (to: string) => navigate(to),
      notify,
      openHelp: () => setHelpOpen(true),
      appHelp: () => resolveAppHelp(registry),
      catalog: { apps: granted.summaries(), external: externals, installFromUrl, uninstall },
    }),
    [current, project, region, projects, user, navigate, notify, registry, granted, externals, installFromUrl, uninstall],
  );

  const route = routeFor(location.pathname, current);
  const workspace = route?.layout === "workspace";
  const guideTopics = blocked || checking ? [] : pageTopics(current, route);
  const assistantApp = granted.apps.find((a) => a.kind === "builtin" && !!a.def.assistantPanel);
  assistantRef.current = !!assistantApp;
  const wide = typeof window.matchMedia === "function" && window.matchMedia("(min-width: 1024px)").matches;
  const assistantPage = useMemo(() => (current ? { app: current.summary.id, appName: current.summary.name, route: location.pathname } : null), [current, location.pathname]);
  const closeAssistant = useCallback(() => setAssistantOpen(false), []);
  const assistant = assistantApp && !blocked && (
    <AssistantHost app={assistantApp} open={assistantOpen} placement={workspace && wide ? "docked" : "drawer"} page={assistantPage} onClose={closeAssistant} returnFocus={assistantButton} />
  );

  const declared = current && user && !blocked ? current.summary.permissions : [];
  const held = usePlatformPermissions(declared);
  // Many permissions apply to one resource rather than the platform, so only holding none of them is a sign.
  const lacking = declared.length > 0 && !held.pending && !held.error && !declared.some((p) => held.can(p));

  // Wall-display mode: ?wall=1 shows only the page, larger, for office and post screens. No top bar,
  // navigation or breadcrumbs, so nothing hidden stays reachable by keyboard; one link leaves the mode.
  // Not on phones: a wall display is a large screen, and a phone needs its navigation.
  if (new URLSearchParams(location.search).get("wall") === "1" && !smallScreen) {
    const exit = new URLSearchParams(location.search);
    exit.delete("wall");
    return (
      <ShellContext.Provider value={value}>
        <GrantedRegistry.Provider value={granted}>
          <main id="main" data-wall="" className="min-h-screen bg-canvas px-6 py-4" style={{ zoom: 1.2 }}>
            <LogoMono size={28} className="float-start me-3 text-fg-muted" />
            <a href={`${location.pathname}${exit.size ? `?${exit}` : ""}`} onClick={(e) => { e.preventDefault(); navigate(`${location.pathname}${exit.size ? `?${exit}` : ""}`); }} className="float-end text-sm text-link hover:underline">
              {t("exitWall")}
            </a>
            <span className="float-end me-3 text-sm text-fg-muted">{t("zoneButton", { zone })}</span>
            <AppBoundary key={current?.summary.id ?? "home"} appName={current?.summary.name ?? t("consoleHome")}>
              {page}
            </AppBoundary>
          </main>
        </GrantedRegistry.Provider>
      </ShellContext.Provider>
    );
  }

  const navigation =
    !blocked && current?.kind === "builtin" && current.def.navigation && current.def.navigation.length > 0 ? (
      <SideNavigation header={{ text: current.summary.name, href: current.summary.basePath }} items={toSideNav(current.def, current.summary.basePath, current.def.navigation)} />
    ) : undefined;

  return (
    <ShellContext.Provider value={value}>
      <GrantedRegistry.Provider value={granted}>
        <AppLayout
          topNavigation={
            <TopBar
              observatory={platform.shortName}
              servicesOpen={servicesOpen}
              servicesButtonRef={servicesButton}
              onToggleServices={() => (servicesOpen ? closeServices() : setServicesOpen(true))}
              onSearch={() => setPaletteOpen(true)}
              volcano={volcano}
              projects={showProjects ? projects : []}
              project={project}
              onProject={setProject}
              theme={theme}
              onTheme={setTheme}
              onSignOut={() => {
                signOut();
                navigate("/sign-in");
              }}
              appMessages={appMessages}
              helpOpen={helpOpen}
              onHelp={() => setHelpOpen((o) => !o)}
              helpButtonRef={helpButton}
              assistant={assistantApp ? { open: assistantOpen, onToggle: () => setAssistantOpen((o) => !o), buttonRef: assistantButton } : undefined}
              servicesMenu={
                <ServicesMenu
                  open={servicesOpen}
                  onClose={closeServices}
                  apps={granted.summaries()}
                  favorites={favorites}
                  onToggleFavorite={toggleFavorite}
                  recents={recents}
                />
              }
            />
          }
          navigation={navigation}
          status={<ZoneMenu inPage />}
          contentWidth={current?.kind === "builtin" ? (route?.contentWidth ?? current.def.contentWidth) : undefined}
          density={current?.kind === "builtin" ? (route?.density ?? current.def.density) : undefined}
          navigationOpen={navOpen}
          onNavigationChange={setNavOpen}
          bleed={workspace}
          guide={guideTopics.length > 0 ? { topics: guideTopics, open: guideOpen, onOpenChange: showGuide } : undefined}
          aside={workspace && wide ? assistant : undefined}
          breadcrumbs={location.pathname === "/" || workspace ? undefined : <BreadcrumbGroup items={breadcrumbsFor(location.pathname, current, pageTitle)} />}
          notifications={
            flashes.length > 0 || lacking || registry.problems.length > 0 || platform.notice || update.release ? (
              <>
                {update.release && <UpdateBanner release={update.release} onDismiss={update.dismiss} />}
                {platform.notice && (
                  <Alert type={platform.notice.tone} header={platform.name || t("platformNotice")}>
                    {platform.notice.text}
                  </Alert>
                )}
                <FlashbarStack items={flashes} onDismiss={dismiss} />
                {registry.problems.map((p) => (
                  <Alert key={p} type="warning" header={t("appLoadFailedHeader")}>
                    {p}
                  </Alert>
                ))}
                {lacking && (
                  <Alert type="warning" header={t("missingPermissionsHeader", { app: current!.summary.name })}>
                    {t("missingPermissionsBody")}
                  </Alert>
                )}
              </>
            ) : undefined
          }
        >
          <AppBoundary key={current?.summary.id ?? "home"} appName={current?.summary.name ?? t("consoleHome")}>
            {page}
          </AppBoundary>
        </AppLayout>
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} registry={granted} />
        {!(workspace && wide) && assistant}
        <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} app={current} region={region} support={platform.support} returnFocus={helpButton} />
      </GrantedRegistry.Provider>
    </ShellContext.Provider>
  );
}
