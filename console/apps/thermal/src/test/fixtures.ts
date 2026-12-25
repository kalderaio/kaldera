import recorded from "./recorded.json";

const REC = recorded as Record<string, unknown>;

/** Responses recorded from the thermal service over synthetic frames, hotspots and an InSAR series, served by path. */
export function thermalApi(url: string): Response | null {
  const path = url.split("?")[0]!;
  if (!path.startsWith("/api/thermal/v1/")) return null;
  const rest = decodeURIComponent(path.slice("/api/thermal/v1".length));
  const body = REC[rest];
  if (body === undefined) return new Response(JSON.stringify({ error: `${rest} not found` }), { status: 404, headers: { "Content-Type": "application/json" } });
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

export const RECORDED_AT = Date.parse(REC.recorded_at as string);
export const THERMAL_SID = "FDSN:XX_ST01_CM_Y_I_T";
export const INSAR_ID = Object.keys(REC).find((k) => /^\/insar\/datasets\/[^/]+$/.test(k))!.split("/")[3]!;
