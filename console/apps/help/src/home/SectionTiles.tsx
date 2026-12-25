/**
 * The help centre's sections as tiles, each with a small picture of what is inside: the event types' colours, the
 * guide areas' icons, counts of runbooks, shortcuts and terms.
 */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { BookOpen, ClipboardList, Keyboard, Spline, Type, type LucideIcon } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { GLOSSARY } from "../content/glossary";
import { GUIDES } from "../content/guides";
import { useCatalogTypes } from "../events/useCatalogTypes";
import { AREAS } from "../guides/areas";
import { helpMessages } from "../messages";

function Tile({ to, icon: Icon, title, body, count, children }: { to: string; icon: LucideIcon; title: string; body: string; count: string; children?: ReactNode }) {
  return (
    <Link to={to} className="group flex flex-col gap-2 rounded-xl border border-line bg-surface p-4 shadow-card hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-accent">
      <span className="flex items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <Icon aria-hidden className="size-4" />
        </span>
        <span className="text-sm font-semibold text-fg group-hover:text-accent">{title}</span>
        <span className="ms-auto text-xs tabular-nums text-fg-subtle">{count}</span>
      </span>
      <span className="text-sm text-fg-muted">{body}</span>
      {children && <span className="mt-auto pt-1">{children}</span>}
    </Link>
  );
}

export function SectionTiles({ runbooks, shortcuts }: { runbooks: number; shortcuts: number }) {
  const t = useT(helpMessages);
  const { types } = useCatalogTypes();
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <Tile to="events" icon={Spline} title={t("navEvents")} body={t("tileEvents")} count={t("countEvents", { count: types.length })}>
        <span aria-hidden className="flex flex-wrap gap-1">
          {types.map((x) => (
            <span key={x.code} className="h-1.5 w-5 rounded-full" style={{ backgroundColor: x.color }} />
          ))}
        </span>
      </Tile>
      <Tile to="guides" icon={BookOpen} title={t("navGuides")} body={t("tileGuides")} count={t("countGuides", { count: GUIDES.length })}>
        <span aria-hidden className="flex gap-2 text-fg-subtle">
          {AREAS.map((a) => (
            <a.icon key={a.id} className="size-4" />
          ))}
        </span>
      </Tile>
      <Tile to="runbooks" icon={ClipboardList} title={t("navRunbooks")} body={t("tileRunbooks")} count={t("countRunbooks", { count: runbooks })} />
      <Tile to="shortcuts" icon={Keyboard} title={t("navShortcuts")} body={t("tileShortcuts")} count={t("countShortcuts", { count: shortcuts })} />
      <Tile to="glossary" icon={Type} title={t("navGlossary")} body={t("tileGlossary")} count={t("countTerms", { count: GLOSSARY.length })} />
    </div>
  );
}
