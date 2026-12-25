/** The samples table in pages, newest first: one page of rows in the DOM, whatever the query returned. */
export const PAGE_SIZE = 50;

export function pageOf<T>(rows: readonly T[], page: number, size = PAGE_SIZE): { rows: T[]; page: number; pageCount: number } {
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(Math.max(1, page), pageCount);
  // Rows arrive oldest first; page 1 is the newest.
  const end = rows.length - (p - 1) * size;
  const start = Math.max(0, end - size);
  return { rows: rows.slice(start, end).reverse(), page: p, pageCount };
}
