import { defineMessages } from "@openkaldera/app-sdk";
import { en } from "./en";
import { id } from "./id";

export const correlateMessages = defineMessages("app.correlate", { en, id });
export type CorrelateKey = keyof typeof en;
