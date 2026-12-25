import type { ChannelKind, Contact } from "../api/schemas";

/** A phone number as E.164 (+6281200001234), reading local Indonesian forms (0812…, 62812…); null when it is not one. */
export function normalisePhone(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  let digits = s.replace(/[\s().-]/g, "");
  if (digits.startsWith("00")) digits = "+" + digits.slice(2);
  else if (digits.startsWith("0")) digits = "+62" + digits.slice(1);
  else if (/^62\d/.test(digits)) digits = "+" + digits;
  if (!/^\+[1-9]\d{7,14}$/.test(digits)) return null;
  return digits;
}

/** +6281200001234 as +62 812-0000-1234; anything else as given. */
export function formatPhone(e164: string): string {
  const m = /^\+62(\d{3})(\d{4})(\d{3,5})$/.exec(e164);
  return m ? `+62 ${m[1]}-${m[2]}-${m[3]}` : e164;
}

export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());

/** A Telegram username (@name, 5 to 32 letters, digits and underscores) or a numeric chat id. */
export const isTelegram = (s: string) => /^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(s.trim()) || /^-?\d{5,15}$/.test(s.trim());

/** Where a contact is reached on a channel: WhatsApp and SMS use the first mobile number when no WhatsApp number is set. */
export function addressFor(c: Pick<Contact, "phones" | "emails" | "whatsapp" | "telegram">, channel: ChannelKind): string {
  const mobile = c.phones.find((p) => p.label === "mobile")?.number ?? c.phones[0]?.number ?? "";
  switch (channel) {
    case "email":
      return c.emails[0]?.address ?? "";
    case "sms":
      return mobile;
    case "whatsapp":
      return c.whatsapp || "";
    case "telegram":
      return c.telegram || "";
  }
}

export function validAddress(channel: ChannelKind, address: string): boolean {
  if (channel === "email") return isEmail(address);
  if (channel === "telegram") return isTelegram(address);
  return normalisePhone(address) !== null;
}

export const displayAddress = (channel: ChannelKind, address: string) => (channel === "sms" || channel === "whatsapp" ? formatPhone(address) : address);

/** The settings each channel needs before it can send; secrets are write-only and never read back. */
export const CHANNEL_FIELDS: Record<ChannelKind, { key: string; secret?: boolean; optional?: boolean; kind?: "email" | "phone" | "number" }[]> = {
  whatsapp: [
    { key: "phone_number", kind: "phone" },
    { key: "display_name" },
    { key: "phone_number_id" },
    { key: "business_account_id" },
    { key: "access_token", secret: true },
  ],
  email: [
    { key: "from_name" },
    { key: "from_address", kind: "email" },
    { key: "reply_to", kind: "email", optional: true },
    { key: "smtp_host" },
    { key: "smtp_port", kind: "number" },
    { key: "smtp_username" },
    { key: "smtp_password", secret: true },
  ],
  sms: [{ key: "provider" }, { key: "sender_id" }, { key: "api_key", secret: true }],
  telegram: [{ key: "bot_username" }, { key: "bot_token", secret: true }],
};

/** The identity recipients see: the number, the from address, the sender id or the bot. */
export function senderOf(channel: ChannelKind, config: Record<string, string>): string {
  switch (channel) {
    case "whatsapp":
      return config.phone_number ? `${config.display_name ?? ""} ${formatPhone(normalisePhone(config.phone_number) ?? config.phone_number)}`.trim() : "";
    case "email":
      return config.from_address ? `${config.from_name ?? ""} <${config.from_address}>`.trim() : "";
    case "sms":
      return config.sender_id ?? "";
    case "telegram":
      return config.bot_username ?? "";
  }
}

/** Which required settings are missing, given the saved config and which secrets are set. */
export function missingFields(channel: ChannelKind, config: Record<string, string>, secretsSet: string[]): string[] {
  return CHANNEL_FIELDS[channel].filter((f) => !f.optional && (f.secret ? !secretsSet.includes(f.key) : !(config[f.key] ?? "").trim())).map((f) => f.key);
}

/** A field's value problem: "email", "phone" or "number" when it does not look like one. */
export function fieldProblem(kind: "email" | "phone" | "number" | undefined, value: string): string | null {
  if (!value.trim() || !kind) return null;
  if (kind === "email" && !isEmail(value)) return "email";
  if (kind === "phone" && !normalisePhone(value)) return "phone";
  if (kind === "number" && !/^\d+$/.test(value.trim())) return "number";
  return null;
}
