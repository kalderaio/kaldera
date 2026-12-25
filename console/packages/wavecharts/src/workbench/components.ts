/** The three components of a channel's station and instrument, from FDSN source identifiers. */

/** "FDSN:XX_ST01_00_H_H_Z" → "FDSN:XX_ST01_00_H_H_" and "Z". */
function split(sid: string): [string, string] {
  return [sid.slice(0, -1), sid.slice(-1)];
}

/** The station code of a SID ("ST01"), or the SID itself when it is not one. */
export function stationOf(sid: string): string {
  const m = /^FDSN:[^_]+_([^_]+)_/.exec(sid);
  return m ? m[1]! : sid;
}

/** NET.STA, as volcano settings name stations. */
export function netStaOf(sid: string): string {
  const m = /^FDSN:([^_]+)_([^_]+)_/.exec(sid);
  return m ? `${m[1]}.${m[2]}` : sid;
}

/** "HHZ" from a SID. */
export function channelCode(sid: string): string {
  const parts = sid.split("_");
  return parts.length >= 3 ? parts.slice(-3).join("") : sid;
}

/**
 * Z, N and E (or Z, 1 and 2) of the same station, location and instrument as `sid`, from the available SIDs, in
 * that order. Fewer than three when some are missing.
 */
export function componentsOf(sid: string, available: string[]): string[] {
  const [base] = split(sid);
  const have = new Map(available.filter((s) => s.startsWith(base) && s.length === sid.length).map((s) => [split(s)[1], s]));
  const z = have.get("Z");
  const n = have.get("N") ?? have.get("1");
  const e = have.get("E") ?? have.get("2");
  return [z, n, e].filter((s): s is string => !!s);
}
