import type { Audience, AudiencePreview, Channel, ChannelKind, ChannelReach, Contact, ExclusionReason, Group, Organisation, SegmentRules, Suppression, VariantInput } from "../api/schemas";
import { addressFor, normalisePhone, validAddress } from "./address";
import { bodyFor, pickVariant, smsCount } from "./template";

export const emptyRules = (): SegmentRules => ({ regions: [], org_types: [], organisations: [], languages: [], groups: [], has_channel: [] });

export const rulesEmpty = (r: SegmentRules | null) =>
  !r || (r.regions.length + r.org_types.length + r.organisations.length + r.languages.length + r.groups.length + r.has_channel.length === 0);

/** Every rule set must match (AND); within a rule, any of its values (OR). An empty segment matches no one. */
export function matchesRules(c: Contact, rules: SegmentRules | null, orgs: Map<string, Organisation>): boolean {
  if (!rules || rulesEmpty(rules)) return false;
  const org = c.organisation_id ? orgs.get(c.organisation_id) : undefined;
  if (rules.regions.length && !rules.regions.includes(c.region)) return false;
  if (rules.org_types.length && !(org && rules.org_types.includes(org.type))) return false;
  if (rules.organisations.length && !(c.organisation_id && rules.organisations.includes(c.organisation_id))) return false;
  if (rules.languages.length && !rules.languages.includes(c.language)) return false;
  if (rules.groups.length && !rules.groups.some((g) => c.groups.includes(g))) return false;
  if (rules.has_channel.length && !rules.has_channel.every((ch) => validAddress(ch, addressFor(c, ch)))) return false;
  return true;
}

export function isMember(c: Contact, g: Pick<Group, "id" | "kind" | "rules">, orgs: Map<string, Organisation>): boolean {
  return g.kind === "static" ? c.groups.includes(g.id) : matchesRules(c, g.rules, orgs);
}

export function membersOf(g: Pick<Group, "id" | "kind" | "rules">, contacts: Contact[], orgs: Organisation[]): Contact[] {
  const byId = new Map(orgs.map((o) => [o.id, o]));
  return contacts.filter((c) => isMember(c, g, byId));
}

/** The contacts a broadcast goes to: members of its groups and organisations, plus named contacts, minus exclusions. */
export function resolveAudience(a: Audience, contacts: Contact[], groups: Group[], orgs: Organisation[]): Contact[] {
  const byOrg = new Map(orgs.map((o) => [o.id, o]));
  const chosen = groups.filter((g) => a.groups.includes(g.id));
  const exclude = new Set(a.exclude);
  return contacts.filter(
    (c) =>
      !exclude.has(c.id) &&
      (a.contacts.includes(c.id) || (c.organisation_id !== null && a.organisations.includes(c.organisation_id)) || chosen.some((g) => isMember(c, g, byOrg))),
  );
}

export const suppressionKey = (channel: ChannelKind, address: string) =>
  `${channel === "telegram" ? "telegram" : channel === "email" ? "email" : "phone"}:${channel === "email" ? address.trim().toLowerCase() : (normalisePhone(address) ?? address.trim())}`;

export function suppressedSet(list: Pick<Suppression, "channel" | "address">[]): Set<string> {
  return new Set(list.map((s) => suppressionKey(s.channel, s.address)));
}

/** Why a contact cannot be sent to on a channel, or null when it can. Opt-out always wins, even for an emergency. */
export function exclusionFor(c: Contact, channel: Pick<Channel, "id" | "requires_opt_in">, suppressed: Set<string>): ExclusionReason | null {
  const address = addressFor(c, channel.id);
  if (!address || !validAddress(channel.id, address)) return "no_address";
  if (suppressed.has(suppressionKey(channel.id, address))) return "suppressed";
  const consent = c.consent[channel.id];
  if (consent?.status === "opted_out") return "opted_out";
  if (channel.requires_opt_in && consent?.status !== "opted_in") return "no_opt_in";
  return null;
}

/** Messages one recipient costs on a channel: SMS counts segments of the variant they will get. */
export function messagesFor(channel: ChannelKind, variant: VariantInput | undefined, render: (t: string) => string = (t) => t): number {
  if (channel !== "sms" || !variant) return 1;
  return Math.max(1, smsCount(render(bodyFor(variant, "sms"))).segments);
}

export function previewAudience(input: {
  audience: Audience;
  channels: ChannelKind[];
  content: VariantInput[];
  languageMode: "auto" | "id" | "en";
  contacts: Contact[];
  groups: Group[];
  organisations: Organisation[];
  channelInfo: Channel[];
  suppressions: Pick<Suppression, "channel" | "address">[];
}): AudiencePreview {
  const people = resolveAudience(input.audience, input.contacts, input.groups, input.organisations);
  const suppressed = suppressedSet(input.suppressions);
  const channels: Partial<Record<ChannelKind, ChannelReach>> = {};
  const reachedSomewhere = new Set<string>();
  let currency = "";
  for (const kind of input.channels) {
    const ch = input.channelInfo.find((c) => c.id === kind);
    if (!ch) continue;
    currency ||= ch.currency;
    const r: ChannelReach = { reachable: 0, no_address: 0, opted_out: 0, no_opt_in: 0, suppressed: 0, quota_remaining: Math.max(0, ch.daily_quota - ch.used_today), messages: 0, cost: 0 };
    for (const c of people) {
      const why = exclusionFor(c, ch, suppressed);
      if (why) r[why] += 1;
      else {
        r.reachable += 1;
        reachedSomewhere.add(c.id);
        r.messages += messagesFor(kind, pickVariant(input.content, input.languageMode, c.language));
      }
    }
    r.cost = r.messages * ch.cost_per_message;
    channels[kind] = r;
  }
  const recipients = Object.values(channels).reduce((n, r) => n + (r?.reachable ?? 0), 0);
  return {
    contacts: people.length,
    languages: { id: people.filter((c) => c.language === "id").length, en: people.filter((c) => c.language === "en").length },
    channels,
    unreachable: people.length - reachedSomewhere.size,
    recipients,
    currency,
    sample: people.slice(0, 8).map((c) => ({ id: c.id, display_name: c.display_name })),
  };
}

/** Contacts with no consent recorded on any channel they have an address for. */
export function missingConsent(c: Contact): boolean {
  return (["whatsapp", "email", "sms", "telegram"] as const).some((ch) => addressFor(c, ch) && !c.consent[ch]);
}

/** Contacts with no usable address on any channel. */
export function missingAddress(c: Contact): boolean {
  return (["whatsapp", "email", "sms", "telegram"] as const).every((ch) => !validAddress(ch, addressFor(c, ch)));
}
