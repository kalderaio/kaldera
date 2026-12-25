import { Activity, Database, Spline, Wrench, type LucideIcon } from "lucide-react";
import type { Guide } from "../content/types";

/** Each guide area's icon and title key, in the order they are shown. */
export const AREAS: { id: Guide["area"]; icon: LucideIcon; label: "areaPicking" | "areaMonitoring" | "areaData" | "areaOperations" }[] = [
  { id: "picking", icon: Spline, label: "areaPicking" },
  { id: "monitoring", icon: Activity, label: "areaMonitoring" },
  { id: "data", icon: Database, label: "areaData" },
  { id: "operations", icon: Wrench, label: "areaOperations" },
];
