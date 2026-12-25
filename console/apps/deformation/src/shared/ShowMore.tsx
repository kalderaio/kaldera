import { useState } from "react";
import { Button } from "@openkaldera/ui";
import { useDT } from "./frame";

const PAGE = 100;

/** Long tables render a page at a time; the rest is one click away. */
export function usePaged<T>(rows: T[]) {
  const [limit, setLimit] = useState(PAGE);
  return { shown: rows.length > limit ? rows.slice(0, limit) : rows, more: Math.max(0, rows.length - limit), next: () => setLimit((l) => l + PAGE * 5) };
}

export function ShowMore({ more, onClick }: { more: number; onClick: () => void }) {
  const t = useDT();
  if (more <= 0) return null;
  return (
    <div className="border-t border-line px-[min(1rem,var(--d-pad))] py-2 text-center">
      <Button size="sm" variant="link" onClick={onClick}>
        {t("showMore", { count: Math.min(more, PAGE * 5) })}
      </Button>
    </div>
  );
}
