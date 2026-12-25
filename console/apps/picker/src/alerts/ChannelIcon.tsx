/** The icon of a notification channel's kind. */
import { Hash, Mail, Send, Webhook } from "lucide-react";

export function ChannelIcon({ kind, className }: { kind: string; className?: string }) {
  const Icon = kind === "telegram" ? Send : kind === "email" ? Mail : kind === "slack" ? Hash : Webhook;
  return <Icon aria-hidden className={className} />;
}
