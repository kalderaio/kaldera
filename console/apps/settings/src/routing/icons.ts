import { Mail, MessageSquare, Send, Webhook, type LucideIcon } from "lucide-react";
import type { ChannelKind } from "../api/routing";

export const KIND_ICON: Record<ChannelKind, LucideIcon> = { telegram: Send, email: Mail, webhook: Webhook, slack: MessageSquare };
export const SEVERITY_DOT: Record<string, string> = { info: "bg-info", warning: "bg-warn", critical: "bg-bad" };
