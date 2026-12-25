import type { ComponentType, ReactNode } from "react";
import { format, type Messages } from "@openkaldera/i18n";
import { sdkMessages } from "./messages";
import type { AssistantPanel } from "./assistant";

/**
 * Categories group apps in the console's Services menu. They follow the platform layers, so the menu also tells an
 * operator which layer an app looks at: when data stops, the layer names the team.
 */
export const APP_CATEGORIES = [
  { id: "field-infrastructure", layer: 1 },
  { id: "connectivity", layer: 2 },
  { id: "acquisition", layer: 3 },
  { id: "streams", layer: 4 },
  { id: "data-services", layer: 5 },
  { id: "applications", layer: 6 },
  { id: "platform", layer: null },
] as const;

export type AppCategory = (typeof APP_CATEGORIES)[number]["id"];
export const CATEGORY_IDS = APP_CATEGORIES.map((c) => c.id) as AppCategory[];

/** The layer an app observes or manages. "platform" covers identity, registry, audit and the console itself. */
export type AppLayer = AppCategory;

export function categoryLabel(id: AppCategory): string {
  return format(sdkMessages, `category.${id}` as keyof typeof sdkMessages.en);
}

export type AppIcon = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

/**
 * Whether a page is about one volcano: true reads it from ?volcano=, "path" from the route's first :param, false is
 * about none or all. The console's top bar shows the volcano, changes it, and adds ?volcano= when a link lacks it.
 */
export type VolcanoScope = boolean | "path";

/** A route inside an app, relative to the app's base path. "" is the app's landing page. */
export type AppRoute = {
  path: string;
  element: ReactNode;
  title?: string;
  /** "workspace": edge to edge, without breadcrumbs or padding; the page must give its own way back. */
  layout?: "workspace";
  /** Overrides the app's contentWidth for this page: "form" for a settings form or editor in a full-width app. */
  contentWidth?: ContentWidth;
  /** Overrides the app's density for this page: "comfortable" for a form or settings page in a compact app. */
  density?: Density;
  /** Overrides the app's `volcano` for this page. */
  volcano?: VolcanoScope;
};

/** "compact" for analysis and monitoring pages (dense controls, rows and panels); "comfortable" is the default. */
export type Density = "comfortable" | "compact";

/** "form" keeps a comfortable reading width, "default" the console's page width, "full" the whole viewport. */
export type ContentWidth = "form" | "default" | "full";

/** Side-navigation entries, relative to the app's base path. `text` is a key in the app's message catalog. */
export type AppNavItem =
  | { type?: "link"; text: string; path: string; end?: boolean }
  | { type: "section"; text: string; items: AppNavItem[] }
  | { type: "divider" };

/**
 * `pages` names the routes (their `path`) whose charts or figures the topic explains. Those pages get a "How to read"
 * button that shows the topic beside them; every topic is in the help centre too.
 */
export type HelpTopic = { title: string; body: string; pages?: string[] };

/** Help shown in the console's help centre while the app is open. Every text is a catalog key or the text itself. */
export type AppHelp = {
  /** One or two sentences: what the app is for and when to use it. */
  summary?: string;
  /** Questions an operator asks, each answered in a short paragraph. */
  topics?: HelpTopic[];
  /** `keys` are pressed together, e.g. ["Shift", "↑"]; `group` gathers shortcuts under a heading. */
  shortcuts?: { keys: string[]; action: string; group?: string }[];
};

/** Keys every app catalog must have. */
export type AppMessageKeys = "appName" | "appDescription";

export type AppDefinition = {
  /** Stable identifier, lowercase letters, digits and hyphens. Also the default URL segment. */
  id: string;
  /** Message catalog, English and Bahasa Indonesia; navigation texts and route titles are keys in it. */
  messages: Messages<AppMessageKeys>;
  category: AppCategory;
  layer: AppLayer;
  version: string;
  icon?: AppIcon;
  /** URL prefix. Defaults to `/<id>`. */
  basePath?: string;
  routes: AppRoute[];
  navigation?: AppNavItem[];
  /**
   * Every permission the app's pages call, <service>.<resource>.<verb>. A literal list: the platform reads it from
   * this file (every app under console/apps must have one), and a token exchanged for the app can use only these.
   */
  permissions?: string[];
  /** Extra words the Services search should match. */
  keywords?: string[];
  /** Optional panel shown on the console home page. */
  homeWidget?: ComponentType;
  /** The assistant's chat, which the shell opens beside or over any page. */
  assistantPanel?: AssistantPanel;
  /** "full" lifts the page width limit, for analysis workspaces that use every pixel (charts side by side). */
  contentWidth?: ContentWidth;
  density?: Density;
  /** Whether the app's pages are each about one volcano; false when left out. A route can say otherwise. */
  volcano?: VolcanoScope;
  help?: AppHelp;
  /** Absolute old paths this app answers for ("/facilities/posts" → "/network/places?kind=post"), for bookmarks. */
  redirects?: { from: string; to: string }[];
};

/** Identity for type checking; validation happens when the shell registers the app. */
export function defineApp(def: AppDefinition): AppDefinition {
  return def;
}

export const appName = (def: AppDefinition): string => format(def.messages, "appName");
export const appDescription = (def: AppDefinition): string => format(def.messages, "appDescription");
/** A navigation text or route title: a key in the app's catalog, or the text itself if it is not a key. */
export function appText(def: AppDefinition, key: string): string {
  return key in def.messages.en ? format(def.messages as Messages<string>, key) : key;
}

/** An app of either kind, as the shell, menu and catalog see it. */
export type AppSummary = {
  id: string;
  name: string;
  description: string;
  category: AppCategory;
  layer: AppLayer;
  version: string;
  basePath: string;
  kind: "builtin" | "external";
  permissions: string[];
  keywords: string[];
  publisher?: string;
  icon?: AppIcon;
};

export type Region = { id: string; name: string; description?: string };
export type Project = { id: string; name: string; description?: string };
export type NotificationType = "success" | "error" | "warning" | "info";
export type Notification = { type: NotificationType; header: string; content?: string };
