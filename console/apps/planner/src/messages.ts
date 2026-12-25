import { defineMessages } from "@openkaldera/app-sdk";
import { commonMessages } from "./text/common";
import { fieldMessages } from "./text/field";
import { opsMessages } from "./text/ops";
import { plansMessages } from "./text/plans";
import { tasksMessages } from "./text/tasks";

/** The planner's messages, kept per area and merged under one namespace. */
export const plannerMessages = defineMessages("app.planner", {
  en: { ...commonMessages.en, ...tasksMessages.en, ...plansMessages.en, ...opsMessages.en, ...fieldMessages.en },
  id: { ...commonMessages.id, ...tasksMessages.id, ...plansMessages.id, ...opsMessages.id, ...fieldMessages.id },
});
