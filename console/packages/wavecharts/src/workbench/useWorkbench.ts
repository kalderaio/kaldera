/** Loading and analysis for the workbench: samples and responses into the worker, then its results, latest wins. */
import { useEffect, useRef, useState } from "react";
import type { WaveClient } from "../client";
import { dataKey } from "../chart/seismogram/format";
import type { ChannelResponse } from "../dsp/response";
import type { Correction, Processing, TraceRange } from "../engine/workbench";

/** At most this much is fetched as raw samples (the chart endpoint's own limit is 6 h). */
export const MAX_RANGE_MS = 2 * 3600_000;

type Loaded = { status: "loading" | "ready" | "error"; error: string | null; responses: Map<string, ChannelResponse | null>; version: number };

const covered = (cov: [number, number][], t0: number, t1: number, slack: number) => cov.some(([a, b]) => a <= t0 + slack && b >= t1 - slack);

/** Makes sure the worker holds raw samples and the response of each SID over [t0, t1). */
export function useLoaded(client: WaveClient, sids: string[], t0: number, t1: number): Loaded {
  const [state, setState] = useState<Loaded>({ status: "loading", error: null, responses: new Map(), version: 0 });
  const key = sids.join(",");
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, status: "loading", error: null }));
    void (async () => {
      try {
        const responses = new Map<string, ChannelResponse | null>();
        await Promise.all(
          sids.map(async (sid) => {
            const [cov, resp] = await Promise.all([client.coverage(dataKey(sid)), client.response(sid, t0).catch(() => null)]);
            responses.set(sid, resp);
            const rate = resp?.sample_rate || 100;
            if (!covered(cov, t0, t1, 2000 / rate)) await client.fetchWaveform(dataKey(sid), sid, t0, t1);
          }),
        );
        if (live) setState((s) => ({ status: "ready", error: null, responses, version: s.version + 1 }));
      } catch (e) {
        if (live) setState((s) => ({ ...s, status: "error", error: e instanceof Error ? e.message : String(e) }));
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key, t0, t1]);
  return state;
}

/**
 * Runs `run` when `deps` change (after `delayMs` without a change), keeping only the latest result. While a call
 * is in flight the next waits, so a drag never queues more than one request in the worker.
 */
export function useLatest<T>(run: (() => Promise<T>) | null, deps: unknown[], delayMs = 0): { data: T | null; pending: boolean } {
  const [data, setData] = useState<T | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const next = useRef<(() => Promise<T>) | null>(null);
  const seq = useRef(0);
  const pump = useRef<() => void>(() => {});
  pump.current = () => {
    if (busy.current || !next.current) return;
    const fn = next.current;
    next.current = null;
    busy.current = true;
    const id = ++seq.current;
    fn().then(
      (v) => {
        busy.current = false;
        if (id === seq.current && !next.current) {
          setData(v);
          setPending(false);
        }
        pump.current();
      },
      () => {
        busy.current = false;
        if (!next.current) setPending(false);
        pump.current();
      },
    );
  };
  useEffect(() => {
    if (!run) {
      next.current = null;
      setData(null);
      setPending(false);
      return;
    }
    setPending(true);
    const t = setTimeout(() => {
      next.current = run;
      pump.current();
    }, delayMs);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, pending };
}

export function rangeOf(sid: string, t0: number, t1: number, correction: Correction, process?: Processing): TraceRange {
  return process ? { key: dataKey(sid), sid, t0, t1, correction, process } : { key: dataKey(sid), sid, t0, t1, correction };
}
