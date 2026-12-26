import { useEffect, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { clsx } from "clsx";
import { Check, ChevronDown, MountainSnow, Search } from "lucide-react";
import { z } from "zod";
import { ALERT_LEVELS, type AlertLevel } from "@openkaldera/registry/volcanoes";
import { apiFetch } from "@openkaldera/sdk";
import { useT } from "@openkaldera/i18n";
import { contrastRatio } from "@openkaldera/ui";
import type { VolcanoContext } from "../frame/useVolcanoContext";
import { shellMessages } from "../messages";
import { chromeButton, menuItem, menuPanel, useDismiss, useMenuKeys } from "./menu";

/** From this many volcanoes the list has a search box. */
const SEARCH_FROM = 9;
/** Each level is one request, so a long list shows them for its first rows; searching brings up the others. */
const LEVELS_SHOWN = 30;

const NAME = "max-w-48 truncate max-sm:line-clamp-2 max-sm:whitespace-normal max-sm:text-start max-sm:text-xs max-sm:leading-tight";
const pageButton = "flex h-11 max-w-full items-center gap-2 rounded-lg border border-line px-3 text-sm font-medium text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent";

const levelSchema = z.object({ current: z.object({ level: z.string() }).nullish() });

/** Current alert levels, asked for while the list is open. Without the right to read them the list has names only. */
function useAlertLevels(ids: string[]): Map<string, AlertLevel> {
  const qs = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["events", "activity-levels", id, "current"],
      queryFn: async () => (await apiFetch(`/api/events/v1/activity-levels?volcano=${encodeURIComponent(id)}`, levelSchema)).current?.level ?? null,
      staleTime: 60_000,
      retry: false,
    })),
  });
  return new Map(ids.flatMap((id, i) => (qs[i]?.data && qs[i].data in ALERT_LEVELS ? [[id, qs[i].data as AlertLevel]] : [])));
}

/**
 * The volcano every page shows, on the right of the top bar. With one volcano it is a plain name, since a picker
 * that changes nothing would mislead; on a page that is not about one volcano it says so in grey. On phones
 * the name may take two lines; on the narrowest it stands in the bar's More menu (`inPage`).
 */
export function VolcanoPicker({ volcanoes, volcano, choose, inPage = false }: VolcanoContext & { inPage?: boolean }) {
  const t = useT(shellMessages);
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  if (!volcano && (volcanoes?.length ?? 0) < 2) return null;
  const several = (volcanoes?.length ?? 0) > 1;
  if (!volcano || !several)
    return (
      <span title={volcano ? volcano.name : t("allVolcanoesHint")} className={clsx("flex min-w-0 items-center gap-1.5 px-2.5 text-sm max-sm:px-1.5", volcano && "font-medium", inPage ? (volcano ? "text-fg" : "text-fg-muted") : volcano ? "text-chrome-fg" : "text-chrome-muted")}>
        <MountainSnow aria-hidden className={clsx("size-4 shrink-0", !inPage && "text-chrome-muted max-sm:hidden")} />
        <span className="sr-only">{t("volcano")}: </span>
        <span className={inPage ? "truncate" : NAME}>{volcano?.name ?? t("allVolcanoes")}</span>
      </span>
    );
  return (
    <div className={clsx("min-w-0", !inPage && "relative")} ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={t("choiceLabel", { label: t("volcano"), value: volcano.name })} title={volcano.name} className={inPage ? pageButton : clsx(chromeButton, "max-w-full font-medium", open && "bg-chrome-hover")}>
        <MountainSnow aria-hidden className={clsx("size-4 shrink-0", inPage ? "text-fg-muted" : "text-chrome-muted max-sm:hidden")} />
        <span className={inPage ? "truncate" : NAME}>{volcano.name}</span>
        <ChevronDown aria-hidden className={clsx("size-3.5 shrink-0", inPage ? "text-fg-muted" : "text-chrome-muted max-[389px]:hidden")} />
      </button>
      {open && (
        <VolcanoMenu
          volcanoes={volcanoes!}
          current={volcano.id}
          inPage={inPage}
          onChoose={(id) => {
            setOpen(false);
            ref.current?.querySelector("button")?.focus();
            if (id !== volcano.id) choose(id);
          }}
        />
      )}
    </div>
  );
}

function VolcanoMenu({ volcanoes, current, inPage, onChoose }: { volcanoes: { id: string; name: string }[]; current: string; inPage: boolean; onChoose: (id: string) => void }) {
  const t = useT(shellMessages);
  const [text, setText] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const searchable = volcanoes.length >= SEARCH_FROM;
  const { menu, onKeyDown } = useMenuKeys(!searchable);
  useEffect(() => search.current?.focus(), []);
  const want = text.trim().toLocaleLowerCase();
  const rows = want ? volcanoes.filter((v) => v.name.toLocaleLowerCase().includes(want) || v.id.includes(want)) : volcanoes;
  const levels = useAlertLevels(rows.slice(0, LEVELS_SHOWN).map((v) => v.id));
  return (
    <div className={clsx(menuPanel, inPage ? "start-0 top-12" : "w-72 max-sm:fixed max-sm:inset-x-2 max-sm:top-12 max-sm:w-auto")}>
      {searchable ? (
        <label className="mb-1 flex h-9 items-center gap-2 rounded-lg border border-line px-2.5 focus-within:outline-2 focus-within:outline-accent">
          <Search aria-hidden className="size-4 shrink-0 text-fg-muted" />
          <input
            ref={search}
            type="search"
            value={text}
            aria-label={t("volcanoSearch")}
            placeholder={t("volcanoSearch")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && rows[0]) onChoose(rows[0].id);
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                menu.current?.querySelector<HTMLElement>("[role^='menuitem']")?.focus();
              }
            }}
            className="w-full min-w-0 bg-transparent text-sm text-fg outline-none placeholder:text-fg-muted"
          />
        </label>
      ) : (
        <div aria-hidden className="px-2.5 pb-1 pt-1.5 text-xs font-bold text-fg-muted">{t("volcano")}</div>
      )}
      <p role="status" className="px-2.5 py-1 text-sm text-fg-muted empty:hidden">{rows.length === 0 ? t("volcanoNoMatch") : ""}</p>
      {rows.length > 0 && (
        <div ref={menu} role="menu" aria-label={t("volcano")} onKeyDown={onKeyDown} className="max-h-[min(24rem,70dvh)] overflow-y-auto">
          {rows.map((v) => (
            <button key={v.id} type="button" role="menuitemradio" aria-checked={v.id === current} tabIndex={-1} onClick={() => onChoose(v.id)} className={clsx(menuItem, "max-sm:min-h-11", v.id === current && "bg-surface-2 font-medium")}>
              <Check aria-hidden className={clsx("size-4 shrink-0 text-accent", v.id !== current && "invisible")} />
              <span className="min-w-0 flex-1 break-words">{v.name}</span>
              {levels.has(v.id) && <Level level={levels.get(v.id)!} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Level({ level }: { level: AlertLevel }) {
  const t = useT(shellMessages);
  const m = ALERT_LEVELS[level];
  const dark = contrastRatio("#0b0d11", m.color) > contrastRatio("#ffffff", m.color);
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-full px-2 text-xs font-bold" style={{ backgroundColor: m.color, color: dark ? "#0b0d11" : "#ffffff" }}>
      <span className="sr-only">{t("alertLevel", { numeral: m.numeral, name: m.name })}</span>
      <span aria-hidden>{`${m.numeral} ${m.name}`}</span>
    </span>
  );
}
