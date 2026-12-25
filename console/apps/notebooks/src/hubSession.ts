/**
 * The console's side of signing in to the notebook hub. The hub's sign-in page, framed by the console, asks for a
 * token with postMessage; the console answers only the hub's origin with a token exchanged for "notebooks".
 */
export const HUB_MESSAGE = {
  ready: "kaldera-notebooks:ready",
  token: "kaldera-notebooks:token",
  signedIn: "kaldera-notebooks:signed-in",
  renewed: "kaldera-notebooks:renewed",
  refused: "kaldera-notebooks:refused",
} as const;

export type HubEvent = { kind: "signed-in" } | { kind: "renewed" } | { kind: "refused"; reason: string };

/** Answers the hub's token requests and reports what happened; returns the function that stops listening. */
export function connectHub(hubOrigin: string, getToken: () => Promise<string>, onEvent: (e: HubEvent) => void, target: Window = window): () => void {
  const listener = (e: MessageEvent) => {
    if (e.origin !== hubOrigin || !e.data || typeof e.data !== "object") return;
    const type = (e.data as { type?: unknown }).type;
    if (type === HUB_MESSAGE.ready) {
      const source = e.source as Window | null;
      getToken().then(
        (token) => source?.postMessage({ type: HUB_MESSAGE.token, token }, hubOrigin),
        (err: unknown) => onEvent({ kind: "refused", reason: err instanceof Error ? err.message : String(err) }),
      );
    } else if (type === HUB_MESSAGE.signedIn) onEvent({ kind: "signed-in" });
    else if (type === HUB_MESSAGE.renewed) onEvent({ kind: "renewed" });
    else if (type === HUB_MESSAGE.refused) onEvent({ kind: "refused", reason: `HTTP ${String((e.data as { status?: unknown }).status ?? "")}` });
  };
  target.addEventListener("message", listener);
  return () => target.removeEventListener("message", listener);
}

/** The hub's origin from its URL, or "" when the URL is not an http(s) URL. */
export function originOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
}

/** Renew this long before an exchanged token (one hour) expires. */
export const RENEW_EVERY_MS = 45 * 60 * 1000;
export const TOKEN_TTL_SECONDS = 3600;
