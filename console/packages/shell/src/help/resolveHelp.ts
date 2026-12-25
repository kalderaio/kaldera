import { appText, type ResolvedAppHelp } from "@kalderaio/app-sdk";
import type { AppRegistry } from "../registry";

/** Every first-party app's help, texts resolved in the current language (for the help centre app). */
export function resolveAppHelp(registry: AppRegistry): ResolvedAppHelp[] {
  const out: ResolvedAppHelp[] = [];
  for (const a of registry.apps) {
    if (a.kind !== "builtin" || !a.def.help) continue;
    const h = a.def.help;
    const text = (k: string) => appText(a.def, k);
    out.push({
      app: a.summary,
      summary: h.summary ? text(h.summary) : null,
      topics: (h.topics ?? []).map((tp) => ({ title: text(tp.title), body: text(tp.body) })),
      shortcuts: (h.shortcuts ?? []).map((s) => ({ keys: s.keys, action: text(s.action), group: s.group ? text(s.group) : undefined })),
    });
  }
  return out;
}
