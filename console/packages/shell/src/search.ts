import { categoryLabel, type AppSummary } from "@kalderaio/app-sdk";

/**
 * Ranks apps for the Services menu search. Name matches come first (prefix before substring), then matches
 * in keywords, the category name and the description. An empty query returns nothing: the menu then shows the
 * categories instead.
 */
export function searchApps(apps: AppSummary[], query: string): AppSummary[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  const scored: { app: AppSummary; score: number }[] = [];
  for (const app of apps) {
    const name = app.name.toLowerCase();
    let score = 0;
    if (name.startsWith(q)) score = 100;
    else if (name.split(/\s+/).some((w) => w.startsWith(q))) score = 80;
    else if (name.includes(q)) score = 60;
    else if (app.id.includes(q)) score = 50;
    else if (app.keywords.some((k) => k.toLowerCase().includes(q))) score = 40;
    else if (categoryLabel(app.category).toLowerCase().includes(q)) score = 30;
    else if (app.description.toLowerCase().includes(q)) score = 20;
    if (score > 0) scored.push({ app, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.app.name.localeCompare(b.app.name)).map((s) => s.app);
}
