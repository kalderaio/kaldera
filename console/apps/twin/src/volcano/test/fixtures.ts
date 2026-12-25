/**
 * The twin's volcano answers, recorded from the running service and moved in time so they end now, for the app's page
 * tests and the console's accessibility check.
 */
import recorded from "./recorded.json";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function shift<T>(v: T, by: number): T {
  if (typeof v === "string") return (ISO.test(v) ? new Date(Date.parse(v) + by).toISOString() : v) as T;
  if (Array.isArray(v)) return v.map((x) => shift(x, by)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x, by)])) as T;
  return v;
}

export function volcanoData(now = Date.now()) {
  const { recorded_at, ...rest } = recorded;
  const d = structuredClone(shift(rest, now - Date.parse(recorded_at)));
  if (d.state.thermal.status !== "ok") Object.assign(d.state, { thermal: thermalPart(d.state.times, now) });
  const run = {
    id: "fr-1",
    name: "//twin.openkaldera.org/forwardRuns/fr-1",
    volcano: "volcano1",
    title: "Preferred source, checked",
    notes: "Same as the fitted model.",
    result: d.forward,
    created_at: new Date(now - 86_400_000).toISOString(),
    created_by: "user:analyst@example.org",
    updated_at: new Date(now - 86_400_000).toISOString(),
  };
  return { ...d, runs: [run] };
}

/** A crater camera with a dome region warming past its limit and a summit hotspot, over the state's bins. */
function thermalPart(times: string[], now: number) {
  const n = times.length;
  const dome = times.map((_, i) => (i % 3 === 0 ? null : Math.round((95 + (i / n) * 80) * 10) / 10));
  const frame = times.map((_, i) => (i % 3 === 0 ? null : 40 + (i % 7)));
  const vrp = times.map((_, i) => (i === n - 6 ? 42.5 : i === n - 30 ? 18 : null));
  return {
    status: "ok",
    cameras: [
      {
        sid: "FDSN:XX_STN01_CM_Y_I_T",
        station: "STN01",
        label: "Crater rim, thermal",
        enabled: true,
        latest_frame_at: new Date(now - 60_000).toISOString(),
        rois: [
          { id: "dome", label: "Lava dome", kind: "polygon", metric: "p95", threshold_c: 150, latest: { at: new Date(now - 60_000).toISOString(), value_c: 172.4, baseline_c: 118, z: 4.1, anomalous: true }, peak_c: dome, anomalies: times.map((_, i) => (i > n - 4 ? 1 : 0)) },
          { id: "frame", label: "Whole frame", kind: "frame", metric: "max", threshold_c: null, latest: { at: new Date(now - 60_000).toISOString(), value_c: 46, baseline_c: 44, z: 0.4, anomalous: false }, peak_c: frame, anomalies: times.map(() => 0) },
        ],
      },
    ],
    hotspots: { radius_km: 5, count_24h: 3, count_7d: 5, last_at: new Date(now - 6 * 3_600_000).toISOString(), peak_vrp_24h_mw: 42.5, pixels: vrp.map((v) => (v ? 3 : 0)), vrp_mw: vrp },
    alarms: [{ id: "volcano1.dome.threshold", kind: "roi_threshold", level: "warning", value: 172.4, threshold: 150, at: new Date(now - 60_000).toISOString(), camera: "FDSN:XX_STN01_CM_Y_I_T", roi: "dome", detail: "Crater rim, thermal Lava dome: p95 172.4 °C at or above 150 °C" }],
  };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** Answers a request under /api/twin/v1/volcanoes, or null for any other path. */
export function twinVolcanoApi(url: string, init?: RequestInit, data = volcanoData()): Response | null {
  const p = url.split("?")[0]!;
  const prefix = "/api/twin/v1/volcanoes";
  if (p !== prefix && !p.startsWith(prefix + "/")) return null;
  const r = p.slice(prefix.length);
  const method = (init?.method ?? "GET").toUpperCase();
  if (r === "") return json({ volcanoes: data.volcanoes });
  const m = /^\/([^/]+)(\/.*)?$/.exec(r)!;
  if (decodeURIComponent(m[1]!) !== "volcano1") return json({ error: "volcano not found" }, 404);
  const rest = m[2] ?? "";
  if (rest === "/state") return json(data.state);
  if (rest === "/scene") {
    const at = new URLSearchParams(url.split("?")[1] ?? "").get("at");
    return json(at ? { ...data.scene, at, live: false } : data.scene);
  }
  if (rest === "/forward") return json(data.forward);
  if (rest === "/runs" && method === "GET") return json({ runs: data.runs });
  if (rest === "/runs" && method === "POST") {
    const b = JSON.parse(String(init?.body ?? "{}"));
    return json({ ...data.runs[0], id: "fr-2", name: "//twin.openkaldera.org/forwardRuns/fr-2", title: b.title, notes: b.notes }, 201);
  }
  const one = /^\/runs\/([^/]+)$/.exec(rest);
  if (one && method === "DELETE") return new Response(null, { status: 204 });
  if (one) return json(data.runs[0]);
  return json({ error: "not found" }, 404);
}
