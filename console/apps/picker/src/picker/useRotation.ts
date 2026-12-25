/**
 * The seismogram's tracks rotated to Z, R, T while the toggle is on: each station's back-azimuth from the event's
 * location, else from the particle motion of its first P arrival (the workbench's polarisation).
 */
import { useEffect, useMemo, useState } from "react";
import { dataKey, type PhasePick, type SeismoTrack, type TraceRange, type WaveClient } from "@openkaldera/wavecharts";
import type { CatalogEvent, StationPosition, Volcano } from "../api";
import { geometry, positionOf, sourceOf } from "./tools/geometry";
import { horizontalPairs, rotateTracks } from "./tools/rotation";

export type Rotation = {
  tracks: SeismoTrack[];
  /** Stations that have both horizontals shown. */
  pairs: number;
  /** Of those, the ones without a back-azimuth yet. */
  missing: string[];
  basis: "origin" | "particle";
};

export function useRotation(o: { enabled: boolean; tracks: SeismoTrack[]; available: string[]; event: CatalogEvent | null; volcano: Volcano | null; positions: StationPosition[]; picks: PhasePick[]; client: WaveClient }): Rotation {
  const pairs = useMemo(() => horizontalPairs(o.tracks, o.available), [o.tracks, o.available]);
  const source = o.event?.origin ? sourceOf(o.event, o.volcano, o.positions) : null;
  const [particle, setParticle] = useState<Map<string, number>>(new Map());

  const fromOrigin = useMemo(() => {
    const m = new Map<string, number>();
    if (!source) return m;
    for (const p of pairs) {
      const st = positionOf(p.h1.sid, o.positions);
      if (st) m.set(p.base, Math.round(geometry(source, st).backAzimuth * 10) / 10);
    }
    return m;
  }, [source?.latitude, source?.longitude, pairs, o.positions]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickKey = o.picks.filter((p) => p.phase === "P").map((p) => `${p.sid}@${Math.round(p.time)}`).join(",");
  useEffect(() => {
    if (!o.enabled || source || pairs.length === 0) return;
    let live = true;
    void Promise.all(
      pairs.map(async (p): Promise<[string, number] | null> => {
        const pick = o.picks.find((x) => x.phase === "P" && (x.sid === p.z || x.sid === p.h1.sid || x.sid === p.h2.sid));
        if (!pick || !p.z) return null;
        const sids = [p.z, p.h1.sid, p.h2.sid];
        await Promise.all(sids.map((sid) => o.client.response(sid, pick.time).catch(() => null)));
        await o.client.fetchWaveformCached(dataKey(p.z), p.z, Math.floor(pick.time - 5000), Math.ceil(pick.time + 5000), true).catch(() => null);
        const range = (sid: string): TraceRange => ({ key: dataKey(sid), sid, t0: pick.time - 2000, t1: pick.time + 2000, correction: null });
        const ranges: [TraceRange, TraceRange, TraceRange] = [range(p.z), range(p.h1.sid), range(p.h2.sid)];
        const r = await o.client.workbenchParticle(ranges, [pick.time - 50, pick.time + 500]).catch(() => null);
        return r?.polarization ? [p.base, Math.round(r.polarization.backAzimuth * 10) / 10] : null;
      }),
    ).then((rs) => live && setParticle(new Map(rs.filter((x): x is [string, number] => !!x))));
    return () => {
      live = false;
    };
  }, [o.enabled, !!source, pairs, pickKey, o.client]); // eslint-disable-line react-hooks/exhaustive-deps

  const baz = source ? fromOrigin : particle;
  const bazKey = [...baz].map(([k, v]) => `${k}=${v}`).join(",");
  const tracks = useMemo(() => (o.enabled ? rotateTracks(o.tracks, pairs, baz) : o.tracks), [o.enabled, o.tracks, pairs, bazKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return { tracks, pairs: pairs.length, missing: pairs.filter((p) => !baz.has(p.base)).map((p) => p.station), basis: source ? "origin" : "particle" };
}
