/** Speed assumed when only one station saw the flow, m/s: a typical lahar front on a volcano's lower slopes. */
const DEFAULT_SPEED_MS = 5;

type Sighting = { distance_km: number; onset: string };

/** Where the front is now along the river, in km from the summit, extrapolated at the speed. */
export function frontNowKm(sightings: Sighting[], speedMs: number | null, now: number): number | null {
  const s = [...sightings].sort((a, b) => a.distance_km - b.distance_km);
  if (s.length === 0) return null;
  const first = s[0]!;
  const v = speedMs ?? DEFAULT_SPEED_MS;
  return first.distance_km + (Math.max(0, now - Date.parse(first.onset)) / 1000) * v / 1000;
}

export const kmh = (ms: number) => Math.round(ms * 3.6);
