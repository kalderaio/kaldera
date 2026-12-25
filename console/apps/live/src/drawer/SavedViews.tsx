import { useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { deleteView, loadViews, saveView, type SavedView } from "@openkaldera/sdk";
import { Button, inputClass } from "@openkaldera/ui";
import { liveMessages } from "../messages";

export function SavedViews({ codes, minutes, onLoad }: { codes: string[]; minutes: number; onLoad: (v: SavedView) => void }) {
  const t = useT(liveMessages);
  const [views, setViews] = useState<SavedView[]>(() => loadViews());
  const [name, setName] = useState("");
  return (
    <section aria-labelledby="live-views" className="flex flex-col gap-2 border-t border-line pt-[min(1rem,var(--d-pad))]">
      <h3 id="live-views" className="type-subheading text-fg">
        {t("views")}
      </h3>
      <p className="text-xs text-fg-muted">{t("viewsHelp")}</p>
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || codes.length === 0) return;
          setViews(saveView({ name: name.trim(), codes, minutes }));
          setName("");
        }}
      >
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <span className="text-fg">{t("viewName")}</span>
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        </label>
        <Button type="submit" disabled={!name.trim() || codes.length === 0}>
          {t("saveView")}
        </Button>
      </form>
      {views.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("noViews")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {views.map((v) => (
            <li key={v.name} className="flex items-center justify-between gap-2 py-1.5 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium text-fg">{v.name}</span>
                <span className="text-xs text-fg-muted">{t("viewSummary", { count: v.codes.length, minutes: v.minutes })}</span>
              </span>
              <span className="flex shrink-0 gap-1">
                <Button size="sm" onClick={() => onLoad(v)} aria-label={t("loadViewNamed", { name: v.name })}>
                  {t("loadView")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setViews(deleteView(v.name))} aria-label={t("deleteViewNamed", { name: v.name })}>
                  {t("deleteView")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
