import { formatDateTime, formatRelative } from "./format";

/**
 * A moment in a table: the date and time in full (UTC, as everywhere in the console), with how long ago under it,
 * so a row can be read exactly and at a glance.
 */
export function When({ at, now }: { at: string; now?: number }) {
  return (
    <time dateTime={at} className="block whitespace-nowrap">
      <span className="block tabular-nums text-fg">{formatDateTime(at)}</span>
      <span className="block text-xs text-fg-muted">{formatRelative(at, now)}</span>
    </time>
  );
}
