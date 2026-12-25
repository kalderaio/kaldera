import { useEffect, useState } from "react";

/** The clock, re-rendering every `ms` so ages ("12 s ago") stay true between polls. */
export function useNow(ms = 5000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return Math.max(now, Date.now());
}
