import recorded from "./recorded.json";

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const DAY = 1440;

type Mark = [status: string, seconds?: number, who?: string, detail?: string];

/** A drill that began some minutes ago; its marks are the source, rule, duty, message and acknowledgement in turn. */
export function drill(id: string, ago: number, result: string, failedAt: string, marks: Mark[], more: object = {}) {
  return {
    id, name: `//alarms.kaldera/alarms/${id}`, source: "events", severity: "critical", started_at: minutesAgo(ago), started_by: "schedule", limit_minutes: 15, deadline: minutesAgo(ago - 15),
    result, failed_at: failedAt, ended_at: result === "running" ? null : minutesAgo(ago - 3), team_name: "Monitoring", levels: 1,
    steps: ["source", "rule", "duty", "message", "acknowledge"].map((step, i) => {
      const [status, seconds = null, who = "", detail = ""] = marks[i]!;
      return { step, status, at: seconds === null ? null : new Date(Date.now() - ago * 60_000 + seconds * 1000).toISOString(), seconds: seconds === null ? null : Math.max(0, seconds), who, detail };
    }),
    ...more,
  };
}

const nextTuesday = () => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + ((9 - d.getUTCDay()) % 7 || 7));
  d.setUTCHours(10, 0, 0, 0);
  return d.toISOString();
};

const ON_DUTY = "analyst@kaldera.local";
const passed = (id: string, ago: number, ack: number) =>
  drill(id, ago, "passed", "", [["ok", -12], ["ok", 0, "", "Eruptions"], ["ok", 1, ON_DUTY, "primary"], ["ok", 6, ON_DUTY, "delivered: telegram"], ["ok", ack, ON_DUTY]]);

export const drillsBody = {
  drills: [
    drill("al-drill4", 2, "running", "", [["ok", -8], ["ok", 0, "", "Eruptions"], ["ok", 1, ON_DUTY, "primary"], ["ok", 5, ON_DUTY, "delivered: telegram"], ["waiting"]], { started_by: ON_DUTY }),
    passed("al-drill3", 28 * DAY, 96),
    drill("al-drill2", 56 * DAY, "failed", "message", [["ok", -9], ["ok", 0, "", "Eruptions"], ["ok", 1, ON_DUTY, "primary"], ["failed", 4, ON_DUTY, "sms: number not in service"], ["not_reached"]]),
    passed("al-drill1", 84 * DAY, 241),
  ],
  schedule: {
    enabled: true, source: "events", severity: "critical", limit_minutes: 15, every_weeks: 4, weekday: 2, time: "10:00", timezone: "UTC",
    next_at: nextTuesday(), skipped_at: null, updated_at: minutesAgo(90 * DAY), updated_by: ON_DUTY,
  },
  blocked: "a drill is already running",
};

const REC = recorded as Record<string, unknown>;

/** Responses recorded from the alarms service with its sample data, served by path; closed lists have their own. */
export function alarmsApi(url: string): Response | null {
  const [path, query = ""] = url.split("?") as [string, string?];
  if (!path.startsWith("/api/alarms/v1/")) return null;
  const rest = path.slice("/api/alarms/v1".length);
  if (rest === "/drills") return new Response(JSON.stringify(drillsBody), { status: 200, headers: { "Content-Type": "application/json" } });
  const state = new URLSearchParams(query).get("state");
  const key = rest === "/alarms" && state === "closed" ? "/alarms?state=closed" : rest;
  const body = rest === "/alarms" && state === "shelved" ? { alarms: [] } : REC[key];
  if (body === undefined) return new Response(JSON.stringify({ error: `${rest} not found` }), { status: 404, headers: { "Content-Type": "application/json" } });
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}
