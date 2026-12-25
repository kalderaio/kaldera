/** Numbered pages under a table: "51–100 of 734", the page size, and first, previous, page n of m, next, last. */
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { IconButton, Select } from "@openkaldera/ui";
import { pickerMessages } from "../messages";

export const PAGE_SIZES = [25, 50, 100, 200] as const;

export function Pager({ page, size, total, onPage, onSize }: { page: number; size: number; total: number; onPage: (p: number) => void; onSize: (s: number) => void }) {
  const t = useT(pickerMessages);
  const pages = Math.max(1, Math.ceil(total / size));
  const from = total === 0 ? 0 : (page - 1) * size + 1;
  const to = Math.min(total, page * size);
  return (
    <nav aria-label={t("pageOf", { page, pages })} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4 py-2 text-sm">
      <span className="tabular-nums text-fg-muted">{t("pageShowing", { from: formatNumber(from), to: formatNumber(to), total: formatNumber(total) })}</span>
      <label className="flex items-center gap-2 text-fg-muted">
        {t("pageSize")}
        <Select width="auto" value={size} onChange={(e) => onSize(Number(e.target.value))} options={PAGE_SIZES.map((s) => ({ value: String(s), label: String(s) }))} />
      </label>
      <span className="ms-auto flex items-center gap-1">
        <IconButton label={t("pageFirst")} icon={ChevronFirst} disabled={page <= 1} onClick={() => onPage(1)} />
        <IconButton label={t("pagePrev")} icon={ChevronLeft} disabled={page <= 1} onClick={() => onPage(page - 1)} />
        <span className="px-2 tabular-nums text-fg">{t("pageOf", { page, pages })}</span>
        <IconButton label={t("pageNext")} icon={ChevronRight} disabled={page >= pages} onClick={() => onPage(page + 1)} />
        <IconButton label={t("pageLast")} icon={ChevronLast} disabled={page >= pages} onClick={() => onPage(pages)} />
      </span>
    </nav>
  );
}
