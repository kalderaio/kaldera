import { useT } from "@openkaldera/app-sdk";
import { networkMessages } from "../messages";

const DOT = { ok: "bg-ok", stopped: "bg-bad", unknown: "bg-fg-muted", unprobed: "border border-fg-subtle", none: "" } as const;

/** A place's or a link's probe state as a dot and a word. */
export function LinkDot({ state }: { state: keyof typeof DOT }) {
  const t = useT(networkMessages);
  const word = { ok: t("linkUp"), stopped: t("linkDown"), unknown: t("linkUnknown"), unprobed: t("linkNotProbed"), none: t("noLinksShort") }[state];
  if (state === "none") return <span className="text-sm text-fg-subtle">{word}</span>;
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm ${state === "stopped" ? "font-medium text-bad" : "text-fg"}`}>
      <span aria-hidden className={`size-2 rounded-full ${DOT[state]}`} />
      {word}
    </span>
  );
}
