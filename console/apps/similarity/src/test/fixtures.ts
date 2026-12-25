import recorded from "./recorded.json";

const REC = recorded as Record<string, unknown> & { series: Record<string, unknown>; ids: { families: string[]; templates: string[]; run: string } };

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** Responses recorded from the similarity service over synthetic repeats, served by path; fdsnws series of the same
 * record by sid. */
export function similarityApi(url: string): Response | null {
  const [path, query = ""] = url.split("?") as [string, string?];
  if (path === "/api/fdsnws/v1/series") {
    const s = REC.series[new URLSearchParams(query).get("sid") ?? ""];
    return s ? json(s) : null;
  }
  if (!path.startsWith("/api/similarity/v1/")) return null;
  const rest = path.slice("/api/similarity".length);
  const body = REC[rest];
  return body === undefined ? json({ error: `${rest} not found` }, 404) : json(body);
}

/** The recorded ids: families (oldest first), templates (stack, single event) and the batch run. */
export const IDS = REC.ids;

/** The streams fdsnws would list for the recorded stations, RSAM included. */
export const STREAMS = Object.keys(REC.series).map((sid) => {
  const [net, sta, loc, b, s, c] = sid.slice(5).split("_") as [string, string, string, string, string, string];
  return { sid, network: net, station: sta, location: loc, channel: `${b}${s}${c}`, kind: loc === "RS" ? "scalar" : "waveform", sample_rate: loc === "RS" ? 1 / 600 : 100 };
});
