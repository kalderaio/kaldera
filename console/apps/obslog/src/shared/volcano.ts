import { useSearchParams } from "react-router";
import { useVolcanoes } from "../api/hooks";

/** The volcano the pages show: ?volcano=, else the first one. */
export function useVolcano() {
  const [params, setParams] = useSearchParams();
  const q = useVolcanoes();
  const list = q.data ?? [];
  const volcano = list.find((v) => v.id === params.get("volcano")) ?? list[0] ?? null;
  const choose = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("volcano", id);
    setParams(next, { replace: true });
  };
  return { query: q, list, volcano, tz: volcano?.timezone ?? "UTC", choose };
}
