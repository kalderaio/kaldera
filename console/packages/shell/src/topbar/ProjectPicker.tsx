import { useState } from "react";
import { clsx } from "clsx";
import { Check, ChevronDown, FolderKanban, type LucideIcon } from "lucide-react";
import type { Project } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/i18n";
import { shellMessages } from "../messages";
import { chromeButton, chromeIcon, menuItem, menuPanel, useDismiss, useMenuKeys } from "./menu";

/**
 * The project control in the top bar. The console shows one installation, so there is no region to pick
 *. With one project, the project is a plain label: a picker that changes nothing would mislead.
 */
export function ProjectPicker({ projects, project, onProject }: { projects: Project[]; project: Project; onProject: (id: string) => void }) {
  const t = useT(shellMessages);
  return (
    <>
        {projects.length > 1 ? (
          <>
            <div className="flex items-center gap-0.5 max-md:hidden">
              <Choice label={t("project")} icon={FolderKanban} options={projects} value={project} onChange={onProject} help={t("projectHelp")} />
            </div>
            <ProjectMenu projects={projects} project={project} onProject={onProject} />
          </>
        ) : (
          <span className="flex items-center gap-1.5 px-2.5 text-sm text-chrome-fg max-sm:px-1">
            <FolderKanban aria-hidden className="size-4 shrink-0 text-chrome-muted" />
            <span className="sr-only">{t("project")}: </span>
            <span className="max-w-36 truncate max-sm:max-w-20">{project.name}</span>
          </span>
        )}
    </>
  );
}

function Choice<T extends { id: string; name: string; description?: string }>({
  label,
  icon: Icon,
  options,
  value,
  onChange,
  help,
}: {
  label: string;
  icon: LucideIcon;
  options: T[];
  value: T;
  onChange: (id: string) => void;
  help: string;
}) {
  const t = useT(shellMessages);
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const { menu, onKeyDown } = useMenuKeys(open);
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={t("choiceLabel", { label, value: value.name })} className={chromeButton}>
        <Icon aria-hidden className="size-4 text-chrome-muted" />
        <span className="hidden max-w-36 truncate lg:inline">{value.name}</span>
        <ChevronDown aria-hidden className="size-3.5 text-chrome-muted" />
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={label} onKeyDown={onKeyDown} className={clsx(menuPanel, "w-72")}>
          <div aria-hidden className="px-2.5 pb-1 pt-1.5 text-xs font-bold text-fg-muted">{label}</div>
          {options.map((o) => (
            <button
              key={o.id}
              role="menuitemradio"
              aria-checked={o.id === value.id}
              tabIndex={-1}
              onClick={() => {
                onChange(o.id);
                setOpen(false);
              }}
              className={clsx(menuItem, "items-start justify-between", o.id === value.id && "bg-surface-2")}
            >
              <span className="min-w-0">
                <span className="block font-medium">{o.name}</span>
                <span className="block font-mono text-xs text-fg-muted">{o.id}</span>
                {o.description && <span className="block text-xs text-fg-muted">{o.description}</span>}
              </span>
              {o.id === value.id && <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />}
            </button>
          ))}
          <div className="border-t border-line px-2.5 pb-1.5 pt-2 text-xs text-fg-muted">{help}</div>
        </div>
      )}
    </div>
  );
}

/** The project picker as one icon button, for screens too narrow for the labelled picker. */
function ProjectMenu<P extends { id: string; name: string }>({ projects, project, onProject }: { projects: P[]; project: P; onProject: (id: string) => void }) {
  const t = useT(shellMessages);
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const { menu, onKeyDown } = useMenuKeys(open);
  return (
    <div className="relative md:hidden" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("choiceLabel", { label: t("project"), value: project.name })}
        className={chromeIcon}
      >
        <FolderKanban aria-hidden className="size-5" />
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={t("project")} onKeyDown={onKeyDown} className={clsx(menuPanel, "w-[min(18rem,calc(100vw-1rem))]")}>
          <div aria-hidden className="px-2.5 pb-1 pt-1.5 text-xs font-bold text-fg-muted">{t("project")}</div>
          {projects.map((o) => (
            <button
              key={o.id}
              role="menuitemradio"
              aria-checked={o.id === project.id}
              tabIndex={-1}
              onClick={() => {
                onProject(o.id);
                setOpen(false);
              }}
              className={clsx(menuItem, "min-h-11 justify-between", o.id === project.id && "bg-surface-2")}
            >
              <span>{o.name}</span>
              {o.id === project.id && <Check aria-hidden className="size-4 text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
