import { useT } from "@openkaldera/app-sdk";
import { FlowLine, type LinkFlow } from "@openkaldera/ui";
import { networkMessages } from "../messages";

const FLOWS: [LinkFlow, "flowFlowing" | "flowWeak" | "flowSilent" | "flowDown"][] = [
  ["flowing", "flowFlowing"],
  ["weak", "flowWeak"],
  ["silent", "flowSilent"],
  ["down", "flowDown"],
];

/** The map's key: place symbols, and link lines by data flow. */
export function Legend() {
  const t = useT(networkMessages);
  return (
    <ul className="flex flex-wrap gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-2 border-t border-line px-[var(--d-pad)] py-[min(0.75rem,var(--d-pad))] text-sm text-fg-muted" aria-label={t("mapLegend")}>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><circle cx="7" cy="7" r="6" className="fill-ok stroke-ok" strokeWidth="2" /></svg>{t("legendStationOnline")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><circle cx="7" cy="7" r="6" className="fill-bad stroke-bad" strokeWidth="2" /></svg>{t("legendStationOffline")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><circle cx="7" cy="7" r="6" className="fill-surface stroke-info" strokeWidth="2" /></svg>{t("legendPlanned")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><polygon points="7,1 13,7 7,13 1,7" className="fill-accent-soft stroke-accent" strokeWidth="2" /></svg>{t("legendPost")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><rect x="1" y="1" width="12" height="12" rx="2" className="fill-accent-soft stroke-accent" strokeWidth="2" /></svg>{t("legendOffice")}</li>
      <li className="flex items-center gap-2"><svg aria-hidden width="14" height="14"><polygon points="7,1 13,13 1,13" className="fill-warn-soft stroke-warn" strokeWidth="2" /></svg>{t("legendVolcano")}</li>
      {FLOWS.map(([flow, text]) => (
        <li key={flow} className="flex items-center gap-2">
          <svg aria-hidden width="44" height="20"><FlowLine d="M2,10 L42,10" mid={{ x: 22, y: 10 }} flow={flow} unit={0.8} still /></svg>
          {t(text)}
        </li>
      ))}
      <li className="flex items-center gap-2"><svg aria-hidden width="20" height="6"><line x1="0" y1="3" x2="20" y2="3" className="stroke-fg-muted" strokeWidth="2" /></svg>{t("legendLinkIdle")}</li>
    </ul>
  );
}
