import { summarise } from "./parseMarkdown";

/** The operations runbooks: the Markdown files in ./runbooks, bundled as text. */
const LOADERS = import.meta.glob<string>("./runbooks/*.md", { query: "?raw", import: "default" });

export type Runbook = { id: string; title: string; summary: string; source: string };

export async function loadRunbooks(loaders: Record<string, () => Promise<string>> = LOADERS): Promise<Runbook[]> {
  const entries = await Promise.all(
    Object.entries(loaders).map(async ([path, load]) => {
      const source = await load();
      const { title, summary } = summarise(source);
      const id = path.split("/").pop()!.replace(/\.md$/, "");
      return { id, title: title || id, summary, source };
    }),
  );
  return entries.sort((a, b) => a.title.localeCompare(b.title));
}
