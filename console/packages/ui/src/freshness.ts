/**
 * One rule set for "how fresh is this" across the console, so a stream that is late on one page is late
 * on every page. The thresholds are a product decision; changing one changes every app.
 */
import { format, formatSeconds } from "@openkaldera/i18n";
import { uiMessages } from "./messages";

/** The four states. Unknown is grey, never green: no data is not good news. */
export type Freshness = "ok" | "late" | "stopped" | "unknown";

export const FRESHNESS_ORDER: Freshness[] = ["stopped", "late", "unknown", "ok"];

export type FreshnessKind = "stream" | "gatewayStream" | "gatewayReport" | "heartbeat";

/** Seconds after which a thing is late, and after which it is stopped. */
export const THRESHOLDS: Record<FreshnessKind, { late: number; stopped: number }> = {
  /** Waveform or derived stream at a hop: age of its newest sample. */
  stream: { late: 30, stopped: 120 },
  /** A stream at a gateway: records arrive about every second, so silence is noticed sooner. */
  gatewayStream: { late: 10, stopped: 30 },
  /** A gateway's pushed status report (the device service calls it offline after 30 s). */
  gatewayReport: { late: 15, stopped: 30 },
  heartbeat: { late: 90, stopped: 300 },
};

/** Latency limits for gateway streams (arrival − sample time), in seconds. */
export const GATEWAY_LATENCY = { late: 15, stopped: 60 };

/** Seconds since `iso` (≥ 0: clock skew can put a time slightly in the future), or null when there is none. */
export function ageSeconds(iso: string | number | Date | null | undefined, now: number = Date.now()): number | null {
  if (iso === null || iso === undefined || iso === "") return null;
  const t = iso instanceof Date ? iso.getTime() : typeof iso === "number" ? iso : Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (now - t) / 1000);
}

export function classify(kind: FreshnessKind, age: number | null): Freshness {
  if (age === null) return "unknown";
  const th = THRESHOLDS[kind];
  return age > th.stopped ? "stopped" : age > th.late ? "late" : "ok";
}

/** A gateway stream: the worse of its arrival age and its latency. Negative latency (skew) counts as zero. */
export function gatewayStreamFreshness(arrivalAge: number | null, latencySeconds: number | null): Freshness {
  const byArrival = classify("gatewayStream", arrivalAge);
  if (byArrival === "unknown") return "unknown";
  const lat = Math.max(0, latencySeconds ?? 0);
  const byLatency: Freshness = lat > GATEWAY_LATENCY.stopped ? "stopped" : lat > GATEWAY_LATENCY.late ? "late" : "ok";
  return worst([byArrival, byLatency]);
}

/** The most urgent of several states (stopped > late > unknown > ok). An empty list is unknown. */
export function worst(states: Freshness[]): Freshness {
  if (states.length === 0) return "unknown";
  for (const s of FRESHNESS_ORDER) if (states.includes(s)) return s;
  return "unknown";
}

/** Counts per state, for verdicts and legends. */
export function countStates(states: Freshness[]): Record<Freshness, number> {
  const out: Record<Freshness, number> = { ok: 0, late: 0, stopped: 0, unknown: 0 };
  for (const s of states) out[s]++;
  return out;
}

/** "<1 s", "3 sec", "12 min": a short duration; sub-second (and negative, from skew) reads "<1 s". */
export function shortDuration(seconds: number): string {
  return seconds < 1 ? format(uiMessages, "lessThanOneSecond") : formatSeconds(Math.round(seconds));
}

/** The shared wording: "3 sec behind", "stopped 12 min ago", "no data". */
export function ageText(age: number | null, state: Freshness): string {
  if (age === null || state === "unknown") return format(uiMessages, "freshNone");
  if (state === "stopped") return format(uiMessages, "freshStopped", { time: shortDuration(age) });
  return format(uiMessages, "freshBehind", { time: shortDuration(age) });
}

export function freshnessLabel(state: Freshness): string {
  return format(uiMessages, ({ ok: "freshOk", late: "freshLate", stopped: "freshStopped2", unknown: "freshUnknown" } as const)[state]);
}
