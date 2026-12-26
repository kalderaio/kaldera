import { Pause, Play } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Button } from "@openkaldera/ui";
import { networkMessages } from "../messages";

/** Stops and starts the data flow animation. Hidden for people whose system already asks for less motion. */
export function FlowToggle({ still, onChange }: { still: boolean; onChange: (still: boolean) => void }) {
  const t = useT(networkMessages);
  const Icon = still ? Play : Pause;
  return (
    <Button variant="ghost" size="sm" className="motion-reduce:hidden" onClick={() => onChange(!still)}>
      <Icon aria-hidden className="size-4" />
      {t(still ? "flowPlay" : "flowPause")}
    </Button>
  );
}
