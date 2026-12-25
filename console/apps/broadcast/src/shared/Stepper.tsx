import { clsx } from "clsx";
import { Check } from "lucide-react";
import { useBT } from "../text";

/** The steps of a flow, with the current one marked; earlier steps can be revisited when onSelect is given. */
export function Stepper({ steps, current, onSelect }: { steps: { id: string; label: string }[]; current: string; onSelect?: (id: string) => void }) {
  const t = useBT();
  const at = steps.findIndex((s) => s.id === current);
  return (
    <nav aria-label={t("steps")} className="mb-4">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-2">
        {steps.map((s, i) => {
          const done = i < at;
          const active = i === at;
          const content = (
            <>
              <span
                className={clsx(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  done ? "bg-accent text-accent-fg" : active ? "border-2 border-accent text-accent" : "border border-line text-fg-muted",
                )}
              >
                {done ? <Check aria-hidden className="size-3.5" /> : i + 1}
              </span>
              <span className={clsx("text-sm", active ? "font-semibold text-fg" : "text-fg-muted")}>{s.label}</span>
            </>
          );
          return (
            <li key={s.id} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
              {done && onSelect ? (
                <button type="button" onClick={() => onSelect(s.id)} className="flex items-center gap-2 rounded-md hover:underline">
                  {content}
                </button>
              ) : (
                <span className="flex items-center gap-2">{content}</span>
              )}
              {i < steps.length - 1 && <span aria-hidden className={clsx("mx-1 h-px w-6 sm:w-10", done ? "bg-accent" : "bg-line")} />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
