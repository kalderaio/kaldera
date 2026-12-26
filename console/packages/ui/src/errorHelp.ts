import { format } from "@openkaldera/i18n";
import { errorMessages } from "./errors_gen";
import { uiMessages } from "./messages";

type CauseKey = Extract<keyof (typeof errorMessages)["en"], `cause_${string}`>;

/** Codes whose message says it all: an explanation would only repeat it. */
const PLAIN = new Set(["invalid_request", "invalid_field", "field_required", "not_found"]);

export type ErrorHelp = { code: string; requestId: string; cause: string; fix: string };

/** What the catalogue (contracts/errors.yaml) says about a service's error, or null when it has nothing to add. */
export function errorHelp(error: unknown): ErrorHelp | null {
  if (typeof error !== "object" || error === null || !("code" in error) || typeof error.code !== "string") return null;
  const key = error.code.replace(".", "_");
  if (PLAIN.has(error.code) || !Object.hasOwn(errorMessages.en, `cause_${key}`)) return null;
  const requestId = "requestId" in error && typeof error.requestId === "string" ? error.requestId : "";
  return { code: error.code, requestId, cause: format(errorMessages, `cause_${key}` as CauseKey), fix: format(errorMessages, `fix_${key}` as CauseKey) };
}

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** "Code obslog.two_person_rule · Request 9f2c": what to give whoever looks it up. */
export function errorReference({ code, requestId }: ErrorHelp): string {
  return requestId ? format(uiMessages, "errorReference", { code, request: requestId }) : format(uiMessages, "errorCode", { code });
}

/** An error in one line, for a notification: what is wrong and what to do. */
export function errorSummary(error: unknown): string {
  const help = errorHelp(error);
  const message = errorMessage(error);
  return help ? `${message.replace(/[.\s]+$/, "")}. ${help.fix}` : message;
}
