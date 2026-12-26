// @openkaldera/app-sdk: the contract between the console shell and its apps.
//   defineApp()       declares a first-party app (compiled into the shell)
//   useShell() etc.   what the shell provides at runtime: project, region, user, navigation, notifications
//   appManifestSchema the manifest of a third-party app installed at runtime
//   bridge            postMessage protocol for third-party apps in a sandboxed iframe
export * from "./types";
// Internationalisation for apps: define a catalog, translate, format for the current locale and display time zone.
export {
  defineMessages,
  useT,
  useRich,
  formatRich,
  type RichValues,
  useLocale,
  format,
  formatNumber,
  formatDateTime,
  formatDay,
  formatInZone,
  dayEnd,
  dayStart,
  displayZone,
  inputZone,
  type InputZone,
  useDisplayZone,
  useInputZone,
  wallInstant,
  wallTime,
  zoneLabel,
  zoneName,
  useZoneChoice,
  setZoneChoice,
  ZONE_CHOICES,
  type ZoneChoice,
  zoneOf,
  zoneOffset,
  zoneTicks,
  formatRelative,
  formatBytes,
  formatSeconds,
  LOCALES,
  type Locale,
  type Messages,
} from "@openkaldera/i18n";
export * from "./context";
export * from "./assistant";
export * from "./manifest";
export { PERMISSION_INFO, PERMISSION_NAMES, PERMISSIONS, type PermissionInfo } from "./permissions_gen";
export * from "./appAccess";
export * from "./bridge/protocol";
export { createBridgeHost, type BridgeHostOptions, type MessageSource, type MessageTarget, type TokenProvider } from "./bridge/host";
export { connectToShell, type ShellBridge } from "./bridge/client";
