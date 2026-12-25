import { ShieldCheck } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import type { PlatformSettings } from "@openkaldera/sdk";
import { settingsMessages } from "../../messages";
import { SettingsSection } from "./SettingsSection";

/** Two-step sign-in for everyone, or only for those whose role or permissions always need it. */
export function SecuritySection({ value, onChange, disabled }: { value: PlatformSettings["security"]; onChange: (p: Partial<PlatformSettings["security"]>) => void; disabled: boolean }) {
  const t = useT(settingsMessages);
  const current = value.mfa === "required" ? "required" : "optional";
  return (
    <SettingsSection icon={ShieldCheck} title={t("sectionSecurity")} hint={t("sectionSecurityHint")}>
      <fieldset disabled={disabled} className="sm:col-span-2">
        <legend className="mb-1.5 text-xs font-medium text-fg">{t("mfaPolicy")}</legend>
        <div className="flex flex-col gap-2">
          {(["optional", "required"] as const).map((p) => (
            <label key={p} className="flex cursor-pointer items-start gap-3 rounded-lg border border-line p-3 has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
              <input type="radio" name="mfa-policy" value={p} checked={current === p} onChange={() => onChange({ mfa: p })} className="mt-0.5 size-4 accent-accent" />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-fg">{t(p === "required" ? "mfaRequired" : "mfaOptional")}</span>
                <span className="text-xs text-fg-muted">{t(p === "required" ? "mfaRequiredHint" : "mfaOptionalHint")}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-fg-muted">{t("mfaAlwaysRequired")}</p>
      </fieldset>
    </SettingsSection>
  );
}
