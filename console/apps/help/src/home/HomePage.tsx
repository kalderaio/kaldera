/** The help centre's front page. The query lives in the URL (?q=), so a search can be shared and Back returns to it. */
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { Search } from "lucide-react";
import clsx from "clsx";
import { useShell, useT } from "@openkaldera/app-sdk";
import { inputClass, PageHeader } from "@openkaldera/ui";
import { helpMessages } from "../messages";
import { search } from "../search";
import { SearchResults } from "../search/SearchResults";
import { useEntries } from "../shared/useEntries";
import { useLibrary } from "../shared/useLibrary";
import { FromAppCard } from "./FromAppCard";
import { SectionTiles } from "./SectionTiles";

export function HomePage() {
  const t = useT(helpMessages);
  const shell = useShell();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const from = params.get("from");
  const entries = useEntries();
  const lib = useLibrary();
  const hits = useMemo(() => search(entries, q), [entries, q]);
  const apps = shell.appHelp?.() ?? [];
  const fromHelp = from ? apps.find((h) => h.app.id === from) : undefined;
  const shortcuts = 4 + apps.reduce((n, h) => n + h.shortcuts.length, 0);

  const setQ = (v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set("q", v);
    else next.delete("q");
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader title={t("homeTitle")} description={t("homeLead")} />
      <div className="relative mb-6 max-w-2xl">
        <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-5 -translate-y-1/2 text-fg-muted" />
        <input
          type="search"
          autoFocus
          className={clsx(inputClass, "h-12 ps-11 text-base")}
          aria-label={t("searchLabel")}
          placeholder={t("searchPlaceholder")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {q.trim() ? (
        <SearchResults hits={hits} q={q} />
      ) : (
        <>
          {fromHelp && <FromAppCard help={fromHelp} />}
          <SectionTiles runbooks={lib.data?.runbooks.length ?? 0} shortcuts={shortcuts} />
        </>
      )}
    </>
  );
}
