/**
 * The alert routing document in the events service (one scope, "routing"): channels and the routes that send
 * alerts to them. A channel names its secret (bot token, SMTP password or webhook URL) as a file in the secret store;
 * the value never reaches the console.
 */
import { useMutation } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

export const ROUTING_BASE = "/api/events/v1/alert-routing/settings";
export const ROUTING_SCOPE = "routing";

export const CHANNEL_KINDS = ["telegram", "email", "webhook", "slack"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const SEVERITIES = ["info", "warning", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const TRANSITIONS = ["firing", "updated", "acknowledged", "resolved"] as const;
export type Transition = (typeof TRANSITIONS)[number];

export type Channel = { kind: ChannelKind; chat_id?: string; to?: string[]; smtp?: string; from?: string; username?: string; secret?: string };
export type Route = { name: string; volcanoes?: string[]; rules?: string[]; severities?: Severity[]; transitions?: Transition[]; channels: string[]; escalate_after_s?: number };
export type RoutingDoc = { language?: "id" | "en"; console_url?: string; channels?: Record<string, Channel>; routes?: Route[] };

export const EMPTY_ROUTING: RoutingDoc = { language: "id", console_url: "", channels: {}, routes: [] };

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const SECRET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+$/;
const HOSTPORT_RE = /^[^\s:]+:\d{1,5}$/;

/** What is missing or wrong in a channel, as message keys; the service checks the same. */
export function channelProblems(c: Channel): string[] {
  const out: string[] = [];
  if (c.secret && !SECRET_RE.test(c.secret)) out.push("problemSecretName");
  switch (c.kind) {
    case "telegram":
      if (!c.chat_id) out.push("problemChatId");
      if (!c.secret) out.push("problemSecretToken");
      break;
    case "email":
      if (!c.to?.length || c.to.some((a) => !EMAIL_RE.test(a))) out.push("problemTo");
      if (!c.from || !EMAIL_RE.test(c.from)) out.push("problemFrom");
      if (!c.smtp || !HOSTPORT_RE.test(c.smtp)) out.push("problemSmtp");
      if (!!c.username !== !!c.secret) out.push("problemPassword");
      break;
    case "webhook":
    case "slack":
      if (!c.secret) out.push("problemSecretUrl");
      break;
  }
  return out;
}

/** Problems in the whole document: channel names and fields, routes without channels, duplicate route names. */
export function routingProblems(d: RoutingDoc): string[] {
  const out: string[] = [];
  for (const [name, c] of Object.entries(d.channels ?? {})) {
    if (!NAME_RE.test(name)) out.push(name);
    else if (channelProblems(c).length) out.push(name);
  }
  const seen = new Set<string>();
  for (const r of d.routes ?? []) {
    if (!r.name || seen.has(r.name) || !r.channels.length || r.channels.some((c) => !d.channels?.[c])) out.push(r.name || "?");
    seen.add(r.name);
  }
  if (d.console_url && !/^https?:\/\/[^\s/]+/.test(d.console_url)) out.push("console_url");
  return out;
}

/** Whether a route would send a rule's alerts: the same match the service makes. */
export function routeMatches(r: Route, volcano: string, rule: string, severity: string): boolean {
  const any = (list: readonly string[] | undefined, v: string) => !list?.length || list.includes(v);
  return any(r.volcanoes, volcano) && any(r.rules, rule) && any(r.severities, severity);
}

/** Sends a test message through a saved channel; a failure comes back as ok false with the reason. */
export function useTestChannel() {
  return useMutation({
    mutationFn: (channel: string) =>
      apiFetch("/api/events/v1/alert-routing/test", z.object({ ok: z.boolean(), error: z.string().optional() }), { method: "POST", body: JSON.stringify({ channel }) }),
  });
}
