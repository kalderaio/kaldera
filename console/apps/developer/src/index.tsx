import { lazy } from "react";
import { CodeXml } from "lucide-react";
import { defineApp, defineMessages, type AppNavItem } from "@openkaldera/app-sdk";
import guideNav from "virtual:developer-nav";
import { messages as ownMessages } from "./messages";

const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
const HomePage = page(() => import("./home/HomePage"), "HomePage");
const GuidesPage = page(() => import("./guides/GuidesPages"), "GuidesPage");
const GuidePage = page(() => import("./guides/GuidesPages"), "GuidePage");
const ApiPage = page(() => import("./api/ApiPages"), "ApiPage");
const ServicePage = page(() => import("./api/ApiPages"), "ServicePage");
const AuthorizationPage = page(() => import("./authz/AuthorizationPage"), "AuthorizationPage");
const SdksPage = page(() => import("./sdks/SdkPages"), "SdksPage");
const SdkPage = page(() => import("./sdks/SdkPages"), "SdkPage");

/** The guides' titles as messages, so the menu follows the reader's language. Braces mean something in a message. */
const titles = (lang: "en" | "id") => {
  const entry = (kind: string, x: { id: string; title: string; titles: Record<string, string> }) => [`${kind}:${x.id}`, (x.titles[lang] ?? x.title).replace(/[{}]/g, "'$&'")];
  return Object.fromEntries(guideNav.flatMap((s) => [entry("section", s), ...s.guides.map((g) => entry("guide", g))])) as Record<string, string>;
};
const messages = defineMessages("app.developer", { en: { ...ownMessages.en, ...titles("en") }, id: { ...ownMessages.id, ...titles("id") } });

/** The side navigation follows the guides' folders, in the order the documentation index lists them. */
const guideSections: AppNavItem[] = guideNav.map((s) => ({
  type: "section",
  text: `section:${s.id}`,
  items: s.guides.map((g) => ({ text: `guide:${g.id}`, path: `guides/${g.id}` })),
}));

/**
 * The platform for the people who build on it: the repository's guides, every service's API reference with
 * "try it", the authorization model and the SDKs. Calls made from here use the person's own access, so the app
 * declares no permissions of its own.
 */
export const app = defineApp({
  id: "developer",
  messages,
  category: "platform",
  layer: "platform",
  version: "0.1.0",
  permissions: [],
  icon: CodeXml,
  keywords: ["developer", "api", "openapi", "reference", "guides", "docs", "documentation", "sdk", "permissions", "authorization", "pengembang", "dokumentasi", "panduan"],
  contentWidth: "full",
  routes: [
    { path: "", element: <HomePage /> },
    { path: "guides", element: <GuidesPage /> },
    { path: "guides/:id", element: <GuidePage />, title: "guideTitle" },
    { path: "guides/:section/:id", element: <GuidePage />, title: "guideTitle" },
    { path: "api", element: <ApiPage /> },
    { path: "api/:service", element: <ServicePage />, title: "serviceTitle" },
    { path: "authorization", element: <AuthorizationPage /> },
    { path: "sdks", element: <SdksPage /> },
    { path: "sdks/:id", element: <SdkPage />, title: "sdkTitle" },
  ],
  navigation: [
    { text: "navHome", path: "", end: true },
    { text: "navGuides", path: "guides", end: true },
    ...guideSections,
    { type: "section", text: "navReference", items: [
      { text: "navApi", path: "api" },
      { text: "navAuthz", path: "authorization" },
      { text: "navSdks", path: "sdks" },
    ] },
  ],
});
