/**
 * The amplitude scale held while the analyst moves through time. A scale fitted to each view would change as the
 * view pans from an event to quiet noise, and the noise would be blown up to look like an event. So the scale is
 * fitted once, to the selected window when its data has loaded, and kept while panning and zooming in time; it is
 * fitted again only when the window, the channels, the filter or the scaling mode change, or on reset (R).
 * Signals larger than the held scale spill over the neighbouring tracks with shared scaling, and clip at the
 * track's edge with per-track scaling. The trace centre still follows the data (it is the offset, not the scale).
 */
export type Extent = { centre: number; half: number } | null;

export type ScaleLock = { key: string; halves: Map<string, number> };

/** The key of what the lock depends on: the channels (in order), the filter and the scaling mode. */
export function lockKey(trackIds: readonly string[], filter: string | null, scaling: "shared" | "track"): string {
  return `${scaling}|${filter ?? ""}|${trackIds.join(",")}`;
}

const SHARED = "*";

/**
 * The scales for one response, and the lock to keep. `settled` says the window's data has finished loading: only
 * then is a scale fitted from it held (a half-loaded window would hold too small a scale).
 */
export function heldScales(
  lock: ScaleLock | null,
  key: string,
  trackIds: readonly string[],
  extents: readonly Extent[],
  scaling: "shared" | "track",
  settled: boolean,
): { scales: { centre: number; half: number }[]; lock: ScaleLock | null } {
  const held = lock && lock.key === key ? lock : { key, halves: new Map<string, number>() };
  const fitted = Math.max(0, ...extents.map((e) => e?.half ?? 0));
  const scales = trackIds.map((id, i) => {
    const e = extents[i] ?? null;
    const name = scaling === "shared" ? SHARED : id;
    let half = held.halves.get(name);
    if (half === undefined) {
      const fit = scaling === "shared" ? fitted : (e?.half ?? 0);
      if (settled && fit > 0) held.halves.set(name, fit);
      half = fit > 0 ? fit : scaling === "shared" ? 1e-12 : 1;
    }
    return { centre: e?.centre ?? 0, half: Math.max(1e-12, half) };
  });
  return { scales, lock: held.halves.size ? held : lock && lock.key === key ? lock : null };
}
