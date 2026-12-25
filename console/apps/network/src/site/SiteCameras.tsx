import { Link } from "react-router";
import { Settings } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import type { LiveFeed } from "@openkaldera/sdk";
import { LivePlayer, useLiveStateText } from "@openkaldera/registry";
import { buttonClass } from "@openkaldera/ui";
import { networkMessages } from "../messages";

/** Feeds are set up in the Cameras app. */
export function SiteCameras({ feeds, canManage }: { feeds: LiveFeed[]; canManage: boolean }) {
  const t = useT(networkMessages);
  const state = useLiveStateText();
  return (
    <>
      <div className="mb-[var(--d-gap)] flex items-center justify-between gap-[var(--d-gap-s)]">
        <p className="text-sm text-fg-muted">{t("camerasIntro")}</p>
        {canManage && (
          <Link to="/cameras/live" className={buttonClass("secondary", "sm")}>
            <Settings aria-hidden className="size-4" />
            {t("camerasManage")}
          </Link>
        )}
      </div>
      <ul className="grid gap-[var(--d-gap)] md:grid-cols-2">
        {feeds.map((f) => (
          <li key={f.id} className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <LivePlayer feed={f} />
            <div className="px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
              <p className="font-medium text-fg">{f.label}</p>
              <p className="type-caption text-fg-muted">{state(f)}</p>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
