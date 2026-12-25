import { useT } from "@openkaldera/app-sdk";
import { networkMessages } from "../messages";

/** The map's key: place symbols, and link lines by probe state when any link is probed. */
export function Legend({ probed }: { probed: boolean }) {
  const t = useT(networkMessages);
  return (
    <ul className="flex flex-wrap gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-2 border-t border-line px-[var(--d-pad)] py-[min(0.75rem,var(--d-pad))] text-sm text-fg-muted" aria-label={t("mapLegend")}>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><circle cx="7" cy="7" r="6" className="fill-ok stroke-ok" strokeWidth="2" /></svg>{t("legendStationOnline")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><circle cx="7" cy="7" r="6" className="fill-bad stroke-bad" strokeWidth="2" /></svg>{t("legendStationOffline")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><circle cx="7" cy="7" r="6" className="fill-surface stroke-info" strokeWidth="2" /></svg>{t("legendPlanned")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><polygon points="7,1 13,7 7,13 1,7" className="fill-accent-soft stroke-accent" strokeWidth="2" /></svg>{t("legendPost")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><rect x="1" y="1" width="12" height="12" rx="2" className="fill-accent-soft stroke-accent" strokeWidth="2" /></svg>{t("legendOffice")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><polygon points="7,1 13,13 1,13" className="fill-warn-soft stroke-warn" strokeWidth="2" /></svg>{t("legendVolcano")}</li>
      {probed ? (
        <>
          <li className="flex items-center gap-2"><svg aria-hidden width="20" height="6"><line x1="0" y1="3" x2="20" y2="3" className="stroke-ok" strokeWidth="3" /></svg>{t("legendLinkUp")}</li>
          <li className="flex items-center gap-2"><svg aria-hidden width="20" height="6"><line x1="0" y1="3" x2="20" y2="3" className="stroke-bad" strokeWidth="3.5" /></svg>{t("legendLinkDown")}</li>
          <li className="flex items-center gap-2"><svg aria-hidden width="20" height="6"><line x1="0" y1="3" x2="20" y2="3" className="stroke-fg-muted" strokeWidth="2" strokeDasharray="8 4" /></svg>{t("legendLinkUnknown")}</li>
          <li className="flex items-center gap-2"><svg aria-hidden width="20" height="6"><line x1="0" y1="3" x2="20" y2="3" className="stroke-fg-muted" strokeWidth="2" /></svg>{t("legendLinkNotProbed")}</li>
        </>
      ) : (
        <li className="flex items-center gap-2"><svg aria-hidden width="20" height="6"><line x1="0" y1="3" x2="20" y2="3" className="stroke-fg-muted" strokeWidth="2" /></svg>{t("legendLink")}</li>
      )}
    </ul>
  );
}
