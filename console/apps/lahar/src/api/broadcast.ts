import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

/** The Broadcast service, called as it is: warnings are composed, approved and sent there. */
export const BROADCAST_API = "/api/broadcast/v1";

const str = () => z.string().nullish().transform((v) => v ?? "");
const variant = z.object({ language: z.string(), email_subject: str(), email_body: str(), whatsapp_body: str(), sms_body: str(), telegram_body: str() });
export type BroadcastVariant = z.infer<typeof variant>;
const template = z.object({
  id: z.string(),
  display_name: z.string(),
  purpose: z.string(),
  priority: z.string(),
  status: z.string(),
  variants: z.array(variant),
  variables: z.array(z.string()).nullish().transform((v) => v ?? []),
});
export type BroadcastTemplate = z.infer<typeof template>;
const group = z.object({ id: z.string(), display_name: z.string(), member_count: z.number(), kind: z.string() });
export type BroadcastGroup = z.infer<typeof group>;
const broadcast = z.object({ id: z.string(), title: z.string(), status: z.string() });
export type BroadcastRef = z.infer<typeof broadcast>;

export const useBroadcastTemplates = (enabled: boolean) =>
  useQuery({ queryKey: ["broadcast", "templates"], queryFn: () => apiFetch(`${BROADCAST_API}/templates`, z.object({ templates: z.array(template) })).then((r) => r.templates), enabled, staleTime: 60_000 });
export const useBroadcastGroups = (enabled: boolean) =>
  useQuery({ queryKey: ["broadcast", "groups"], queryFn: () => apiFetch(`${BROADCAST_API}/groups`, z.object({ groups: z.array(group) })).then((r) => r.groups), enabled, staleTime: 60_000 });
export const useBroadcastRef = (id: string, enabled: boolean) =>
  useQuery({ queryKey: ["broadcast", "broadcasts", id], queryFn: () => apiFetch(`${BROADCAST_API}/broadcasts/${encodeURIComponent(id)}`, broadcast), enabled, staleTime: 30_000, retry: false });

export type DraftInput = {
  title: string;
  priority: string;
  cap: { event: string; severity: string; urgency: string; certainty: string; area: string; expires: null; instruction: string } | null;
  audience: { groups: string[]; organisations: string[]; contacts: string[]; exclude: string[] };
  channels: string[];
  fallback_sms: boolean;
  template_id: string | null;
  language_mode: "auto";
  content: BroadcastVariant[];
  variables: Record<string, string>;
  request_ack: boolean;
  scheduled_at: null;
};

/** Saves the warning as a Broadcast draft; the person finishes, approves and sends it in Broadcast. */
export const createDraft = (input: DraftInput) => apiFetch(`${BROADCAST_API}/broadcasts`, broadcast, { method: "POST", body: JSON.stringify(input) });
