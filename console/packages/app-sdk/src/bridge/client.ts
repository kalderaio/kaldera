import { BRIDGE_VERSION, bridgeEventSchema, bridgeResponseSchema, type BridgeContext, type TokenGrant } from "./protocol";
import type { NotificationType } from "../types";

/**
 * The app's side of the bridge, for third-party apps running in the console's sandboxed iframe.
 * It has no dependency on React or on the shell, so any front-end stack can use it:
 *
 *   import { connectToShell } from "@openkaldera/app-sdk/bridge";
 *   const shell = connectToShell();
 *   const ctx = await shell.getContext();
 *   const { token } = await shell.getToken(["read:ST01"]);
 */
export type ShellBridge = {
  getContext: () => Promise<BridgeContext>;
  /** A short-lived token for this app that speaks for the signed-in person; services decide what it may do. */
  getToken: () => Promise<TokenGrant>;
  navigate: (path: string) => Promise<void>;
  notify: (type: NotificationType, header: string, content?: string) => Promise<void>;
  onContextChange: (fn: (ctx: BridgeContext) => void) => () => void;
  close: () => void;
};

export function connectToShell({ timeoutMs = 10_000, parent = window.parent, self = window }: { timeoutMs?: number; parent?: Window; self?: Window } = {}): ShellBridge {
  let seq = 0;
  const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const listeners = new Set<(ctx: BridgeContext) => void>();

  const onMessage = (e: MessageEvent) => {
    if (e.source !== parent) return;
    const res = bridgeResponseSchema.safeParse(e.data);
    if (res.success) {
      const p = pending.get(res.data.id);
      if (!p) return;
      pending.delete(res.data.id);
      clearTimeout(p.timer);
      if (res.data.ok) p.resolve(res.data.result);
      else p.reject(new Error(res.data.error));
      return;
    }
    const ev = bridgeEventSchema.safeParse(e.data);
    if (ev.success) for (const fn of listeners) fn(ev.data.data as BridgeContext);
  };
  self.addEventListener("message", onMessage);

  const call = <T>(method: string, params?: unknown) =>
    new Promise<T>((resolve, reject) => {
      const id = `r${++seq}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`shell did not answer ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      // Requests carry no secrets, and a sandboxed frame cannot name the shell's origin, so "*" is used here.
      parent.postMessage({ kal: BRIDGE_VERSION, kind: "request", id, method, params }, "*");
    });

  return {
    getContext: () => call<BridgeContext>("context.get"),
    getToken: () => call<TokenGrant>("token.get"),
    navigate: (path) => call<void>("navigate", { path }),
    notify: (type, header, content) => call<void>("notify", { type, header, content }),
    onContextChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close: () => {
      self.removeEventListener("message", onMessage);
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
    },
  };
}

export type { BridgeContext, TokenGrant } from "./protocol";
