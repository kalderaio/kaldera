import { defineMessages } from "@openkaldera/app-sdk";
import { commonMessages } from "./common";
import { editorMessages } from "./editor";
import { evidenceMessages } from "./evidence";
import { overviewMessages } from "./overview";
import { reportsMessages } from "./reports";

/** The assessment app's messages, kept per area and merged under one namespace. */
export const assessmentMessages = defineMessages("app.assessment", {
  en: { ...commonMessages.en, ...overviewMessages.en, ...reportsMessages.en, ...evidenceMessages.en, ...editorMessages.en },
  id: { ...commonMessages.id, ...overviewMessages.id, ...reportsMessages.id, ...evidenceMessages.id, ...editorMessages.id },
});

export const AREAS = { commonMessages, overviewMessages, reportsMessages, evidenceMessages, editorMessages };
