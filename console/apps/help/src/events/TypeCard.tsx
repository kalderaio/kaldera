/** One event type as a tile: colour and code, its schematic, its band, onset and duration; it opens the type. */
import { Link } from "react-router";
import clsx from "clsx";
import { useT } from "@openkaldera/app-sdk";
import { helpMessages } from "../messages";
import { BandBar, Schematic } from "./Schematic";
import type { CatalogType } from "./useCatalogTypes";

export function TypeCard({ type }: { type: CatalogType }) {
  const t = useT(helpMessages);
  const sig = type.ref?.signature;
  return (
    <Link
      to={type.code}
      className={clsx("group flex flex-col gap-2 rounded-xl border border-line bg-surface p-4 shadow-card transition-colors hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-accent", !type.inUse && "opacity-70")}
    >
      <div className="flex items-start gap-2">
        <span aria-hidden className="mt-1 size-3 shrink-0 rounded-sm" style={{ backgroundColor: type.color }} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-fg group-hover:text-accent">
            {type.code} <span className="font-normal text-fg-muted">{type.name}</span>
          </p>
          {type.ref?.aka && <p className="text-xs text-fg-subtle">{type.ref.aka}</p>}
        </div>
        {!type.inUse && <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-fg-muted">{t("eventsInactive")}</span>}
      </div>
      {sig ? (
        <>
          <Schematic code={type.code} sig={sig} color={type.color} />
          <BandBar band={sig.band} color={type.color} />
          <p className="flex gap-3 text-xs text-fg-muted">
            <span>{sig.onset === "impulsive" ? t("onsetImpulsive") : t("onsetEmergent")}</span>
            <span>{t("durationAbout", { seconds: sig.seconds })}</span>
          </p>
        </>
      ) : (
        <p className="py-4 text-xs text-fg-muted">{t("eventsUnknown")}</p>
      )}
    </Link>
  );
}
