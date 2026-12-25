import { defineMessages } from "@openkaldera/app-sdk";
import { broadcastsMessages } from "./broadcasts";
import { channelsMessages } from "./channels";
import { commonMessages } from "./common";
import { composeMessages } from "./compose";
import { contactsMessages } from "./contacts";
import { homeMessages } from "./home";
import { templatesMessages } from "./templates";

/** The broadcast app's messages, kept per area and merged under one namespace. */
export const broadcastMessages = defineMessages("app.broadcast", {
  en: { ...commonMessages.en, ...homeMessages.en, ...contactsMessages.en, ...templatesMessages.en, ...channelsMessages.en, ...composeMessages.en, ...broadcastsMessages.en },
  id: { ...commonMessages.id, ...homeMessages.id, ...contactsMessages.id, ...templatesMessages.id, ...channelsMessages.id, ...composeMessages.id, ...broadcastsMessages.id },
});
