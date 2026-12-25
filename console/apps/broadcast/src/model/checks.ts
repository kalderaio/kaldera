import type { AudiencePreview, BroadcastInput, Channel, ChannelKind, Language, Settings, Template } from "../api/schemas";
import { broadcastVariables, hasChannel } from "./template";
import { overridesQuietHours, releaseTime } from "./time";

export type Check = {
  code:
    | "no_channels"
    | "channel_not_connected"
    | "no_recipients"
    | "missing_content"
    | "whatsapp_needs_template"
    | "whatsapp_not_approved"
    | "whatsapp_changed"
    | "missing_variable"
    | "over_quota"
    | "cap_incomplete"
    | "cap_expired"
    | "schedule_past"
    | "unreachable"
    | "missing_language"
    | "quiet_hours_hold"
    | "needs_approval";
  level: "error" | "warning" | "info";
  channel?: ChannelKind;
  language?: Language;
  values?: Record<string, string | number>;
};

export const needsCap = (p: BroadcastInput["priority"]) => p === "warning" || p === "emergency";
export const needsApproval = (p: BroadcastInput["priority"], s: Pick<Settings, "approval_priorities">) => s.approval_priorities.includes(p);

/**
 * What stands between a broadcast and sending, worst first. Errors block sending (the service refuses with 422);
 * warnings and notes are shown on review. The same rules run in the browser and in the service.
 */
export function sendChecks(b: BroadcastInput, ctx: { preview: AudiencePreview | null; channels: Channel[]; template: Template | null; settings: Settings; now: number }): Check[] {
  const out: Check[] = [];
  if (b.channels.length === 0) out.push({ code: "no_channels", level: "error" });
  for (const kind of b.channels) {
    const ch = ctx.channels.find((c) => c.id === kind);
    if (!ch || ch.status !== "connected") out.push({ code: "channel_not_connected", level: "error", channel: kind });
  }
  const languages: Language[] = b.language_mode === "auto" ? (b.content.map((v) => v.language) as Language[]) : [b.language_mode];
  for (const kind of b.channels) {
    for (const lang of languages) {
      const v = b.content.find((x) => x.language === lang);
      if (!v || !hasChannel(v, kind)) out.push({ code: "missing_content", level: "error", channel: kind, language: lang });
    }
  }
  if (b.channels.includes("whatsapp")) {
    if (!b.template_id || !ctx.template) out.push({ code: "whatsapp_needs_template", level: "error", channel: "whatsapp" });
    else {
      for (const lang of languages) {
        const tv = ctx.template.variants.find((v) => v.language === lang);
        const bv = b.content.find((v) => v.language === lang);
        if (!tv || tv.whatsapp_approval !== "approved") out.push({ code: "whatsapp_not_approved", level: "error", channel: "whatsapp", language: lang });
        else if (bv && bv.whatsapp_body !== tv.whatsapp_body) out.push({ code: "whatsapp_changed", level: "error", channel: "whatsapp", language: lang });
      }
    }
  }
  for (const v of broadcastVariables(b.content.filter((x) => languages.includes(x.language)), b.channels)) {
    if (!(b.variables[v] ?? "").trim()) out.push({ code: "missing_variable", level: "error", values: { variable: v } });
  }
  if (needsCap(b.priority)) {
    const cap = b.cap;
    if (!cap || !cap.event.trim() || !cap.area.trim() || !cap.expires) out.push({ code: "cap_incomplete", level: "error" });
    else if (Date.parse(cap.expires) <= ctx.now) out.push({ code: "cap_expired", level: "error" });
  }
  const at = b.scheduled_at ? Date.parse(b.scheduled_at) : ctx.now;
  if (b.scheduled_at && at < ctx.now - 60_000) out.push({ code: "schedule_past", level: "error" });
  if (ctx.preview) {
    if (ctx.preview.recipients === 0) out.push({ code: "no_recipients", level: "error" });
    if (!b.scheduled_at) {
      for (const kind of b.channels) {
        const r = ctx.preview.channels[kind];
        if (r && r.messages > r.quota_remaining) out.push({ code: "over_quota", level: "error", channel: kind, values: { needed: r.messages, remaining: r.quota_remaining } });
      }
    }
    if (ctx.preview.unreachable > 0) out.push({ code: "unreachable", level: "warning", values: { count: ctx.preview.unreachable } });
    if (b.language_mode === "auto") {
      for (const lang of ["id", "en"] as const) {
        if (ctx.preview.languages[lang] > 0 && !b.content.some((v) => v.language === lang)) out.push({ code: "missing_language", level: "warning", language: lang, values: { count: ctx.preview.languages[lang] } });
      }
    }
  }
  const release = releaseTime(at, ctx.settings.quiet_hours, b.priority);
  if (release > at && !overridesQuietHours(b.priority)) out.push({ code: "quiet_hours_hold", level: "info", values: { until: new Date(release).toISOString() } });
  if (needsApproval(b.priority, ctx.settings)) out.push({ code: "needs_approval", level: "info" });
  const rank = { error: 0, warning: 1, info: 2 };
  return out.sort((x, y) => rank[x.level] - rank[y.level]);
}

export const blocking = (checks: Check[]) => checks.filter((c) => c.level === "error");
