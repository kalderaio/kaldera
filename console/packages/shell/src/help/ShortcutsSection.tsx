import { Keyboard } from "lucide-react";
import { useT } from "@openkaldera/i18n";
import { helpMessages } from "./messages";
import { Section } from "./Section";
import { ShortcutTable } from "./ShortcutTable";
import { GLOBAL_SHORTCUTS } from "./shortcuts";

export function ShortcutsSection() {
  const t = useT(helpMessages);
  return (
    <Section icon={Keyboard} title={t("globalShortcuts")}>
      <ShortcutTable rows={GLOBAL_SHORTCUTS} label={(k) => t(k as (typeof GLOBAL_SHORTCUTS)[number]["action"])} />
    </Section>
  );
}
