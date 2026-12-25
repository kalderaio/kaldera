/** One type in the vocabulary: order controls, its chip, names, how many events use it (a bar), and its state. */
import clsx from "clsx";
import { ArrowDown, ArrowUp, Pencil } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { IconButton } from "@openkaldera/ui";
import type { EventType } from "../api/eventTypes";
import { settingsMessages } from "../messages";
import { TypeChip } from "../shared/TypeChip";

export function TypeRow({ type, count, max, admin, first, last, onMove, onEdit }: { type: EventType; count: number; max: number; admin: boolean; first: boolean; last: boolean; onMove: (d: -1 | 1) => void; onEdit: () => void }) {
  const t = useT(settingsMessages);
  const locale = useLocale();
  const local = locale === "id" ? type.name_id || type.name_en : type.name_en;
  const other = locale === "id" ? type.name_en : type.name_id;
  return (
    <li className={clsx("grid grid-cols-[auto_6.5rem_minmax(0,1fr)_minmax(6rem,12rem)_auto] items-center gap-3 px-3 py-2", !type.active && "bg-surface-2/50")}>
      <span className="flex flex-col">
        {admin && (
          <>
            <IconButton icon={ArrowUp} label={t("moveUp", { code: type.code })} disabled={first} onClick={() => onMove(-1)} />
            <IconButton icon={ArrowDown} label={t("moveDown", { code: type.code })} disabled={last} onClick={() => onMove(1)} />
          </>
        )}
      </span>
      <span>
        <TypeChip code={type.code} color={type.color} title={local} muted={!type.active} />
      </span>
      <span className="min-w-0">
        <span className={clsx("block truncate text-sm font-medium", type.active ? "text-fg" : "text-fg-muted")}>{local}</span>
        <span className="block truncate text-xs text-fg-muted">
          {other && other !== local ? other : ""}
          {type.observation && <span className="font-mono">{other && other !== local ? " · " : ""}{type.observation}</span>}
        </span>
      </span>
      <span className="flex items-center gap-2" title={t("inUse", { count })}>
        <span aria-hidden className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2">
          <span className="block h-full rounded-full" style={{ width: `${max ? Math.max(count ? 3 : 0, (100 * count) / max) : 0}%`, backgroundColor: type.color }} />
        </span>
        <span className="w-16 text-end text-xs tabular-nums text-fg-muted">{t("inUse", { count })}</span>
      </span>
      <span className="flex items-center gap-2">
        {!type.active && <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold text-fg-muted">{t("inactive")}</span>}
        {admin && (
          <IconButton icon={Pencil} label={`${t("edit")} ${type.code}`} onClick={onEdit} />
        )}
      </span>
    </li>
  );
}
