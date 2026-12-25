/** Responses in the assistant service's shapes, for tests only. */

const json = (v: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** A text/event-stream body: each event as "event: name" and its JSON data, sent in the given chunks. */
export function sse(events: [string, unknown][], split = 0): Response {
  const text = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...(data as object) })}\n\n`).join("");
  const enc = new TextEncoder().encode(text);
  const size = split > 0 ? split : enc.length;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < enc.length; i += size) c.enqueue(enc.slice(i, i + size));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const at = (minutesAgo: number) => new Date(Date.UTC(2026, 11, 20, 6, 0) - minutesAgo * 60_000).toISOString();

export const CONVERSATIONS = [
  { id: "cv-overnight", title: "What happened overnight?", app: "picker", created_at: at(120), updated_at: at(60), expires_at: "2027-12-20T05:00:00Z" },
  { id: "cv-rsam", title: "RSAM trend this week", app: "rsam", created_at: at(3000), updated_at: at(2900), expires_at: null },
];

export const OVERNIGHT = {
  ...CONVERSATIONS[0],
  turns: [
    {
      id: "tn-1",
      question: "What happened overnight?",
      blocks: [
        { kind: "text", id: "b1", text: "RSAM at two summit stations rose about 40% after 01:30 [c1], with 23 events, mostly MP [c2].\n\nNo alarms opened." },
        {
          kind: "table",
          id: "b2",
          title: "Events by type",
          columns: [{ key: "type", label: "Type" }, { key: "count", label: "Count", format: "number" }],
          data: { query: { op: "events.listEvents", params: [{ name: "volcano", value: "volcano1" }] } },
          summary: "17 MP, 4 VTB, 2 RF",
        },
        {
          kind: "classification",
          id: "b3",
          volcano: "volcano1",
          event: "ev-0214",
          candidates: [
            { code: "VTB", likelihood: "likely", name: { en: "Shallow volcano-tectonic", id: "Vulkanik dangkal" }, use: "/picker?volcano=volcano1&event=ev-0214&type=VTB" },
            { code: "MP", likelihood: "possible", use: "/picker?volcano=volcano1&event=ev-0214&type=MP" },
          ],
          confidence: "medium",
          evidence: [{ text: "FI −0.2, peak 6.1 Hz", cite: ["c1"] }],
          caveats: ["Few similar events were reviewed."],
          method: "explanation",
          open: "/picker?volcano=volcano1&event=ev-0214",
        },
      ],
      citations: [
        { handle: "c1", label: "RSAM window", href: "/rsam?station=ST01" },
        { handle: "c2", label: "Catalogue, last night", href: "/picker/events?volcano=volcano1" },
      ],
      tools: [{ call: "t1", tool: "fdsnws_get_series", ok: true, ms: 420 }],
      status: "finished",
      stop: "end_turn",
      feedback: null,
      created_at: at(60),
      finished_at: at(59),
    },
  ],
};

const q = (op: string) => ({ query: { op, params: [{ name: "volcano", value: "volcano1" }] } });
const hours = (n: number, from = 0) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 11, 19, 6) + (from + i) * 3600_000).toISOString());

/** An answer with every view: a time series on two axes with markers, a table, an event list, a map, bars, an envelope and SSAM bands. */
export const VIEWS = {
  id: "cv-views",
  title: "RSAM and events at Volcano 1",
  app: "rsam",
  created_at: at(30),
  updated_at: at(20),
  expires_at: null,
  turns: [
    {
      id: "tn-v1",
      question: "How did RSAM and seismicity change in the last day?",
      blocks: [
        { kind: "text", id: "v0", text: "RSAM at ST01 rose after 01:00 while the event rate doubled [c1]." },
        {
          kind: "chart",
          id: "v1",
          chart: "time_series",
          title: "RSAM ST01 and event rate",
          x: "t",
          series: [
            { key: "rsam", label: "RSAM ST01", unit: "counts" },
            { key: "rate", label: "Events per hour", axis: "right" },
          ],
          data: q("rsam.getSeries"),
          markers: q("events.listEvents"),
          summary: "",
          open: "/rsam?station=ST01&range=24h",
        },
        {
          kind: "table",
          id: "v2",
          title: "Events by type",
          columns: [
            { key: "type", label: "Type" },
            { key: "count", label: "Count", format: "number" },
            { key: "largest", label: "Largest", format: "number", unit: "M" },
            { key: "last", label: "Last", format: "time" },
            { key: "href", label: "Open", format: "link" },
          ],
          data: q("events.listEvents"),
          summary: "17 MP, 4 VTB, 2 RF",
          open: "/picker/events?volcano=volcano1",
        },
        { kind: "event_list", id: "v3", title: "Largest events", data: q("events.listEvents"), open: "/picker/events?volcano=volcano1" },
        {
          kind: "map",
          id: "v4",
          title: "Stations and located events",
          layers: [
            { layer: "stations", data: q("stations.listStations") },
            { layer: "events", data: q("events.listEvents") },
            { layer: "hotspots", label: "MODIS hotspots", data: q("thermal.listHotspots") },
          ],
          summary: "3 stations, 2 located events, 1 hotspot",
        },
        { kind: "chart", id: "v5", chart: "bar", title: "Events per type", x: "type", series: [{ key: "count", label: "Events" }], data: q("events.countEvents"), summary: "" },
        { kind: "chart", id: "v6", chart: "envelope", title: "Seismic amplitude ST01", x: "t", series: [{ key: "min", label: "Minimum", unit: "counts" }, { key: "max", label: "Maximum", unit: "counts" }], data: q("waveforms.getEnvelope"), summary: "Amplitude envelope over the day." },
        { kind: "chart", id: "v7", chart: "spectrogram", title: "SSAM ST01", x: "t", series: [{ key: "b1", label: "0.5–1 Hz" }, { key: "b2", label: "1–2 Hz" }, { key: "b3", label: "2–4 Hz" }, { key: "b4", label: "4–8 Hz" }], data: q("rsam.getBands"), summary: "" },
      ],
      citations: [{ handle: "c1", label: "RSAM ST01", href: "/rsam?station=ST01" }],
      tools: [{ call: "t1", tool: "rsam_get_series", ok: true, ms: 300 }],
      status: "finished",
      stop: "end_turn",
      feedback: null,
      created_at: at(20),
      finished_at: at(19),
    },
  ],
};

const times = hours(24);
export const BLOCK_ROWS: Record<string, Record<string, unknown>> = {
  "cv-overnight/b2": { data: [{ type: "MP", count: 17 }, { type: "VTB", count: 4 }, { type: "RF", count: 2 }], total: 3, truncated: false, hash: "h-b2" },
  "cv-views/v1": {
    data: times.map((t, i) => ({ t, rsam: 120 + (i > 18 ? 60 : 0) + (i % 3) * 4, rate: i > 18 ? 4 : 2 })),
    markers: [{ t: times[19], label: "VTB M2.4" }],
    total: 1440,
    truncated: true,
    hash: "h-v1",
  },
  "cv-views/v2": {
    data: [
      { type: "MP", count: 17, largest: 1.8, last: at(40), href: "/picker/events?type=MP" },
      { type: "VTB", count: 4, largest: 2.4, last: at(300), href: "/picker/events?type=VTB" },
      { type: "RF", count: 2, largest: null, last: at(500), href: "https://example.org/rf" },
    ],
    total: 3,
    truncated: false,
    hash: "h-v2-now",
    changed_since: at(20),
    stored: { data: [{ type: "MP", count: 15, largest: 1.8, last: at(60), href: "/picker/events?type=MP" }, { type: "VTB", count: 4, largest: 2.4, last: at(300), href: "/picker/events?type=VTB" }], total: 2, truncated: false },
  },
  "cv-views/v3": {
    data: [
      { id: "ev-0214", time: at(80), type: "VTB", magnitude: 2.4, magnitude_type: "ML", evaluation_status: "reviewed", duration_s: 42, "origin.depth": 3.2 },
      { id: "ev-0213", time: at(200), type: "MP", magnitude: 1.8, magnitude_type: "ML", evaluation_status: "preliminary", duration_s: 18 },
    ],
    total: 23,
    truncated: true,
    hash: "h-v3",
  },
  "cv-views/v4": {
    data: [],
    layers: [
      [
        { id: "ST01", code: "ST01", lat: -7.5407, lon: 100.4457 },
        { id: "ST02", code: "ST02", lat: -7.5602, lon: 100.4221 },
        { id: "ST03", code: "ST03", lat: -7.5221, lon: 100.4605 },
      ],
      [
        { id: "ev-0214", time: at(80), magnitude: 2.4, lat: -7.545, lon: 100.441 },
        { id: "ev-0210", time: at(400), magnitude: 1.2, lat: -7.538, lon: 100.452 },
      ],
      [{ label: "Crater", time: at(100), lat: -7.5416, lon: 100.4463 }],
    ],
    total: 6,
    truncated: false,
    hash: "h-v4",
  },
  "cv-views/v5": { data: [{ type: "MP", count: 17 }, { type: "VTB", count: 4 }, { type: "RF", count: 2 }], total: 3, truncated: false, hash: "h-v5" },
  "cv-views/v6": { data: times.map((t, i) => ({ t, min: -200 - (i % 5) * 30, max: 220 + (i % 4) * 40 })), total: 24, truncated: false, hash: "h-v6" },
  "cv-views/v7": { data: times.map((t, i) => ({ t, b1: 40 + i, b2: 90 + 4 * i, b3: 30 + (i % 6) * 10, b4: 12 + (i % 3) })), total: 24, truncated: false, hash: "h-v7" },
};

export const STATUS = { mode: "claude", models: { chat: "claude-sonnet-5-5" }, images: false, languages: ["en", "id"], allowance: { input_tokens: 150000, output_tokens: 40000, site_capped: false }, running_turn: null };

export const USAGE = {
  rows: [
    { day: "2026-12-19", turns: 12, tool_calls: 40, input_tokens: 120000, output_tokens: 8000, cache_read_tokens: 60000, cost: 0.62 },
    { day: "2026-12-20", turns: 5, tool_calls: 11, input_tokens: 40000, output_tokens: 2500, cache_read_tokens: 20000, cost: 0.21 },
  ],
  total: { turns: 17, tool_calls: 51, input_tokens: 160000, output_tokens: 10500, cache_read_tokens: 80000, cost: 0.83 },
};

export const SETTINGS = {
  scopes: [
    {
      scope: "default",
      version: 3,
      doc: { provider: { kind: "claude", platform: "anthropic" }, models: { chat: "claude-sonnet-5-5" }, retention: { conversations_days: 365, usage_days: 0 } },
      updated_by: "user:owner@kaldera.local",
      updated_at: at(10_000),
      note: "",
    },
  ],
};

/** GET routes of the assistant service; null for other paths. */
export function assistantApi(url: string): Response | null {
  const path = url.split("?")[0]!;
  if (path === "/api/iam/v1/tokens:exchange") return json({ token: "assistant-app-token", expires_at: new Date(Date.now() + 900_000).toISOString() });
  if (!path.startsWith("/api/assistant/")) return null;
  const rest = path.slice("/api/assistant/v1".length);
  if (rest === "/status") return json(STATUS);
  if (rest === "/conversations") return json({ conversations: CONVERSATIONS });
  if (rest === "/conversations/cv-overnight") return json(OVERNIGHT);
  if (rest === "/conversations/cv-rsam") return json({ ...CONVERSATIONS[1], turns: [] });
  if (rest === "/conversations/cv-views") return json(VIEWS);
  const block = /^\/conversations\/([^/]+)\/blocks\/([^/]+)\/(data|export\.csv)$/.exec(rest);
  if (block) {
    const rows = BLOCK_ROWS[`${decodeURIComponent(block[1]!)}/${decodeURIComponent(block[2]!)}`];
    if (!rows) return json({ error: "not found" }, 404);
    if (block[3] === "data") return json(rows);
    return new Response("type,count\nMP,17\n", { status: 200, headers: { "Content-Type": "text/csv" } });
  }
  if (rest === "/usage") return json(USAGE);
  if (rest === "/settings") return json(SETTINGS);
  if (rest === "/settings/default/history") return json({ versions: SETTINGS.scopes });
  return json({ error: "not found" }, 404);
}
