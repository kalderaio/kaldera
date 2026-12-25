import type { NotificationType } from "@openkaldera/app-sdk";
import type { AppMessage, FeedItem, Severity } from "../types";

const appSeverity: Record<NotificationType, Severity> = { error: "error", warning: "warning", info: "info", success: "success" };

export function fromApps(messages: AppMessage[]): FeedItem[] {
  return messages.map((m) => ({ id: `app:${m.id}`, source: "app", severity: appSeverity[m.type], title: m.header, detail: m.content ?? "", at: m.at }));
}
