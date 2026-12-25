import type { Broadcast, Recipient } from "../api/schemas";
import { render } from "./template";
import { toCsv } from "./csv";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** CAP times carry an explicit offset and no fraction: 2026-12-01T03:00:00+00:00. */
export const capTime = (iso: string) => new Date(iso).toISOString().replace(/\.\d{3}Z$/, "+00:00");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The broadcast as a CAP 1.2 alert, one info block per language, for other warning systems to relay. */
export function capXml(b: Broadcast, sender: string, senderName: string): string {
  if (!b.cap) return "";
  const c = b.cap;
  const infos = b.content.map((v) => {
    const text = (s: string) => esc(render(s, { ...b.variables, name: "", organisation: "", role: "", region: "", first_name: "" }).replace(/\[[a-z_]+\]/g, "").trim());
    const headline = v.email_subject || b.title;
    const description = v.sms_body || v.whatsapp_body || v.email_body;
    return [
      "  <info>",
      `    <language>${v.language === "id" ? "id-ID" : "en-US"}</language>`,
      "    <category>Geo</category>",
      `    <event>${esc(c.event)}</event>`,
      `    <urgency>${cap(c.urgency)}</urgency>`,
      `    <severity>${cap(c.severity)}</severity>`,
      `    <certainty>${cap(c.certainty)}</certainty>`,
      c.expires ? `    <expires>${capTime(c.expires)}</expires>` : "",
      `    <senderName>${esc(senderName)}</senderName>`,
      `    <headline>${text(headline)}</headline>`,
      `    <description>${text(description)}</description>`,
      c.instruction ? `    <instruction>${esc(c.instruction)}</instruction>` : "",
      "    <area>",
      `      <areaDesc>${esc(c.area)}</areaDesc>`,
      "    </area>",
      "  </info>",
    ]
      .filter(Boolean)
      .join("\n");
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">',
    `  <identifier>${esc(b.name || b.id)}</identifier>`,
    `  <sender>${esc(sender)}</sender>`,
    `  <sent>${capTime(b.sent_at ?? b.updated_at)}</sent>`,
    `  <status>Actual</status>`,
    `  <msgType>${b.status === "cancelled" ? "Cancel" : "Alert"}</msgType>`,
    "  <scope>Public</scope>",
    ...infos,
    "</alert>",
    "",
  ].join("\n");
}

/** One row per recipient and channel, for the record. */
export function reportCsv(recipients: Recipient[]): string {
  const head = ["contact", "organisation", "channel", "address", "language", "status", "reason", "attempts", "fallback_of", "acknowledged_at", "updated_at"];
  return toCsv([head, ...recipients.map((r) => [r.display_name, r.organisation_name, r.channel, r.address, r.language, r.status, r.reason, r.attempt, r.fallback_of ?? "", r.acknowledged_at ?? "", r.updated_at ?? ""])]);
}
