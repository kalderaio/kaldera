export interface Group<T> {
  key: string;
  label: string;
  items: T[];
}

export interface Section<T> extends Group<T> {
  /** Grid columns the layer spans. */
  span: number;
  /** Items per column inside the layer; items fill a column before moving to the next. */
  rows: number;
}

/** Most services one column of a layer holds before the layer continues in the next column. */
export const MAX_PER_COLUMN = 4;

/** Lays each layer out as its own section: up to `cap` items per column, spanning as many grid columns as that needs. */
export function layoutSections<T>(groups: Group<T>[], columns: number, cap = MAX_PER_COLUMN): Section<T>[] {
  const n = Math.max(1, columns);
  return groups
    .filter((g) => g.items.length > 0)
    .map((g) => {
      const span = Math.min(n, Math.ceil(g.items.length / cap));
      return { ...g, span, rows: Math.ceil(g.items.length / span) };
    });
}
