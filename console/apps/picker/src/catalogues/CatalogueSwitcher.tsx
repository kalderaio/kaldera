/** The catalogue switcher: a small button showing where the page works, tinted when not on main, opening the choice. */
import { useRef, useState, type KeyboardEvent } from "react";
import clsx from "clsx";
import { Link } from "react-router";
import { Check, ChevronDown, FlaskConical, Globe, GraduationCap, Landmark, type LucideIcon } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Badge, Button, type Tone } from "@openkaldera/ui";
import { MAIN, type Catalogue, type CatalogueKind, type CatalogueRights } from "../api/catalogues";
import { pickerMessages } from "../messages";
import { Popover } from "../shared/Popover";
import { useAppBase, type CurrentCatalogue } from "./useCurrentCatalogue";

type T = ReturnType<typeof useT<keyof (typeof pickerMessages)["en"]>>;

export const KIND_ICON: Record<CatalogueKind, LucideIcon> = { official: Landmark, research: FlaskConical, training: GraduationCap, external: Globe };
const KIND_TONE: Record<CatalogueKind, Tone> = { official: "info", research: "neutral", training: "warn", external: "ok" };

export function catalogueName(t: T, c: Pick<Catalogue, "id" | "display_name">): string {
  return c.id === MAIN ? t("officialName") : c.display_name || c.id;
}

/** An external catalogue's badge names its agency: "External · REGIONAL". */
export function KindBadge({ kind, agency }: { kind: CatalogueKind; agency?: string | null }) {
  const t = useT(pickerMessages);
  const Icon = KIND_ICON[kind];
  return (
    <Badge tone={KIND_TONE[kind]}>
      <Icon aria-hidden className="size-3.5" />
      {kind === "external" && agency ? `${t("kind_external")} · ${agency}` : t(`kind_${kind}`)}
    </Badge>
  );
}

export function rightsText(t: T, r: CatalogueRights): { text: string; tone: Tone } {
  if (r.review) return { text: t("rightsReview"), tone: "ok" };
  if (r.pick) return { text: t("rightsPick"), tone: "ok" };
  if (r.read) return { text: t("rightsRead"), tone: "neutral" };
  return { text: t("rightsNone"), tone: "bad" };
}

export function RightsBadge({ rights }: { rights: CatalogueRights }) {
  const t = useT(pickerMessages);
  const r = rightsText(t, rights);
  return <Badge tone={r.tone}>{r.text}</Badge>;
}

function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
  const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const at = radios.indexOf(document.activeElement as HTMLElement);
  radios[(at + step + radios.length) % radios.length]?.focus();
}

/** placement: "above" in the picker's status bar, "below" in a page header. */
export function CatalogueSwitcher({ current, placement = "below" }: { current: CurrentCatalogue; placement?: "above" | "below" }) {
  const t = useT(pickerMessages);
  const base = useAppBase();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { catalogue: c, rights } = current;
  const list = current.list.some((x) => x.id === c.id) ? current.list : [...current.list, c];
  const onMain = c.id === MAIN;
  const name = catalogueName(t, c);
  const kind = t(`kind_${c.kind}`);
  const label = t("catalogueButton", { name, kind: kind.toLowerCase() });
  const Icon = KIND_ICON[c.kind];
  const choose = (id: string) => {
    setOpen(false);
    if (id !== c.id) current.setCatalogue(id);
  };
  return (
    <span className="relative inline-flex">
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className={clsx(
          "inline-flex max-w-[16rem] items-center gap-1.5 rounded-md border px-2 text-xs font-semibold transition-colors",
          placement === "above" ? "h-7" : "h-[var(--d-control)]",
          onMain ? "border-line text-fg-muted hover:bg-surface-2 hover:text-fg" : "border-warn/40 bg-warn-soft text-warn hover:border-warn",
        )}
      >
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{onMain ? name : `${name} · ${kind.toLowerCase()}`}</span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 opacity-70" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement={placement} label={t("catalogueSwitch")} className="w-72 p-1">
        <p className="px-2 pb-0.5 text-xs font-semibold text-fg-muted">{t("catalogueSwitch")}</p>
        <div role="radiogroup" aria-label={t("catalogueSwitch")} onKeyDown={moveFocus} className="max-h-72 overflow-y-auto">
          {list.map((x) => {
            const on = x.id === c.id;
            const XIcon = KIND_ICON[x.kind];
            return (
              <button
                key={x.id}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                {...(on ? { "data-autofocus": true } : {})}
                onClick={() => choose(x.id)}
                className={clsx("flex min-h-7 w-full items-center gap-1.5 rounded-md px-2 py-0.5 text-start text-sm text-fg hover:bg-surface-2", on && "font-semibold")}
              >
                <Check aria-hidden className={clsx("size-3.5 shrink-0 text-accent", !on && "invisible")} />
                <XIcon aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
                <span className="min-w-0 flex-1 truncate">{catalogueName(t, x)}</span>
                {x.archived_at ? <Badge tone="warn">{t("archivedBadge")}</Badge> : x.id !== MAIN && <span className="shrink-0 text-xs font-normal text-fg-muted">{t(`kind_${x.kind}`)}</span>}
              </button>
            );
          })}
        </div>
        <div className="mt-1 flex flex-col gap-1.5 border-t border-line px-2 pb-0.5 pt-1.5">
          {!onMain && (
            <p className="text-xs text-fg-muted">
              <strong className="block font-semibold text-warn">{t("bannerTitle", { name, kind: kind.toLowerCase() })}</strong>
              {t("bannerBody")}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <RightsBadge rights={rights} />
            {!onMain && (
              <Button size="xs" variant="ghost" onClick={() => choose(MAIN)}>
                {t("bannerBack")}
              </Button>
            )}
            <Link to={`${base}/catalogues`} onClick={() => setOpen(false)} className="ms-auto text-xs font-medium text-link hover:underline">
              {t("manageCatalogues")}
            </Link>
          </div>
        </div>
      </Popover>
    </span>
  );
}
