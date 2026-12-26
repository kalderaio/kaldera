import { useState } from "react";
import { Check, Plus } from "lucide-react";
import { Button, Input, textMatches } from "@openkaldera/ui";
import type { SourceTargets } from "../api/data";
import { GROUPS, SOURCES, type Source } from "../api/sources";
import { allSeries, MAX_LANES, type NewSeries, type Spec } from "../model/spec";
import { useCT } from "../text";
import type { Names } from "./names";

const SHOWN = 6;

/** Everything measured at the volcano, by discipline. What it does not measure is said so instead of hidden. */
export function AddData({ spec, targets, names, can, onAdd }: { spec: Spec; targets: Map<string, SourceTargets>; names: Names; can: (permission: string) => boolean; onAdd: (s: NewSeries) => void }) {
  const t = useCT();
  const [q, setQ] = useState("");
  const [all, setAll] = useState<ReadonlySet<string>>(new Set());
  const on = new Set(allSeries(spec).map((s) => `${s.source} ${s.target}`));
  const full = spec.lanes.length >= MAX_LANES;
  const found = SOURCES.filter((s) => can(s.permission)).map((s) => {
    const list = (targets.get(s.id)?.targets ?? []).map((x, slot) => ({ ...x, slot, name: names.name({ source: s.id, target: x.id }) }));
    return { s, list: q.trim() ? list.filter((x) => textMatches(q, `${t(`group_${s.group}`)} ${t(s.label)} ${x.name}`)) : list, state: targets.get(s.id) };
  });
  const groups = GROUPS.map((g) => ({ g, rows: found.filter((f) => f.s.group === g && (!q.trim() || f.list.length > 0)) })).filter((x) => x.rows.length);
  const add = (s: Source, x: { id: string; slot: number }) => onAdd({ source: s.id, target: x.id, slot: x.slot, style: s.style, scale: s.scale });
  return (
    <div className="flex flex-col gap-3">
      <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("searchData")} placeholder={t("searchData")} />
      {full && <p className="text-xs text-warn">{t("boardFull", { n: MAX_LANES })}</p>}
      {groups.length === 0 && <p className="text-sm text-fg-muted">{t("nothingFound")}</p>}
      {groups.map(({ g, rows }) => (
        <section key={g} aria-labelledby={`correlate-${g}`}>
          <h2 id={`correlate-${g}`} className="mb-1 text-xs font-semibold text-fg-muted">
            {t(`group_${g}`)}
          </h2>
          <ul className="flex flex-col">
            {rows.map(({ s, list, state }) => {
              const more = !q.trim() && !all.has(s.id) && list.length > SHOWN + 1;
              const shown = more ? list.slice(0, SHOWN) : list;
              const single = list.length === 1 && list[0]!.id === "";
              return (
                <li key={s.id} className="border-b border-line py-1.5 last:border-b-0">
                  {!single && s.id !== "scalar" && <div className="text-sm font-medium text-fg">{t(s.label)}</div>}
                  {list.length === 0 && <p className="text-xs text-fg-muted">{state?.pending ? t("loading") : state?.error ? t("sourceFailed") : t("notHere")}</p>}
                  <ul className={single || s.id === "scalar" ? "flex flex-col gap-1" : "mt-1 flex flex-wrap gap-1"}>
                    {shown.map((x) => {
                      const has = on.has(`${s.id} ${x.id}`);
                      const Icon = has ? Check : Plus;
                      return (
                        <li key={x.id} className="max-w-full">
                          <button
                            type="button"
                            disabled={full}
                            onClick={() => add(s, x)}
                            aria-label={`${t("addNamed", { name: x.name })}${has ? ` (${t("onBoard")})` : ""}`}
                            title={has ? t("onBoard") : undefined}
                            className="flex min-h-6 max-w-full items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-start text-xs text-fg hover:border-control hover:bg-surface-2 disabled:opacity-50"
                          >
                            <Icon aria-hidden className={has ? "size-3.5 shrink-0 text-ok" : "size-3.5 shrink-0 text-fg-muted"} />
                            <span className="min-w-0 break-words">{single ? t(s.label) : names.target({ source: s.id, target: x.id }) || x.name}</span>
                          </button>
                        </li>
                      );
                    })}
                    {more && (
                      <li>
                        <Button size="xs" variant="ghost" onClick={() => setAll(new Set([...all, s.id]))}>
                          {t("moreTargets", { n: list.length - SHOWN })}
                        </Button>
                      </li>
                    )}
                  </ul>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
