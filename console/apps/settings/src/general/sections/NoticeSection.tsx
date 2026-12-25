import { Megaphone } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import type { PlatformSettings } from "@openkaldera/sdk";
import { Alert, Field, inputClass } from "@openkaldera/ui";
import { settingsMessages } from "../../messages";
import { SettingsSection } from "./SettingsSection";

export function NoticeSection({ value, onChange, disabled, title }: { value: PlatformSettings["notice"]; onChange: (p: Partial<PlatformSettings["notice"]>) => void; disabled: boolean; title: string }) {
  const t = useT(settingsMessages);
  const tone = value.tone === "warning" ? "warning" : "info";
  return (
    <SettingsSection
      icon={Megaphone}
      title={t("sectionNotice")}
      hint={t("sectionNoticeHint")}
      aside={value.text.trim() ? <Alert type={tone} header={title}>{value.text}</Alert> : undefined}
    >
      <div className="sm:col-span-2">
        <Field label={t("noticeText")} hint={t("characters", { n: value.text.length, max: 300 })}>
          <textarea className={`${inputClass} h-20 py-1.5`} maxLength={300} value={value.text} disabled={disabled} onChange={(e) => onChange({ text: e.target.value })} />
        </Field>
      </div>
      <Field label={t("noticeTone")}>
        <select className={inputClass} value={tone} disabled={disabled || !value.text.trim()} onChange={(e) => onChange({ tone: e.target.value })}>
          <option value="info">{t("toneInfo")}</option>
          <option value="warning">{t("toneWarning")}</option>
        </select>
      </Field>
    </SettingsSection>
  );
}
