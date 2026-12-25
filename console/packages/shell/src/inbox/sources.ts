/** Where alarms come from, with their labels in the inbox's messages. */
export const ALARM_SOURCES = [
  { id: "events", label: "srcEvents" },
  { id: "health", label: "srcHealth" },
  { id: "lahar", label: "srcLahar" },
  { id: "aviation", label: "srcAviation" },
  { id: "twin", label: "srcTwin" },
  { id: "gas", label: "srcGas" },
  { id: "similarity", label: "srcSimilarity" },
  { id: "criteria", label: "srcCriteria" },
  { id: "manual", label: "srcManual" },
  { id: "signal", label: "srcSignal" },
] as const;
