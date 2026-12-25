/** One observation in a list: when and where, a small drawing of it, and what was seen as short labels. */
import { Link } from "react-router";
import { Camera, Lock } from "lucide-react";
import { Badge } from "@openkaldera/ui";
import type { Entry } from "../api/schemas";
import { op } from "../shared/paths";
import { fmt, useOT } from "../text";
import { VolcanoView } from "../visual/VolcanoView";

export function EntryRow({ entry: e, postName, azimuth, tz, canWrite }: { entry: Entry; postName: string; azimuth?: number; tz: string; canWrite: boolean }) {
  const t = useOT();
  const editable = canWrite && !e.signed;
  const flows = e.activity.reduce((s, a) => s + a.count, 0);
  const longest = Math.max(0, ...e.activity.map((a) => a.runout_m ?? 0));
  return (
    <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
      {azimuth !== undefined && (
        <div className="w-full shrink-0 sm:w-56">
          <VolcanoView postName={postName} azimuth={azimuth} view={e} height={130} compact />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          {editable ? (
            <Link to={op(`log/entries/${encodeURIComponent(e.id)}`)} className="font-semibold text-link hover:underline">
              {fmt.time(e.observed_at, tz)}
            </Link>
          ) : (
            <Link to={op(`shifts/${encodeURIComponent(e.shift_id)}`)} className="font-semibold text-link hover:underline">
              {fmt.time(e.observed_at, tz)}
            </Link>
          )}
          <span className="text-fg-muted">{postName}</span>
          <span className="text-xs text-fg-muted">{fmt.date(e.observed_at, tz)}</span>
          {e.signed && (
            <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
              <Lock aria-hidden className="size-3" />
              {t("signedShort")}
            </span>
          )}
        </p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          <Badge>{t(`weather_${e.weather}`)}</Badge>
          <Badge tone={e.summit === "covered" ? "neutral" : "info"}>{t(`summit_${e.summit}`)}</Badge>
          {e.plume.observed && <Badge>{e.plume.height_m !== null ? t("chipPlume", { m: fmt.num(e.plume.height_m), colour: t(`colour_${e.plume.colour || "white"}`) }) : t("plumeNoHeight")}</Badge>}
          {flows > 0 && <Badge tone="warn">{t("chipFlows", { count: flows, km: fmt.num(longest / 1000, 1) })}</Badge>}
          {e.incandescence !== "none" && <Badge tone="bad">{t(`glow_${e.incandescence}`)}</Badge>}
          {e.sounds.map((s) => (
            <Badge key={s}>{t(`sound_${s}`)}</Badge>
          ))}
          {e.frames.length > 0 && (
            <Badge>
              <Camera aria-hidden className="size-3" />
              {t("chipPhotos", { count: e.frames.length })}
            </Badge>
          )}
        </div>
        {e.notes && <p className="mt-1 line-clamp-2 text-sm text-fg-muted">{e.notes}</p>}
      </div>
    </div>
  );
}
