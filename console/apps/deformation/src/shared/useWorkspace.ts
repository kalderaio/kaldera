import { useCallback, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router";
import { useStations } from "../api/client";
import { linkWindow } from "../model/deepLink";
import { parseRange, rangeParams, type Preset, type Range } from "../model/range";

const MEMORY = "kal.deformation.view";
const SHARED = ["volcano", "range", "from", "to", "ref"] as const;
const WINDOW = ["range", "from", "to"] as const;

function remembered(): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(MEMORY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * The volcano, window and reference frame every page shares, in the URL (so a link reproduces the view) and
 * remembered for this tab, so the app's menu (whose links carry no query) opens the next page on the same view.
 * Without ?ref= the reference is the volcano's own reference station.
 */
export function useWorkspace() {
  const [raw, setParams] = useSearchParams();
  const linked = useMemo(() => linkWindow(raw, Date.now()), [raw]);
  const params = linked ?? raw;
  const hasOwn = SHARED.some((k) => params.has(k));
  useEffect(() => {
    if (linked) {
      setParams(linked, { replace: true });
      return;
    }
    if (hasOwn) {
      const keep: Record<string, string> = {};
      for (const k of SHARED) if (params.get(k)) keep[k] = params.get(k)!;
      try {
        sessionStorage.setItem(MEMORY, JSON.stringify(keep));
      } catch {
        // per-tab memory is a convenience
      }
      return;
    }
    const mem = remembered();
    if (Object.keys(mem).length === 0) return;
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(mem)) next.set(k, v);
    setParams(next, { replace: true });
  }, [hasOwn, linked, params, setParams]);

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
    volcano: stations.data?.volcano.id ?? params.get("volcano") ?? "",
    volcanoes: stations.data?.volcanoes ?? [],
    /** Another volcano keeps the window; its stations, lines and reference are its own. */
    setVolcano: (id: string) => {
      const next = new URLSearchParams();
      for (const k of WINDOW) if (params.get(k)) next.set(k, params.get(k)!);
      next.set("volcano", id);
      setParams(next, { replace: true });
    },
  };
}
