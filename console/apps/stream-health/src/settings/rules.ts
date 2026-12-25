import { z } from "zod";

/** A Go duration ("90s", "1h30m") in milliseconds, or null when it is not one. */
export function parseDuration(s: string): number | null {
  const unit: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
  const t = s.trim();
  if (!/^(\d+(\.\d+)?(ms|s|m|h))+$/.test(t)) return null;
  let ms = 0;
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)) ms += Number(m[1]) * unit[m[2]!]!;
  return ms > 0 ? ms : null;
}

/** Milliseconds as a short duration: 45s, 15m, 1h30m. */
export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  return h ? (m ? `${h}h${m}m` : `${h}h`) : `${m}m`;
}

const owner = z.object({ team: z.string().nullish().transform((v) => v ?? ""), webhook: z.string().nullish() });
const app = z.object({ name: z.string(), input_channel: z.string(), output_location: z.string(), output_channel: z.string(), freshness: z.string() });

export const platformRulesSchema = z.object({
  stale_after: z.string().nullish().transform((v) => v ?? ""),
  owners: z.record(z.string(), owner).nullish().transform((v) => v ?? {}),
  kafka_lag: z
    .object({ after: z.string().nullish().transform((v) => v ?? ""), groups: z.record(z.string(), z.string()).nullish().transform((v) => v ?? {}) })
    .nullish()
    .transform((v) => v ?? { after: "", groups: {} }),
  apps: z.array(app).nullish().transform((v) => v ?? []),
});
export type PlatformRules = z.infer<typeof platformRulesSchema>;
export type AppRule = PlatformRules["apps"][number];

export const EMPTY_RULES: PlatformRules = { stale_after: "", owners: {}, kafka_lag: { after: "", groups: {} }, apps: [] };

/** The rules as the service stores them: empty webhooks dropped. */
export function toDoc(r: PlatformRules): unknown {
  const owners = Object.fromEntries(
    Object.entries(r.owners)
      .filter(([, o]) => o.team || o.webhook)
      .map(([k, o]) => [k, o.webhook ? { team: o.team, webhook: o.webhook } : { team: o.team }]),
  );
  const groups = Object.fromEntries(Object.entries(r.kafka_lag.groups).filter(([, v]) => v.trim() !== ""));
  return { stale_after: r.stale_after, owners, kafka_lag: { after: r.kafka_lag.after, groups }, apps: r.apps };
}

/** How many leaf values differ between two JSON values. */
export function countChanges(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    let n = 0;
    for (const k of keys) n += countChanges((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
    return n;
  }
  return a === undefined && b === undefined ? 0 : 1;
}

export const SID_RE = /^FDSN:[A-Z0-9]{1,8}_[A-Z0-9-]{1,8}_[A-Z0-9-]{0,8}_[A-Z0-9]_[A-Z0-9]+_[A-Z0-9]$/;

/** NET.STA.LOC.CHA from an FDSN source identifier, for labels. */
export function shortSid(sid: string): string {
  const p = sid.replace(/^FDSN:/, "").split("_");
  return p.length === 6 ? `${p[0]}.${p[1]}.${p[2]}.${p[3]}${p[4]}${p[5]}` : sid;
}
