/** What each value is called where a person chooses one. */
import type { ReportDocument } from "../api/schemas";
import type { OT } from "../text";

const NAMED = {
  volcano: "val_volcano", period: "val_period", period_start: "val_period_start", period_end: "val_period_end", report_date: "val_report_date", level: "val_level",
  "quakes.total": "val_quakes_total", "quakes.previous": "val_quakes_previous", "quakes.compare": "val_quakes_compare", "quakes.list": "val_quakes_list",
  "plume.min": "val_plume_min", "plume.max": "val_plume_max", "plume.colour": "val_plume_colour", "plume.density": "val_plume_density",
  "rain.max": "val_rain_max", "rain.gauge": "val_rain_gauge", "rain.day": "val_rain_day", "rain.minutes": "val_rain_minutes",
  "lahar.count": "val_lahar_count", "lahar.detections": "val_lahar_detections",
} as const;
const ACTIVITY = { avalanche: "val_avalanche", rockfall: "val_rockfall", pyroclastic_flow: "val_flow" } as const;
const OF = { count: "val_of_count", list: "val_of_list", runout: "val_of_runout" } as const;
const LINE = { min: "val_line_min", max: "val_line_max", change: "val_line_change" } as const;

export function valueName(t: OT, code: string, doc: Pick<ReportDocument, "type_names" | "lines">): string {
  if (Object.hasOwn(NAMED, code)) return t(NAMED[code as keyof typeof NAMED]);
  const cut = code.lastIndexOf(".");
  const [head, tail] = [code.slice(0, cut), code.slice(cut + 1)];
  if (head === "quakes") return t("val_quakes_type", { type: doc.type_names[tail] ? `${doc.type_names[tail]} (${tail})` : tail });
  if (Object.hasOwn(ACTIVITY, head) && Object.hasOwn(OF, tail)) return t(OF[tail as keyof typeof OF], { what: t(ACTIVITY[head as keyof typeof ACTIVITY]) });
  if (head.startsWith("line.") && Object.hasOwn(LINE, tail)) return t(LINE[tail as keyof typeof LINE], { line: doc.lines.find((l) => l.id === head.slice(5))?.title || head.slice(5) });
  return code;
}
