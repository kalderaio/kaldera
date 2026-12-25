// @openkaldera/shell: the console frame, app registry, routing, sign-in, and the host for sandboxed third-party apps.
export { ConsoleApp, renderConsole, breadcrumbsFor, type ConsoleConfig } from "./Console";
export type { ConsoleSupport } from "./help";
export { AppRegistry, RegistryError, type RegisteredApp } from "./registry";
export { searchApps } from "./search";
export { LocalStorageAppStore, MemoryAppStore, type InstalledAppStore } from "./store";
export { iamTokenExchange } from "./tokenProvider";
export { pushRecent, toggleFavorite } from "./preferences";
// The help centre app (apps/help) renders the same runbooks, Markdown and shortcut tables as the help drawer.
export { Keys, Markdown, ShortcutTable, loadRunbooks, type Runbook, type ShortcutRow } from "./help";
