import { useSearchParams } from "react-router";

/** The topic or consumer whose details are open, kept in the URL (?topic= or ?group=) so it can be shared. */
export type Selection = { kind: "topic" | "group"; id: string } | null;

export function useSelection(): [Selection, (s: Selection) => void] {
  const [params, setParams] = useSearchParams();
  const topic = params.get("topic");
  const group = params.get("group");
  const sel: Selection = topic ? { kind: "topic", id: topic } : group ? { kind: "group", id: group } : null;
  const set = (s: Selection) => setParams(s ? { [s.kind]: s.id } : {}, { replace: true });
  return [sel, set];
}
