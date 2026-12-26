import { format } from "@openkaldera/i18n";
import { Badge } from "@openkaldera/ui";
import { auditActionMessages } from "./auditMessages";

const text = (key: string) => (key in auditActionMessages.en ? format(auditActionMessages, key as "verbObject") : null);

/** What an action such as catalogue.archive means, in the reader's language; null when it has no name yet. */
export function auditActionLabel(action: string): string | null {
  const whole = text(`act_${action.replaceAll(".", "_")}`);
  if (whole) return whole;
  const [resource = "", verb = ""] = action.split(".");
  const [does, object] = [text(`do_${verb}`), text(`on_${resource}`)];
  return does && object ? format(auditActionMessages, "verbObject", { verb: does, object }) : null;
}

/** Filter choices for the actions in a log: each by name, after one for its whole resource where that has several. */
export function auditActionOptions(actions: string[], any: string): { value: string; label: string }[] {
  const groups = new Map<string, string[]>();
  for (const a of [...actions].sort()) {
    const resource = a.split(".")[0]!;
    groups.set(resource, [...(groups.get(resource) ?? []), a]);
  }
  const named = (name: string, label: string | null) => (label ? `${name} · ${label}` : name);
  const out = [{ value: "", label: any }];
  for (const [resource, list] of groups) {
    const object = text(`on_${resource}`);
    if (list.length > 1) out.push({ value: `${resource}.*`, label: named(`${resource}.*`, object && format(auditActionMessages, "allOf", { object })) });
    for (const a of list) out.push({ value: a, label: named(a, auditActionLabel(a)) });
  }
  return out;
}

/** A full resource name without its service, and a person's as their email: enough to tell entries apart. */
export const auditName = (name: string) => name.replace(/^\/\/[a-z]+\.openkaldera\.org\/(users\/)?/, "");

const TONES: Record<string, "warn" | "bad"> = { "session.failed": "warn", "session.blocked": "bad" };

export function AuditAction({ action }: { action: string }) {
  const label = auditActionLabel(action);
  return (
    <>
      <Badge tone={TONES[action] ?? (action.startsWith("token.") ? "warn" : "info")}>{action}</Badge>
      {label && <span className="type-caption mt-0.5 block whitespace-nowrap">{label}</span>}
    </>
  );
}
