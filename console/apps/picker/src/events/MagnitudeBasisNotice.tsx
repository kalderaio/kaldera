/** When the magnitudes rest on an origin that is no longer preferred: said plainly, with a way to measure again. */
import { Link } from "react-router";
import { AlertTriangle } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { linkButtonClass } from "@openkaldera/ui";
import type { CatalogEvent } from "../api";
import { pickerMessages } from "../messages";
import { magnitudeBasis, originHistory, originNames, preferredOriginId } from "./eventModel";

export function MagnitudeBasisNotice({ event: e, pickerLink }: { event: CatalogEvent; pickerLink: string }) {
  const t = useT(pickerMessages);
  const b = magnitudeBasis(e);
  if (!b.analystStale && !b.preferredStale) return null;
  const names = originNames(originHistory(e));
  const on = names.get(b.analystStale ? b.analystOrigin : e.magnitude_origin_id) ?? "–";
  const pref = names.get(preferredOriginId(e)) ?? "–";
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-warn/30 bg-warn-soft px-4 py-2.5 text-sm text-warn">
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">{t("mbOlderOrigin")}</strong> {t(b.analystStale ? "mbAnalystBody" : "mbPreferredBody", { on, preferred: pref })}
      </p>
      {!e.deleted_at && (
        <Link to={pickerLink} relative="path" className={linkButtonClass("primary")}>
          {t("mbRemeasure")}
        </Link>
      )}
    </div>
  );
}
