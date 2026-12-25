import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import {
  activityResponseSchema,
  audiencePreviewSchema,
  broadcastSchema,
  broadcastsResponseSchema,
  channelSchema,
  channelsResponseSchema,
  contactSchema,
  contactsResponseSchema,
  duplicatesResponseSchema,
  groupSchema,
  groupsResponseSchema,
  importResultSchema,
  organisationSchema,
  organisationsResponseSchema,
  recipientsResponseSchema,
  replySchema,
  repliesResponseSchema,
  settingsSchema,
  summarySchema,
  suppressionSchema,
  suppressionsResponseSchema,
  templateSchema,
  templatesResponseSchema,
  testResultSchema,
  type BroadcastInput,
  type ChannelKind,
  type ChannelUpdate,
  type ConsentSource,
  type ContactInput,
  type GroupInput,
  type OrganisationInput,
  type Settings,
  type TemplateInput,
} from "./schemas";

export const API = "/api/broadcast/v1";
export const bk = {
  all: ["broadcast"] as const,
  summary: ["broadcast", "summary"] as const,
  contacts: ["broadcast", "contacts"] as const,
  contact: (id: string) => ["broadcast", "contacts", id] as const,
  activity: (id: string) => ["broadcast", "contacts", id, "activity"] as const,
  duplicates: ["broadcast", "contacts", "duplicates"] as const,
  organisations: ["broadcast", "organisations"] as const,
  groups: ["broadcast", "groups"] as const,
  channels: ["broadcast", "channels"] as const,
  settings: ["broadcast", "settings"] as const,
  suppressions: ["broadcast", "suppressions"] as const,
  templates: ["broadcast", "templates"] as const,
  broadcasts: ["broadcast", "broadcasts"] as const,
  broadcast: (id: string) => ["broadcast", "broadcasts", id] as const,
  recipients: (id: string) => ["broadcast", "broadcasts", id, "recipients"] as const,
  replies: ["broadcast", "replies"] as const,
  preview: (key: string) => ["broadcast", "preview", key] as const,
};

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const nothing = z.unknown();

/** Every broadcast query: a change anywhere refreshes what depends on it (counts, members, reach). */
function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: bk.all });
}

function useAction<V, R>(fn: (v: V) => Promise<R>) {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: fn, onSuccess: () => invalidate() });
}

/** Polls while something is moving: a broadcast sending, a WhatsApp template under review. */
const poll = (active: boolean) => (active ? 3000 : false);

export const useSummary = () => useQuery({ queryKey: bk.summary, queryFn: () => apiFetch(`${API}/summary`, summarySchema), refetchInterval: 15_000 });

export const useContacts = () => useQuery({ queryKey: bk.contacts, queryFn: () => apiFetch(`${API}/contacts`, contactsResponseSchema).then((r) => r.contacts) });
export const useContact = (id: string) => useQuery({ queryKey: bk.contact(id), queryFn: () => apiFetch(`${API}/contacts/${encodeURIComponent(id)}`, contactSchema) });
export const useActivity = (id: string) => useQuery({ queryKey: bk.activity(id), queryFn: () => apiFetch(`${API}/contacts/${encodeURIComponent(id)}/activity`, activityResponseSchema).then((r) => r.activity) });
export const useDuplicates = () => useQuery({ queryKey: bk.duplicates, queryFn: () => apiFetch(`${API}/contacts/duplicates`, duplicatesResponseSchema).then((r) => r.duplicates) });

export const useSaveContact = () =>
  useAction(({ id, input }: { id?: string; input: ContactInput }) =>
    apiFetch(id ? `${API}/contacts/${encodeURIComponent(id)}` : `${API}/contacts`, contactSchema, json(id ? "PUT" : "POST", input)),
  );
export const useDeleteContact = () => useAction((id: string) => apiFetch(`${API}/contacts/${encodeURIComponent(id)}`, nothing, json("DELETE")));
export const useSetConsent = () =>
  useAction(({ id, channel, status, source, note }: { id: string; channel: ChannelKind; status: "opted_in" | "opted_out"; source: ConsentSource; note?: string }) =>
    apiFetch(`${API}/contacts/${encodeURIComponent(id)}/consent/${channel}`, contactSchema, json("PUT", { status, source, note })),
  );
export const useBatchGroups = () =>
  useAction((v: { ids: string[]; add_groups: string[]; remove_groups: string[] }) => apiFetch(`${API}/contacts/batch-update`, z.object({ updated: z.number() }), json("POST", v)));
export const useBatchDelete = () => useAction((ids: string[]) => apiFetch(`${API}/contacts/batch-delete`, z.object({ deleted: z.number() }), json("POST", { ids })));
export const useMerge = () => useAction((v: { primary: string; others: string[] }) => apiFetch(`${API}/contacts/merge`, contactSchema, json("POST", v)));
export const useDismissDuplicate = () => useAction((contacts: string[]) => apiFetch(`${API}/contacts/duplicates/dismiss`, nothing, json("POST", { contacts })));

export type ImportRequest = {
  contacts: (Omit<ContactInput, "organisation_id" | "groups" | "consent"> & { row: number; organisation_name: string; group_names: string[] })[];
  on_duplicate: "skip" | "update" | "create";
  consent: { channels: ChannelKind[]; source: ConsentSource };
};
export const useImport = () => useAction((v: ImportRequest) => apiFetch(`${API}/contacts/import`, importResultSchema, json("POST", v)));

export const useOrganisations = () => useQuery({ queryKey: bk.organisations, queryFn: () => apiFetch(`${API}/organisations`, organisationsResponseSchema).then((r) => r.organisations) });
export const useSaveOrganisation = () =>
  useAction(({ id, input }: { id?: string; input: OrganisationInput }) =>
    apiFetch(id ? `${API}/organisations/${encodeURIComponent(id)}` : `${API}/organisations`, organisationSchema, json(id ? "PUT" : "POST", input)),
  );
export const useDeleteOrganisation = () => useAction((id: string) => apiFetch(`${API}/organisations/${encodeURIComponent(id)}`, nothing, json("DELETE")));

export const useGroups = () => useQuery({ queryKey: bk.groups, queryFn: () => apiFetch(`${API}/groups`, groupsResponseSchema).then((r) => r.groups) });
export const useSaveGroup = () =>
  useAction(({ id, input }: { id?: string; input: GroupInput }) => apiFetch(id ? `${API}/groups/${encodeURIComponent(id)}` : `${API}/groups`, groupSchema, json(id ? "PUT" : "POST", input)));
export const useDeleteGroup = () => useAction((id: string) => apiFetch(`${API}/groups/${encodeURIComponent(id)}`, nothing, json("DELETE")));

export const useChannels = () => useQuery({ queryKey: bk.channels, queryFn: () => apiFetch(`${API}/channels`, channelsResponseSchema).then((r) => r.channels), refetchInterval: 30_000 });
export const useSaveChannel = () => useAction(({ id, input }: { id: ChannelKind; input: ChannelUpdate }) => apiFetch(`${API}/channels/${id}`, channelSchema, json("PUT", input)));
export const useTestChannel = () => useAction(({ id, to }: { id: ChannelKind; to: string }) => apiFetch(`${API}/channels/${id}/test`, testResultSchema, json("POST", { to })));

export const useSettings = () => useQuery({ queryKey: bk.settings, queryFn: () => apiFetch(`${API}/settings`, settingsSchema) });
export const useSaveSettings = () => useAction((s: Settings) => apiFetch(`${API}/settings`, settingsSchema, json("PUT", s)));
export const useSuppressions = () => useQuery({ queryKey: bk.suppressions, queryFn: () => apiFetch(`${API}/suppressions`, suppressionsResponseSchema).then((r) => r.suppressions) });
export const useAddSuppression = () =>
  useAction((v: { channel: ChannelKind; address: string; reason: string; note: string }) => apiFetch(`${API}/suppressions`, suppressionSchema, json("POST", v)));
export const useRemoveSuppression = () => useAction((id: string) => apiFetch(`${API}/suppressions/${encodeURIComponent(id)}`, nothing, json("DELETE")));

export function useTemplates() {
  return useQuery({
    queryKey: bk.templates,
    queryFn: () => apiFetch(`${API}/templates`, templatesResponseSchema).then((r) => r.templates),
    refetchInterval: (q) => poll(!!q.state.data?.some((t) => t.variants.some((v) => v.whatsapp_approval === "pending"))),
  });
}
export const useSaveTemplate = () =>
  useAction(({ id, input }: { id?: string; input: TemplateInput }) => apiFetch(id ? `${API}/templates/${encodeURIComponent(id)}` : `${API}/templates`, templateSchema, json(id ? "PUT" : "POST", input)));
export const useDeleteTemplate = () => useAction((id: string) => apiFetch(`${API}/templates/${encodeURIComponent(id)}`, nothing, json("DELETE")));
export const useTemplateAction = () =>
  useAction(({ id, action, comment, language }: { id: string; action: "submit" | "approve" | "reject" | "whatsapp-submit"; comment?: string; language?: string }) =>
    apiFetch(`${API}/templates/${encodeURIComponent(id)}/${action}`, templateSchema, json("POST", { comment, language })),
  );

const activeStatus = (s: string) => s === "sending" || s === "scheduled";
export function useBroadcasts() {
  return useQuery({
    queryKey: bk.broadcasts,
    queryFn: () => apiFetch(`${API}/broadcasts`, broadcastsResponseSchema).then((r) => r.broadcasts),
    refetchInterval: (q) => poll(!!q.state.data?.some((b) => b.status === "sending")) || 30_000,
  });
}
export function useBroadcast(id: string) {
  return useQuery({
    queryKey: bk.broadcast(id),
    queryFn: () => apiFetch(`${API}/broadcasts/${encodeURIComponent(id)}`, broadcastSchema),
    enabled: !!id,
    refetchInterval: (q) => poll(!!q.state.data && activeStatus(q.state.data.status)) || 30_000,
  });
}
export function useRecipients(id: string, live: boolean) {
  return useQuery({ queryKey: bk.recipients(id), queryFn: () => apiFetch(`${API}/broadcasts/${encodeURIComponent(id)}/recipients`, recipientsResponseSchema), refetchInterval: poll(live) || 30_000 });
}
export const useSaveBroadcast = () =>
  useAction(({ id, input }: { id?: string; input: BroadcastInput }) =>
    apiFetch(id ? `${API}/broadcasts/${encodeURIComponent(id)}` : `${API}/broadcasts`, broadcastSchema, json(id ? "PUT" : "POST", input)),
  );
export const useDeleteBroadcast = () => useAction((id: string) => apiFetch(`${API}/broadcasts/${encodeURIComponent(id)}`, nothing, json("DELETE")));
export const useBroadcastAction = () =>
  useAction(({ id, action, comment }: { id: string; action: "submit" | "approve" | "reject" | "send" | "cancel" | "retry"; comment?: string }) =>
    apiFetch(`${API}/broadcasts/${encodeURIComponent(id)}/${action}`, z.unknown(), json("POST", comment !== undefined ? { comment } : {})),
  );
export const useTestBroadcast = () =>
  useMutation({ mutationFn: ({ id, channel, to }: { id: string; channel: ChannelKind; to: string }) => apiFetch(`${API}/broadcasts/${encodeURIComponent(id)}/test`, testResultSchema, json("POST", { channel, to })) });

export function useAudiencePreview(input: Pick<BroadcastInput, "audience" | "channels" | "content" | "language_mode"> | null) {
  const key = JSON.stringify(input);
  return useQuery({
    queryKey: bk.preview(key),
    queryFn: () => apiFetch(`${API}/audience/preview`, audiencePreviewSchema, json("POST", input)),
    enabled: input !== null,
    placeholderData: keepPreviousData,
  });
}

export const useReplies = () => useQuery({ queryKey: bk.replies, queryFn: () => apiFetch(`${API}/replies`, repliesResponseSchema).then((r) => r.replies), refetchInterval: 20_000 });
export const useHandleReply = () => useAction(({ id, handled }: { id: string; handled: boolean }) => apiFetch(`${API}/replies/${encodeURIComponent(id)}`, replySchema, json("PUT", { handled })));
