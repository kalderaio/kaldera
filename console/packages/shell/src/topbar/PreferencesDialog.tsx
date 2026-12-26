import { useId, type ReactNode } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { formatDateTime, LOCALES, setLocale, setZoneChoice, useLocale, useT, useZoneChoice, ZONE_CHOICES, zoneName, zoneOf } from "@openkaldera/i18n";
import { Dialog, SegmentedControl, type Theme } from "@openkaldera/ui";
import { shellMessages } from "../messages";

/** How the console looks to this person: theme, language and time zone. Each change applies at once, so there is nothing to save. */
export function PreferencesDialog({ open, onClose, theme, onTheme }: { open: boolean; onClose: () => void; theme: Theme; onTheme: (t: Theme) => void }) {
  const t = useT(shellMessages);
  const locale = useLocale();
  const zone = useZoneChoice();
  const now = Date.now();
  return (
    <Dialog open={open} onClose={onClose} size="sm" title={t("preferences")} description={t("preferencesHint")}>
      <div className="flex flex-col gap-6">
        <div>
          <Heading>{t("appearance")}</Heading>
          <SegmentedControl
            label={t("appearance")}
            value={theme}
            onChange={onTheme}
            options={[
              { value: "light", label: t("themeLight"), icon: Sun },
              { value: "system", label: t("themeSystem"), icon: Monitor },
              { value: "dark", label: t("themeDark"), icon: Moon },
            ]}
          />
        </div>
        <Choices label={t("language")} value={locale} onChange={setLocale} options={LOCALES.map((l) => ({ value: l.code, label: l.label, lang: l.code }))} />
        <Choices
          label={t("timeZone")}
          hint={t("timeZoneHint")}
          value={zone}
          onChange={setZoneChoice}
          options={ZONE_CHOICES.map((c) => ({
            value: c,
            label: t(`zone_${c}`),
            note: `${formatDateTime(now, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zoneOf(c) })} ${zoneName(zoneOf(c))}`,
          }))}
        />
      </div>
    </Dialog>
  );
}

const Heading = ({ children }: { children: ReactNode }) => <div className="mb-2 text-sm font-semibold text-fg">{children}</div>;

function Choices<T extends string>({ label, hint, value, options, onChange }: {
  label: string;
  hint?: string;
  value: T;
  options: { value: T; label: string; note?: string; lang?: string }[];
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <fieldset aria-describedby={hint && `${id}-hint`}>
      <legend className="mb-2 text-sm font-semibold text-fg">{label}</legend>
      <div className="divide-y divide-line rounded-lg border border-line">
        {options.map((o) => (
          <label key={o.value} className="flex min-h-10 cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-surface-2 max-sm:min-h-11">
            <input type="radio" name={id} className="size-4 shrink-0 accent-accent" checked={value === o.value} onChange={() => onChange(o.value)} />
            <span lang={o.lang} className="min-w-0 flex-1">{o.label}</span>
            {o.note && <span className="shrink-0 text-xs tabular-nums text-fg-muted">{o.note}</span>}
          </label>
        ))}
      </div>
      {hint && <p id={`${id}-hint`} className="mt-2 text-xs text-fg-muted">{hint}</p>}
    </fieldset>
  );
}
