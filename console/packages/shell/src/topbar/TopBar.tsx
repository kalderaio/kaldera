import type { ReactNode } from "react";
import { clsx } from "clsx";
import { CircleHelp, LayoutGrid, Search, Sparkles } from "lucide-react";
import { Link } from "react-router";
import type { Project } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/i18n";
import { Logo, type Theme } from "@openkaldera/ui";
import { shellMessages } from "../messages";
import { NotificationCenter, type AppMessage } from "../notifications";
import { AccountMenu } from "./AccountMenu";
import { chromeButton, chromeIcon } from "./menu";
import type { VolcanoContext } from "../frame/useVolcanoContext";
import { ProjectPicker } from "./ProjectPicker";
import { VolcanoPicker } from "./VolcanoPicker";

export function TopBar({
  observatory,
  servicesOpen,
  onToggleServices,
  onSearch,
  volcano,
  projects,
  project,
  onProject,
  theme,
  onTheme,
  onSignOut,
  servicesMenu,
  servicesButtonRef,
  appMessages,
  helpOpen,
  onHelp,
  helpButtonRef,
  assistant,
}: {
  /** The observatory's short name from the platform settings, in place of the product's name when it is set. */
  observatory?: string;
  servicesOpen: boolean;
  onToggleServices: () => void;
  onSearch: () => void;
  /** Left out on small screens, where the page shows it. */
  volcano?: VolcanoContext;
  projects: Project[];
  project: Project;
  onProject: (id: string) => void;
  theme: Theme;
  onTheme: (t: Theme) => void;
  onSignOut: () => void;
  servicesMenu: ReactNode;
  servicesButtonRef?: React.Ref<HTMLButtonElement>;
  /** Messages apps sent through the shell this session, for the notification centre. */
  appMessages: AppMessage[];
  helpOpen: boolean;
  onHelp: () => void;
  helpButtonRef?: React.Ref<HTMLButtonElement>;
  /** The assistant's toggle, when the person may use it. */
  assistant?: { open: boolean; onToggle: () => void; buttonRef: React.Ref<HTMLButtonElement> };
}) {
  const t = useT(shellMessages);
  return (
    <header className="relative z-30 flex h-12 shrink-0 items-center gap-1 bg-chrome px-3 text-chrome-fg max-sm:gap-0 max-sm:px-1">
      <Link to="/" className="me-1 flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-chrome-hover focus-visible:outline-2 focus-visible:outline-chrome-focus max-sm:me-0 max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center" aria-label={`${observatory || "kaldera"}: ${t("consoleHome")}`} title={observatory || undefined}>
        <Logo size={24} decorative />
        <span className="max-w-48 truncate text-sm font-semibold tracking-tight text-chrome-fg max-sm:hidden">{observatory || "kaldera"}</span>
      </Link>

      <button
        ref={servicesButtonRef}
        type="button"
        onClick={onToggleServices}
        aria-expanded={servicesOpen}
        aria-haspopup="dialog"
        aria-controls="services-menu"
        className={clsx(chromeButton, "font-medium", servicesOpen && "bg-chrome-hover")}
      >
        <LayoutGrid aria-hidden className="size-4" />
        <span className="max-sm:sr-only">{t("services")}</span>
      </button>

      <button
        type="button"
        onClick={onSearch}
        aria-keyshortcuts="Meta+K Control+K"
        className="ms-2 flex h-8 w-full max-w-md items-center gap-2 rounded-lg border border-chrome-line bg-chrome-raised px-3 text-start text-sm text-chrome-muted hover:bg-chrome-hover focus-visible:outline-2 focus-visible:outline-chrome-focus max-sm:hidden"
      >
        <Search aria-hidden className="size-4" />
        <span className="flex-1 truncate">{t("searchPlaceholder")}</span>
        <kbd aria-hidden className="rounded border border-chrome-line px-1.5 text-xs">⌘K</kbd>
      </button>
      {/* Small screens: search is an icon. */}
      <button type="button" onClick={onSearch} aria-label={t("searchPlaceholder")} className={clsx(chromeIcon, "sm:hidden")}>
        <Search aria-hidden className="size-5" />
      </button>

      <div className="ms-auto flex min-w-0 items-center gap-0.5 ps-2 max-sm:gap-0 max-sm:ps-0">
        {volcano && <VolcanoPicker {...volcano} />}
        {/* Hidden unless the console shows projects (ConsoleConfig.showProjects). */}
        {projects.length > 0 && <ProjectPicker projects={projects} project={project} onProject={onProject} />}
        {assistant && (
          <button
            ref={assistant.buttonRef}
            type="button"
            onClick={assistant.onToggle}
            aria-expanded={assistant.open}
            aria-keyshortcuts="Meta+I Control+I"
            aria-label={t("assistant")}
            title={`${t("assistant")} (⌘I)`}
            className={clsx(chromeIcon, assistant.open && "bg-chrome-hover text-chrome-fg")}
          >
            <Sparkles aria-hidden className="size-4" />
          </button>
        )}
        <NotificationCenter appMessages={appMessages} chromeIconClass={chromeIcon} />
        <button
          ref={helpButtonRef}
          type="button"
          onClick={onHelp}
          aria-haspopup="dialog"
          aria-expanded={helpOpen}
          aria-keyshortcuts="?"
          aria-label={t("help")}
          className={clsx(chromeIcon, helpOpen && "bg-chrome-hover text-chrome-fg")}
        >
          <CircleHelp aria-hidden className="size-4" />
        </button>
        <AccountMenu theme={theme} onTheme={onTheme} onSignOut={onSignOut} />
      </div>
      {servicesMenu}
    </header>
  );
}
