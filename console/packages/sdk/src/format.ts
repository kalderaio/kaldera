import { format } from "@openkaldera/i18n";
import { sdkMessages } from "./messages";
import type { StationStatus } from "./schemas";

// Station-specific formatting and limits. Generic formatting lives in @openkaldera/ui and is re-exported here.
export { formatBytes, formatDateTime, formatNumber, formatRelative, formatTime, parseTime } from "@openkaldera/ui";

/** Station status labels in the current locale. Call the function at render time. */
export const STATUS_LABEL: Record<StationStatus, () => string> = {
  online: () => format(sdkMessages, "online"),
  offline: () => format(sdkMessages, "offline"),
  never_seen: () => format(sdkMessages, "neverSeen"),
};

/** Backlog above this many bytes is shown as needing attention. */
export const BACKLOG_ATTENTION_BYTES = 5 * 1024 * 1024;

/** Sample interval bounds, matching the device service validation. */
export const SAMPLE_INTERVAL_MIN_MS = 10;
export const SAMPLE_INTERVAL_MAX_MS = 3_600_000;

export function validateSampleInterval(ms: number): string | null {
  if (!Number.isInteger(ms)) return format(sdkMessages, "intervalWhole");
  if (ms < SAMPLE_INTERVAL_MIN_MS || ms > SAMPLE_INTERVAL_MAX_MS) {
    return format(sdkMessages, "intervalRange", { min: SAMPLE_INTERVAL_MIN_MS, max: SAMPLE_INTERVAL_MAX_MS });
  }
  return null;
}

/** Sequence health for one channel: complete when nothing is missing between min and max. */
export function channelHealth(missing: number, count: number): "healthy" | "gaps" | "empty" {
  if (count === 0) return "empty";
  return missing === 0 ? "healthy" : "gaps";
}
