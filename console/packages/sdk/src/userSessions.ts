import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";

const userSessionSchema = z.object({
  id: z.string(),
  created_at: z.string(),
  last_seen_at: z.string(),
  expires_at: z.string(),
  method: z.string(),
  ip: z.string(),
  user_agent: z.string(),
  current: z.boolean(),
});
export type UserSession = z.infer<typeof userSessionSchema>;

const url = (email: string) => `/api/iam/v1/users/${encodeURIComponent(email)}/sessions`;

/** Where a person is signed in now, the last used first. */
export function useUserSessions(email: string, enabled: boolean) {
  return useQuery({
    queryKey: ["iam", "sessions", email],
    queryFn: async ({ signal }) => (await apiFetch(url(email), z.object({ sessions: z.array(userSessionSchema) }), { signal })).sessions,
    enabled,
    refetchInterval: 60_000,
  });
}

/** Ends one of a person's sessions, or all of them without an id. Services refuse its tokens within 30 seconds. */
export function useEndUserSessions(email: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id?: string) => apiFetch(id ? `${url(email)}/${encodeURIComponent(id)}` : url(email), z.unknown(), { method: "DELETE" }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["iam", "sessions", email] });
      qc.invalidateQueries({ queryKey: ["iam", "audit"] });
    },
  });
}

const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Version\/.*Safari\//, "Safari"],
];
const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPod/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/CrOS/, "ChromeOS"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/** The browser and system a user agent names; "" for each it does not. A program names itself up to its version. */
export function readUserAgent(ua: string): { browser: string; system: string } {
  const find = (list: [RegExp, string][]) => list.find(([re]) => re.test(ua))?.[1] ?? "";
  return { browser: find(BROWSERS) || (ua.startsWith("Mozilla/") ? "" : (/^[\w.-]{1,40}/.exec(ua)?.[0] ?? "")), system: find(SYSTEMS) };
}
