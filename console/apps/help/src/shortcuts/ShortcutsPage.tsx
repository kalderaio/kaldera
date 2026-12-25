/** Every keyboard shortcut: the console's own, then each app's, in the help drawer's two-column tables. */
import { useShell, useT } from "@openkaldera/app-sdk";
import { ShortcutTable } from "@openkaldera/shell";
import { Card, CardHeader, PageHeader } from "@openkaldera/ui";
import { helpMessages } from "../messages";

export function ShortcutsPage() {
  const t = useT(helpMessages);
  const shell = useShell();
  const apps = (shell.appHelp?.() ?? []).filter((h) => h.shortcuts.length > 0);
  const global = [
    { keys: ["⌘", "K"], action: t("shortcutsSearch") },
    { keys: ["?"], action: t("shortcutsHelp") },
    { keys: ["Esc"], action: t("shortcutsClose") },
    { keys: ["↑", "↓", "Home", "End"], action: t("shortcutsMenu") },
  ];
  return (
    <>
      <PageHeader title={t("shortcutsTitle")} description={t("shortcutsLead")} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title={t("shortcutsGlobal")} />
          <div className="p-4">
            <ShortcutTable rows={global} label={(k) => k} />
          </div>
        </Card>
        {apps.map((h) => (
          <Card key={h.app.id}>
            <CardHeader title={h.app.name} />
            <div className="p-4">
              <ShortcutTable rows={h.shortcuts} label={(k) => k} headingLevel={3} />
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
