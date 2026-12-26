/**
 * The platform settings as the frame uses them: observatory name, default language and theme, support
 * contact (falling back to the build's) and notice. Without them (IAM unreachable) the frame uses its defaults.
 */
import { useEffect } from "react";
import { applyDefaultLocale } from "@openkaldera/i18n";
import { usePlatformSettings } from "@openkaldera/sdk";
import type { Theme } from "@openkaldera/ui";
import type { ConsoleSupport } from "../help";

export function usePlatform(buildSupport?: ConsoleSupport) {
  const q = usePlatformSettings();
  const s = q.data?.settings;
  const language = s?.defaults.language;
  useEffect(() => {
    if (language === "en" || language === "id") applyDefaultLocale(language);
  }, [language]);
  const theme = s?.defaults.theme;
  const sup = s?.support;
  const support: ConsoleSupport | undefined =
    sup && (sup.name || sup.email || sup.phone || sup.url) ? { name: sup.name, email: sup.email, phone: sup.phone, url: sup.url } : buildSupport;
  return {
    /** The short name for tight places (the top bar), else the full name; empty when not set. */
    shortName: s?.observatory.short_name || s?.observatory.name || "",
    name: s?.observatory.name || s?.observatory.short_name || "",
    theme: (theme === "light" || theme === "dark" || theme === "system" ? theme : "system") as Theme,
    support,
    /** For pages that are not about one volcano; null until the settings are known, "" for the browser's. */
    timeZone: s ? s.defaults.time_zone : null,
    notice: s?.notice.text ? { text: s.notice.text, tone: s.notice.tone === "warning" ? ("warning" as const) : ("info" as const) } : null,
  };
}
