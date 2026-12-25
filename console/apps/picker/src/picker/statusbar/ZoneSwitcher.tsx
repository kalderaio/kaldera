/** The time zone as a small button in the status bar; it opens the choice of the volcano's zone, UTC and local. */
import { useRef, useState } from "react";
import clsx from "clsx";
import { Check, Clock } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { pickerMessages } from "../../messages";
import { Popover } from "../../shared/Popover";
import type { ZoneChoice } from "../../shared/util";
import type { ZoneOption } from "../zone";

export function ZoneSwitcher({ current, options, onChange }: { current: ZoneOption; options: ZoneOption[]; onChange: (c: ZoneChoice) => void }) {
  const t = useT(pickerMessages);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const text = (o: ZoneOption) => (o.choice === "volcano" ? t("zoneVolcano", { zone: o.label }) : o.choice === "utc" ? t("zoneUtc") : t("zoneLocal", { zone: o.label }));
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={t("zoneButton", { zone: current.label })}
        title={t("zoneButton", { zone: current.label })}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs font-semibold text-fg-muted hover:bg-surface-2 hover:text-fg"
      >
        <Clock aria-hidden className="size-3.5" />
        {current.label}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="above" label={t("zoneTitle")} className="w-60 p-1.5">
        <p className="px-2 pb-1 pt-0.5 text-xs font-semibold text-fg-muted">{t("zoneTitle")}</p>
        <div role="radiogroup" aria-label={t("zoneTitle")}>
          {options.map((o) => {
            const on = o.choice === current.choice;
            return (
              <button
                key={o.choice}
                type="button"
                role="radio"
                aria-checked={on}
                {...(on ? { "data-autofocus": true } : {})}
                onClick={() => {
                  onChange(o.choice);
                  setOpen(false);
                }}
                className={clsx("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-surface-2", on ? "font-semibold text-fg" : "text-fg")}
              >
                <Check aria-hidden className={clsx("size-4 shrink-0 text-accent", !on && "invisible")} />
                {text(o)}
              </button>
            );
          })}
        </div>
      </Popover>
    </>
  );
}
