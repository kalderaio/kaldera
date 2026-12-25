import type { AppManifest } from "../manifest";
import type { Notification } from "../types";
import {
  BRIDGE_VERSION,
  bridgeRequestSchema,
  isConsolePath,
  navigateParamsSchema,
  notifyParamsSchema,
  tokenParamsSchema,
  type BridgeContext,
  type BridgeResponse,
  type TokenGrant,
} from "./protocol";

/** Issues a short token that speaks for the signed-in person to one app. The platform does the issuing. */
export type TokenProvider = (request: { appId: string }) => Promise<TokenGrant>;

type Listener = (event: { data: unknown; source: unknown }) => void;
export type MessageSource = {
  addEventListener: (type: "message", fn: Listener) => void;
  removeEventListener: (type: "message", fn: Listener) => void;
};
export type MessageTarget = { postMessage: (message: unknown, targetOrigin: string) => void };

export type BridgeHostOptions = {
  /** The app's iframe window. Messages from anything else are ignored. */
  target: () => MessageTarget | null;
  manifest: Pick<AppManifest, "id">;
  getContext: () => BridgeContext;
  tokenProvider: TokenProvider;
  navigate: (path: string) => void;
  notify: (n: Notification) => void;
  /** Defaults to window. */
  listen?: MessageSource;
  /** Notifications allowed per window. Defaults to 5 per 10 seconds. */
  notifyLimit?: { count: number; windowMs: number };
  now?: () => number;
};

/** The shell's side of the bridge. Every request is schema-checked before anything is passed on. */
export function createBridgeHost(o: BridgeHostOptions): { dispose: () => void; pushContext: () => void } {
  const listen = o.listen ?? (window as unknown as MessageSource);
  const limit = o.notifyLimit ?? { count: 5, windowMs: 10_000 };
  const now = o.now ?? Date.now;
  const sent: number[] = [];

  const reply = (msg: BridgeResponse) => o.target()?.postMessage(msg, "*");

  const handle: Listener = (event) => {
    const target = o.target();
    if (!target || event.source !== target) return;
    const parsed = bridgeRequestSchema.safeParse(event.data);
    if (!parsed.success) return;
    const req = parsed.data;
    const ok = (result: unknown) => reply({ kal: BRIDGE_VERSION, kind: "response", id: req.id, ok: true, result });
    const fail = (error: string) => reply({ kal: BRIDGE_VERSION, kind: "response", id: req.id, ok: false, error });

    switch (req.method) {
      case "context.get":
        ok(o.getContext());
        return;
      case "token.get": {
        const p = tokenParamsSchema.safeParse(req.params);
        if (!p.success) return fail("invalid parameters");
        o.tokenProvider({ appId: o.manifest.id }).then(
          (grant) => ok(grant),
          (err: unknown) => fail(err instanceof Error ? err.message : "token unavailable"),
        );
        return;
      }
      case "navigate": {
        const p = navigateParamsSchema.safeParse(req.params);
        if (!p.success || !isConsolePath(p.data.path)) return fail("path must be a console path such as /stations");
        o.navigate(p.data.path);
        ok(null);
        return;
      }
      case "notify": {
        const p = notifyParamsSchema.safeParse(req.params);
        if (!p.success) return fail("invalid notification");
        const t = now();
        while (sent.length && t - sent[0]! > limit.windowMs) sent.shift();
        if (sent.length >= limit.count) return fail("too many notifications");
        sent.push(t);
        o.notify(p.data);
        ok(null);
        return;
      }
    }
  };

  listen.addEventListener("message", handle);
  return {
    dispose: () => listen.removeEventListener("message", handle),
    pushContext: () => o.target()?.postMessage({ kal: BRIDGE_VERSION, kind: "event", name: "context.changed", data: o.getContext() }, "*"),
  };
}
