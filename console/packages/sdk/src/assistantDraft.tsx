import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { z } from "zod";
import { defineMessages, useT } from "@openkaldera/i18n";
import { Alert } from "@openkaldera/ui";
import { apiFetch, registerAppToken } from "./api";

export type AssistantDraftKind = "vona" | "broadcast" | "assessment" | "obslog_report" | "obslog_entry";

export type AssistantDraft = { id: string; kind: AssistantDraftKind; title: string; fields: Record<string, unknown> };

/** The query parameter an assistant draft's "Open in app" link carries. */
export const ASSISTANT_DRAFT_PARAM = "assistantDraft";

const draftSchema = z.object({
  id: z.string(),
  kind: z.enum(["vona", "broadcast", "assessment", "obslog_report", "obslog_entry"]),
  title: z.string().nullish().transform((v) => v ?? ""),
  fields: z.record(z.string(), z.unknown()),
});

export const assistantDraftMessages = defineMessages("sdk.assistantDraft", {
  en: {
    filled: "Filled in from the assistant's draft",
    filledNamed: "Filled in from the assistant's draft “{title}”",
    filledBody: "Check every field before you save. Nothing is saved or sent until you do.",
    loading: "Loading the assistant's draft…",
    failed: "The assistant's draft could not be loaded",
    failedBody: "The form is empty instead. The draft may have expired, or it belongs to someone else.",
    wrongKind: "That assistant draft is not for this form",
  },
  id: {
    filled: "Diisi dari draf asisten",
    filledNamed: "Diisi dari draf asisten “{title}”",
    filledBody: "Periksa setiap isian sebelum menyimpan. Tidak ada yang disimpan atau dikirim sampai Anda melakukannya.",
    loading: "Memuat draf asisten…",
    failed: "Draf asisten tidak dapat dimuat",
    failedBody: "Formulir dibiarkan kosong. Draf mungkin sudah kedaluwarsa, atau milik orang lain.",
    wrongKind: "Draf asisten itu bukan untuk formulir ini",
  },
});

export type AssistantDraftState = {
  /** The draft id in the address, or null when the page was not opened from a draft. */
  id: string | null;
  draft: AssistantDraft | undefined;
  loading: boolean;
  error: unknown;
};

/**
 * The assistant draft the page was opened with (?assistantDraft=<id>), read from the assistant with the person's own
 * rights. It only fills a form: the page saves nothing until the person does.
 */
export function useAssistantDraft(kind: AssistantDraftKind): AssistantDraftState {
  const [params] = useSearchParams();
  const id = params.get(ASSISTANT_DRAFT_PARAM) || null;
  const q = useQuery({
    queryKey: ["assistant", "draft", id],
    queryFn: () => {
      registerAppToken("/api/assistant/", "assistant");
      return apiFetch(`/api/assistant/v1/drafts/${encodeURIComponent(id!)}`, draftSchema) as Promise<AssistantDraft>;
    },
    enabled: !!id,
    retry: false,
    retryOnMount: false,
    staleTime: Infinity,
  });
  const wrong = q.data && q.data.kind !== kind;
  return {
    id,
    draft: wrong ? undefined : q.data,
    loading: !!id && q.isPending,
    error: wrong ? new Error("wrong kind") : q.error,
  };
}

/** A path with the draft parameter kept, for a page that hands the draft on to the next step. */
export function withAssistantDraft(path: string, id: string | null): string {
  if (!id) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${ASSISTANT_DRAFT_PARAM}=${encodeURIComponent(id)}`;
}

/** Tells the person the form was filled from an assistant draft, or that the draft could not be read. */
export function AssistantDraftNotice({ state }: { state: AssistantDraftState }) {
  const t = useT(assistantDraftMessages);
  if (!state.id) return null;
  if (state.loading) return <Alert type="info" header={t("loading")} />;
  if (state.error || !state.draft) {
    const wrong = state.error instanceof Error && state.error.message === "wrong kind";
    return <Alert type="warning" header={wrong ? t("wrongKind") : t("failed")}>{t("failedBody")}</Alert>;
  }
  return (
    <Alert type="info" header={state.draft.title ? t("filledNamed", { title: state.draft.title }) : t("filled")}>
      {t("filledBody")}
    </Alert>
  );
}
