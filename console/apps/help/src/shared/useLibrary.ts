/** The bundled runbooks, loaded once and kept for the session. */
import { useQuery } from "@tanstack/react-query";
import { loadRunbooks, type Runbook } from "@openkaldera/shell";

export type Library = { runbooks: Runbook[] };

export function useLibrary() {
  return useQuery<Library>({ queryKey: ["help", "library"], queryFn: async () => ({ runbooks: await loadRunbooks() }), staleTime: Infinity, gcTime: Infinity });
}
