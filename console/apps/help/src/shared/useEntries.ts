/** Everything searchable, in the current language: guides, event types, runbooks, terms, app help. */
import { useMemo } from "react";
import { useLocale, useShell } from "@openkaldera/app-sdk";
import { EVENT_REFERENCE } from "../content/eventTypes";
import { GLOSSARY } from "../content/glossary";
import { GUIDES } from "../content/guides";
import { pick } from "../content/types";
import type { Entry } from "../search";
import { useLibrary } from "./useLibrary";

export const termAnchor = (term: string) => `term-${term.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

export function useEntries(): Entry[] {
  const locale = useLocale();
  const shell = useShell();
  const lib = useLibrary();
  return useMemo(() => {
    const out: Entry[] = [];
    for (const g of GUIDES) {
      out.push({ kind: "guide", id: g.id, title: pick(g.title, locale), keywords: pick(g.where.label, locale), body: [g.summary, ...g.steps, ...(g.tips ?? [])].map((x) => pick(x, locale)).join(" "), path: `/help/guides/${g.id}` });
    }
    for (const r of EVENT_REFERENCE) {
      out.push({ kind: "event", id: r.code, title: `${r.code} · ${pick(r.name, locale)}`, keywords: [r.aka, r.name.en, r.name.id].filter(Boolean).join(" "), body: [r.what, r.looks, r.means, r.pick].map((x) => pick(x, locale)).join(" "), path: `/help/events/${r.code}` });
    }
    for (const t of GLOSSARY) {
      out.push({ kind: "term", id: t.term, title: t.term, keywords: t.aka, body: pick(t.definition, locale), path: `/help/glossary#${termAnchor(t.term)}` });
    }
    for (const rb of lib.data?.runbooks ?? []) out.push({ kind: "runbook", id: rb.id, title: rb.title, body: rb.source, path: `/help/runbooks/${rb.id}` });
    for (const h of shell.appHelp?.() ?? []) {
      if (!h.summary && !h.topics.length) continue;
      out.push({ kind: "app", id: h.app.id, title: h.app.name, body: [h.summary ?? "", ...h.topics.flatMap((tp) => [tp.title, tp.body])].join(" "), path: `/help?from=${h.app.id}` });
    }
    return out;
  }, [locale, shell, lib.data]);
}
