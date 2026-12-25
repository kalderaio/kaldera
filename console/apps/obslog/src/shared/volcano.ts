import { useChosenVolcano } from "@openkaldera/registry";
import { useVolcanoes } from "../api/hooks";

/** The volcano the pages show, chosen in the top bar. `missing` is one the log does not have. */
export function useVolcano() {
  const q = useVolcanoes();
  const chosen = useChosenVolcano(q.data);
  return { query: q, ...chosen, tz: chosen.volcano?.timezone ?? "UTC" };
}
