/**
 * Two letters for the avatar, from a sign-in name: the first letters of the first two words of the part before the
 * "@" ("ina.rahayu@x" → "IR"), or its first two letters when it is one word ("admin@x" → "AD"). Service
 * subjects ("station:ST01") use the part after the colon.
 */
export function initialsOf(subject: string): string {
  const local = subject.split("@")[0]!.split(":").pop()!;
  const words = local.split(/[._\-\s+]+/).filter(Boolean);
  const letters = words.length >= 2 ? words[0]![0]! + words[1]![0]! : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}
