import { Building2 } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import type { PlatformSettings } from "@openkaldera/sdk";
import { settingsMessages } from "../../messages";
import { TopBarPreview } from "../TopBarPreview";
import { SettingsSection } from "./SettingsSection";
import { TextField } from "./TextField";

export function IdentitySection({ value, onChange, disabled }: { value: PlatformSettings["observatory"]; onChange: (p: Partial<PlatformSettings["observatory"]>) => void; disabled: boolean }) {
  const t = useT(settingsMessages);
  return (
    <SettingsSection icon={Building2} title={t("sectionIdentity")} hint={t("sectionIdentityHint")} aside={<TopBarPreview name={value.name} shortName={value.short_name} label={t("previewLabel")} />}>
      <div className="sm:col-span-2">
        <TextField label={t("observatoryName")} hint={t("observatoryNameHint")} value={value.name} max={80} disabled={disabled} onChange={(v) => onChange({ name: v })} />
      </div>
      <TextField label={t("observatoryShort")} hint={t("observatoryShortHint")} value={value.short_name} max={24} disabled={disabled} onChange={(v) => onChange({ short_name: v })} />
    </SettingsSection>
  );
}
