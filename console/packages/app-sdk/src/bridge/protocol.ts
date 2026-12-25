import { z } from "zod";

/**
 * The postMessage protocol between the console shell and an app running in a sandboxed iframe.
 *
 * The iframe has an opaque origin (sandbox without allow-same-origin), so the shell cannot check the sender by
 * origin. It checks the sender by identity instead: only messages whose source is the app's own iframe window
 * are handled. Requests carry no secrets. Responses, which may carry a token, are posted only to that window.
 */
export const BRIDGE_VERSION = 1 as const;

export const BRIDGE_METHODS = ["context.get", "token.get", "navigate", "notify"] as const;
export type BridgeMethod = (typeof BRIDGE_METHODS)[number];

export const bridgeRequestSchema = z.object({
  kal: z.literal(BRIDGE_VERSION),
  kind: z.literal("request"),
  id: z.string().min(1).max(64),
  method: z.enum(BRIDGE_METHODS),
  params: z.unknown().optional(),
});
export type BridgeRequest = z.infer<typeof bridgeRequestSchema>;

export type BridgeResponse =
  | { kal: typeof BRIDGE_VERSION; kind: "response"; id: string; ok: true; result: unknown }
  | { kal: typeof BRIDGE_VERSION; kind: "response"; id: string; ok: false; error: string };

export type BridgeEvent = { kal: typeof BRIDGE_VERSION; kind: "event"; name: "context.changed"; data: BridgeContext };

export const bridgeResponseSchema = z.union([
  z.object({ kal: z.literal(BRIDGE_VERSION), kind: z.literal("response"), id: z.string(), ok: z.literal(true), result: z.unknown() }),
  z.object({ kal: z.literal(BRIDGE_VERSION), kind: z.literal("response"), id: z.string(), ok: z.literal(false), error: z.string() }),
]);

export const bridgeEventSchema = z.object({
  kal: z.literal(BRIDGE_VERSION),
  kind: z.literal("event"),
  name: z.literal("context.changed"),
  data: z.unknown(),
});

/** What an app may know about where it runs. */
export type BridgeContext = {
  app: { id: string; version: string };
  project: { id: string; name: string };
  region: { id: string; name: string };
  user: { subject: string } | null;
  theme: "light" | "dark";
  /** The console's language, "en" or "id". Apps ship their own catalogs and follow it. */
  locale: "en" | "id";
};

export const tokenParamsSchema = z.object({}).optional();
export const navigateParamsSchema = z.object({ path: z.string().max(512) });
export const notifyParamsSchema = z.object({
  type: z.enum(["success", "error", "warning", "info"]),
  header: z.string().min(1).max(120),
  content: z.string().max(500).optional(),
});

export type TokenGrant = { token: string; expiresAt: string };

/**
 * A path inside the console: one leading slash, not protocol-relative ("//host"), no whitespace.
 * The shell hands it to the client-side router, which never leaves the console's origin.
 */
export function isConsolePath(path: string): boolean {
  return /^\/(?![/\\])[^\s]*$/.test(path);
}
