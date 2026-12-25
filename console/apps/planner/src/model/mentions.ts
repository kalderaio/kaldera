/** The handle people are mentioned by: the part of the email before @. */
export const handleOf = (email: string) => email.split("@")[0]!.toLowerCase();

/** Emails of the people a text mentions with @handle (or @full-email). */
export function mentionsIn(text: string, people: { email: string }[]): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(^|[^\w.])@([\w.+-]+(?:@[\w.-]+)?)/g)) {
    const word = m[2]!.toLowerCase().replace(/\.+$/, "");
    const p = people.find((x) => x.email.toLowerCase() === word || handleOf(x.email) === word);
    if (p) out.add(p.email);
  }
  return [...out];
}

/** Splits a comment into text and mention parts, for rendering mentions as chips. */
export function splitMentions(text: string, people: { email: string }[]): { text: string; email?: string }[] {
  const parts: { text: string; email?: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(/@([\w.+-]+(?:@[\w.-]+)?)/g)) {
    const word = m[1]!.toLowerCase().replace(/\.+$/, "");
    const p = people.find((x) => x.email.toLowerCase() === word || handleOf(x.email) === word);
    if (!p) continue;
    const at = m.index!;
    if (at > 0 && /[\w.]/.test(text[at - 1]!)) continue;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push({ text: `@${word}`, email: p.email });
    last = at + 1 + word.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
