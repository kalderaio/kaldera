import { useCallback, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router";
import { useStations } from "../api/client";
import { linkWindow } from "../model/deepLink";
import { parseRange, rangeParams, type Preset, type Range } from "../model/range";

const MEMORY = "kal.deformation.view";
const SHARED = ["range", "from", "to", "ref"] as const;

function remembered(): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(MEMORY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * The window and reference frame every page shares, in the URL (so a link reproduces the view) and remembered for
 * this tab, so the app's menu (whose links carry no query) opens the next page on the same view. A reference station
 * is remembered for its own volcano only. The console keeps the volcano itself.
 * Without ?ref= the reference is the volcano's own reference station.
 */
export function useWorkspace() {
  const [raw, setParams] = useSearchParams();
  const linked = useMemo(() => linkWindow(raw, Date.now()), [raw]);
  const params = linked ?? raw;
  const volcano = params.get("volcano") ?? "";
  const hasOwn = SHARED.some((k) => params.has(k));
  useEffect(() => {
    if (linked) {
      setParams(linked, { replace: true });
      return;
    }
    if (hasOwn) {
      const keep: Record<string, string> = { volcano };
      for (const k of SHARED) if (params.get(k)) keep[k] = params.get(k)!;
      try {
        sessionStorage.setItem(MEMORY, JSON.stringify(keep));
      } catch {
        // per-tab memory is a convenience
      }
      return;
    }
    const mem = remembered();
    const next = new URLSearchParams(params);
    for (const k of SHARED) if (mem[k] && (k !== "ref" || (mem.volcano ?? "") === volcano)) next.set(k, mem[k]);
    if (next.toString() === params.toString()) return;
    setParams(next, { replace: true });
  }, [hasOwn, linked, params, setParams, volcano]);

  const key = SHARED.map((k) => params.get(k) ?? "").join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const range: Range = useMemo(() => parseRange(params, Date.now()), [key]);
  const stations = useStations();
  const ownReference = stations.data?.stations.find((s) => s.role === "reference")?.code ?? "";
  const reference = params.get("ref") || ownReference;

  const set = useCallback(
    (patch: Record<string, string>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v) next.set(k, v);
            else next.delete(k);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  return {
    range,
    win: { from: range.from, to: range.to },
    reference,
    params,
    set,
    setPreset: (p: Preset) => set(rangeParams({ preset: p })),
    setSpan: (from: number, to: number) => set(rangeParams({ from, to })),
    setReference: (r: string) => set({ ref: r === ownReference ? "" : r }),
    volcano: stations.data?.volcano.id ?? volcano,
  };
}
