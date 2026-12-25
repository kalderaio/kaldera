import { isRetired, type NetworkDocument } from "@openkaldera/registry";

/**
 * Stations in the registry, for "register a station": those without a valid device token first, then those that
 * have one (a second token replaces a lost one; revoke the old one after). Retired stations are left out.
 */
export function stationsNeedingToken(
  doc: NetworkDocument,
  tokens: { subject: string; kind: string; revoked_at?: string | null; expires_at: string; never_expires?: boolean }[],
  now = Date.now(),
): { code: string; name: string; hasToken: boolean }[] {
  const valid = new Set(
    tokens
      .filter((t) => t.kind === "device" && !t.revoked_at && (t.never_expires || Date.parse(t.expires_at) > now))
      .map((t) => t.subject),
  );
  return doc.sites
    .filter((s) => s.kind === "station" && s.code && !isRetired(s))
    .map((s) => ({ code: s.code, name: s.display_name, hasToken: valid.has(s.code) }))
    .sort((a, b) => Number(a.hasToken) - Number(b.hasToken) || a.code.localeCompare(b.code));
}

/** The settings a station's agent needs, as KEY=value lines; values not known here are named in angle brackets. */
export function agentSettings(code: string, placeholders: { token: string; ingest: string; device: string }): string {
  return [`STATION_ID=${code}`, `DEVICE_TOKEN=<${placeholders.token}>`, `INGEST_URL=<${placeholders.ingest}>`, `DEVICE_URL=<${placeholders.device}>`].join("\n");
}
