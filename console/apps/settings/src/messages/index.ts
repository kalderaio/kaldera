import { defineMessages } from "@openkaldera/app-sdk";
import { commonMessages } from "./common";
import { generalMessages } from "./general";
import { typesMessages } from "./types";
import { routingMessages } from "./routing";
import { volcanoesMessages } from "./volcanoes";
import { noiseMessages } from "./noise";
import { momentTensorMessages } from "./momentTensor";
import { setupMessages } from "./setup";

/** The settings app's messages, kept per area and merged under one namespace. */
export const settingsMessages = defineMessages("app.settings", {
  en: { ...commonMessages.en, ...generalMessages.en, ...typesMessages.en, ...volcanoesMessages.en, ...noiseMessages.en, ...momentTensorMessages.en, ...routingMessages.en, ...setupMessages.en },
  id: { ...commonMessages.id, ...generalMessages.id, ...typesMessages.id, ...volcanoesMessages.id, ...noiseMessages.id, ...momentTensorMessages.id, ...routingMessages.id, ...setupMessages.id },
});

export const AREAS = { commonMessages, generalMessages, typesMessages, volcanoesMessages, noiseMessages, momentTensorMessages, routingMessages, setupMessages };
