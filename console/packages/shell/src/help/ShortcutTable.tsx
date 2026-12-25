import { Keys } from "./Keys";

export type ShortcutRow = { keys: readonly string[]; action: string; group?: string };

/** Shortcuts as a keys / action table; grouped rows go under their heading, in first-seen order. */
export function ShortcutTable({ rows, label, headingLevel = 5 }: { rows: readonly ShortcutRow[]; label: (k: string) => string; headingLevel?: 3 | 4 | 5 }) {
  const H = `h${headingLevel}` as "h3" | "h4" | "h5";
  const groups: { name: string | undefined; rows: ShortcutRow[] }[] = [];
  for (const r of rows) {
    const g = groups.find((x) => x.name === r.group);
    if (g) g.rows.push(r);
    else groups.push({ name: r.group, rows: [r] });
  }
  return (
    <div className="space-y-3">
      {groups.map((g, i) => (
        <div key={g.name ?? i}>
          {g.name && <H className="mb-1 text-xs font-semibold text-fg-muted">{label(g.name)}</H>}
          <dl className="grid grid-cols-[8.5rem_1fr] overflow-hidden rounded-lg border border-line text-sm">
            {g.rows.map((r, j) => (
              <div key={j} className="contents [&>*]:border-line [&:not(:first-child)>*]:border-t">
                <dt className="bg-surface-2 px-2.5 py-1.5">
                  <Keys keys={r.keys} />
                </dt>
                <dd className="px-3 py-1.5 text-fg">{label(r.action)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}
