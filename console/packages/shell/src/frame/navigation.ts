import { appText, type AppDefinition, type AppNavItem, type AppRoute } from "@openkaldera/app-sdk";
import { format } from "@openkaldera/i18n";
import type { BreadcrumbItem, SideNavigationItem } from "@openkaldera/ui";
import { shellMessages } from "../messages";
import type { RegisteredApp } from "../registry";

/** An app's navigation as the side navigation's items. */
export function toSideNav(def: AppDefinition, basePath: string, items: AppNavItem[]): SideNavigationItem[] {
  return items.map((n): SideNavigationItem => {
    if (n.type === "divider") return { type: "divider" };
    if (n.type === "section") return { type: "section", text: appText(def, n.text), items: toSideNav(def, basePath, n.items) };
    return { type: "link", text: appText(def, n.text), href: n.path === "" ? basePath : `${basePath}/${n.path}`, end: n.end ?? n.path === "" };
  });
}

/**
 * Breadcrumbs: console home, the app, the matching navigation entry, then a detail segment if any. The detail
 * segment is the page's own title when it gave one (usePageTitle), else the last part of the path.
 */
export function breadcrumbsFor(pathname: string, app: RegisteredApp | undefined, detailTitle?: string): BreadcrumbItem[] {
  const home = { text: format(shellMessages, "consoleHome"), href: "/" };
  if (!app) return pathname !== "/" && detailTitle ? [home, { text: detailTitle, href: pathname }] : [home];
  const base = app.summary.basePath;
  const crumbs: BreadcrumbItem[] = [home, { text: app.summary.name, href: base }];
  const rest = pathname.slice(base.length).replace(/^\/+|\/+$/g, "");
  if (rest === "" || app.kind !== "builtin") return crumbs;
  const flat: { text: string; path: string }[] = [];
  const walk = (items: AppNavItem[]) =>
    items.forEach((n) => {
      if (n.type === "section") walk(n.items);
      else if (n.type !== "divider" && n.path !== "") flat.push({ text: appText(app.def, n.text), path: n.path });
    });
  walk(app.def.navigation ?? []);
  const nav = flat.filter((n) => rest === n.path || rest.startsWith(`${n.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
  if (nav) crumbs.push({ text: nav.text, href: `${base}/${nav.path}` });
  const consumed = nav ? nav.path : "";
  const detail = rest.slice(consumed.length).replace(/^\/+/, "");
  if (detail) crumbs.push({ text: detailTitle || decodeURIComponent(detail.split("/").pop()!), href: pathname });
  return crumbs;
}

/** The app route the path shows (":param" segments match any one segment), or undefined. */
export function routeFor(pathname: string, app: RegisteredApp | undefined): AppRoute | undefined {
  if (!app || app.kind !== "builtin" || !pathname.startsWith(app.summary.basePath)) return undefined;
  const rest = pathname.slice(app.summary.basePath.length).replace(/^\/+|\/+$/g, "");
  const parts = rest === "" ? [] : rest.split("/");
  return app.def.routes.find((r) => {
    const want = r.path === "" ? [] : r.path.replace(/^\/+|\/+$/g, "").split("/");
    return want.length === parts.length && want.every((w, i) => w.startsWith(":") || w === parts[i]);
  });
}
