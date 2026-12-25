/** Platform settings at a glance: a card per area with what is in effect, and where the other settings live. */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight, BellRing, KeyRound, Mountain, Settings2, Tags } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions, usePlatformSettings } from "@openkaldera/sdk";
import { PageHeader } from "@openkaldera/ui";
import { useTypes } from "../api/eventTypes";
import { useVolcanoList } from "../api/volcanoes";
import { TopBarPreview } from "../general/TopBarPreview";
import { settingsMessages } from "../messages";
import { ReadOnlyNote } from "../shared/ReadOnlyNote";
import { TypeChip } from "../shared/TypeChip";

function AreaCard({ to, icon: Icon, title, children }: { to: string; icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <Link to={to} className="group flex flex-col rounded-xl border border-line bg-surface p-4 shadow-card hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-accent">
      <span className="mb-3 flex items-center gap-2">
        <Icon aria-hidden className="size-4 text-fg-muted" />
        <span className="type-subheading text-fg">{title}</span>
        <ArrowRight aria-hidden className="ms-auto size-4 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent" />
      </span>
      <span className="flex-1 text-sm text-fg-muted">{children}</span>
    </Link>
  );
}

export function OverviewPage() {
  const t = useT(settingsMessages);
  const perms = usePlatformPermissions(["iam.settings.update", "events.eventTypes.manage"]);
  const readOnly = !perms.pending && !perms.can("iam.settings.update") && !perms.can("events.eventTypes.manage");
  const settings = usePlatformSettings();
  const types = useTypes();
  const volcanoes = useVolcanoList();
  const s = settings.data?.settings;
  const lang = s?.defaults.language === "id" ? "Bahasa Indonesia" : s?.defaults.language === "en" ? "English" : t("languageBrowser");
  const theme = t(s?.defaults.theme === "light" ? "themeLight" : s?.defaults.theme === "dark" ? "themeDark" : "themeSystem");
  const list = types.data ?? [];

  return (
    <>
      <PageHeader title={t("overviewTitle")} description={t("overviewDescription")} />
      {readOnly && <ReadOnlyNote />}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <AreaCard to="general" icon={Settings2} title={t("cardGeneral")}>
          <span className="block">
            <TopBarPreview name={s?.observatory.name ?? ""} shortName={s?.observatory.short_name ?? ""} label={t("previewLabel")} />
          </span>
          <span className="mt-2 block text-xs">{s?.observatory.name || t("cardGeneralUnset")}</span>
          <span className="block text-xs">{t("defaultsLine", { language: lang, theme })}</span>
        </AreaCard>
        <AreaCard to="event-types" icon={Tags} title={t("cardTypes")}>
          <span className="flex flex-wrap gap-1">
            {list.map((x) => (
              <TypeChip key={x.code} code={x.code} color={x.color} muted={!x.active} />
            ))}
          </span>
          <span className="mt-2 block text-xs">{t("typesCount", { active: list.filter((x) => x.active).length, inactive: list.filter((x) => !x.active).length })}</span>
        </AreaCard>
        <AreaCard to="volcanoes" icon={Mountain} title={t("cardVolcanoes")}>
          <span className="flex flex-wrap gap-1.5">
            {(volcanoes.data ?? []).map((v) => (
              <span key={v.id} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-fg">
                <Mountain aria-hidden className="size-3" />
                {v.display_name}
              </span>
            ))}
          </span>
          <span className="mt-2 block text-xs">{t("cardVolcanoesBody")}</span>
        </AreaCard>
        <AreaCard to="alert-routing" icon={BellRing} title={t("cardRouting")}>
          {t("cardRoutingBody")}
        </AreaCard>
        <AreaCard to="/access" icon={KeyRound} title={t("cardAccess")}>
          {t("cardAccessBody")}
        </AreaCard>
      </div>
    </>
  );
}
