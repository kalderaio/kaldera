import { LifeBuoy } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import type { PlatformSettings } from "@openkaldera/sdk";
import { settingsMessages } from "../../messages";
import { SettingsSection } from "./SettingsSection";
import { TextField } from "./TextField";

export function SupportSection({ value, onChange, disabled }: { value: PlatformSettings["support"]; onChange: (p: Partial<PlatformSettings["support"]>) => void; disabled: boolean }) {
  const t = useT(settingsMessages);
  return (
    <SettingsSection icon={LifeBuoy} title={t("sectionSupport")} hint={t("sectionSupportHint")}>
      <TextField label={t("supportName")} value={value.name} max={80} disabled={disabled} onChange={(v) => onChange({ name: v })} />
      <TextField label={t("supportEmail")} type="email" value={value.email} max={200} disabled={disabled} onChange={(v) => onChange({ email: v })} />
      <TextField label={t("supportPhone")} type="tel" value={value.phone} max={40} disabled={disabled} onChange={(v) => onChange({ phone: v })} />
      <TextField label={t("supportUrl")} type="url" value={value.url} max={300} disabled={disabled} placeholder={t("urlPlaceholder")} onChange={(v) => onChange({ url: v })} />
    </SettingsSection>
  );
}
