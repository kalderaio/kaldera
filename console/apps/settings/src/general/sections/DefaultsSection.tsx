import { useMemo } from "react";
import { SlidersHorizontal } from "lucide-react";
import { LOCALES, useT } from "@kalderaio/app-sdk";
import type { PlatformSettings } from "@kalderaio/sdk";
import { Field, inputClass } from "@kalderaio/ui";
import { settingsMessages } from "../../messages";
import { SettingsSection } from "./SettingsSection";

/** IANA zones the browser knows, with the current choice kept even if it does not. */
function zones(current: string): string[] {
  let all: string[] = [];
  try {
    all = Intl.supportedValuesOf("timeZone");
  } catch {
    all = ["UTC"];
  }
  if (!all.includes("UTC")) all = ["UTC", ...all];
  return current && !all.includes(current) ? [current, ...all] : all;
}

export function DefaultsSection({ value, onChange, disabled }: { value: PlatformSettings["defaults"]; onChange: (p: Partial<PlatformSettings["defaults"]>) => void; disabled: boolean }) {
  const t = useT(settingsMessages);
  const list = useMemo(() => zones(value.time_zone), [value.time_zone]);
  return (
    <SettingsSection icon={SlidersHorizontal} title={t("sectionDefaults")} hint={t("sectionDefaultsHint")}>
      <Field label={t("language")}>
        <select className={inputClass} value={value.language} disabled={disabled} onChange={(e) => onChange({ language: e.target.value })}>
          <option value="">{t("languageBrowser")}</option>
          {LOCALES.map((l) => (
            <option key={l.code} value={l.code}>{l.label}</option>
          ))}
        </select>
      </Field>
      <fieldset disabled={disabled}>
        <legend className="mb-1.5 text-xs font-medium text-fg">{t("theme")}</legend>
        <div role="radiogroup" aria-label={t("theme")} className="inline-flex rounded-lg bg-surface-2 p-0.5">
          {(["system", "light", "dark"] as const).map((th) => {
            const on = (value.theme || "system") === th;
            return (
              <button
                key={th}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onChange({ theme: th })}
                className={on ? "h-7 rounded-md bg-surface px-3 text-xs font-semibold text-fg shadow-sm" : "h-7 rounded-md px-3 text-xs font-semibold text-fg-muted hover:text-fg disabled:cursor-not-allowed"}
              >
                {t(th === "system" ? "themeSystem" : th === "light" ? "themeLight" : "themeDark")}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="sm:col-span-2">
        <Field label={t("timeZone")} hint={t("timeZoneHint")}>
          <select className={inputClass} value={value.time_zone} disabled={disabled} onChange={(e) => onChange({ time_zone: e.target.value })}>
            <option value="">{t("timeZoneBrowser")}</option>
            {list.map((z) => (
              <option key={z} value={z}>{z}</option>
            ))}
          </select>
        </Field>
      </div>
    </SettingsSection>
  );
}
