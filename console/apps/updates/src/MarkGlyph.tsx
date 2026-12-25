import type { StationMark } from "./model";

const MARK_COLOR: Record<StationMark, string> = {
  done: "var(--c-ok)",
  soaking: "var(--c-info)",
  updating: "var(--c-info)",
  unhealthy: "var(--c-warn)",
  failed: "var(--c-bad)",
  offline: "var(--c-fg-subtle)",
  waiting: "var(--c-fg-subtle)",
};

/** A different shape per state, so colour is never the only signal. */
export function MarkGlyph({ mark, size = 12 }: { mark: StationMark; size?: number }) {
  const c = MARK_COLOR[mark];
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 12 12" className="shrink-0">
      {mark === "done" && <circle cx="6" cy="6" r="5" fill={c} />}
      {mark === "soaking" && (
        <>
          <circle cx="6" cy="6" r="4.8" fill="none" stroke={c} strokeWidth="1.2" />
          <circle cx="6" cy="6" r="2.6" fill={c} />
        </>
      )}
      {mark === "updating" && (
        <>
          <circle cx="6" cy="6" r="4.8" fill="none" stroke={c} strokeWidth="1.2" />
          <path d="M6 1.2 A4.8 4.8 0 0 1 6 10.8 Z" fill={c} />
        </>
      )}
      {mark === "unhealthy" && <path d="M6 1 L11 10.5 L1 10.5 Z" fill={c} />}
      {mark === "failed" && <path d="M2 2 L10 10 M10 2 L2 10" stroke={c} strokeWidth="2.5" strokeLinecap="round" />}
      {mark === "offline" && <circle cx="6" cy="6" r="4.6" fill="none" stroke={c} strokeWidth="1.3" strokeDasharray="2 1.6" />}
      {mark === "waiting" && <circle cx="6" cy="6" r="4.6" fill="none" stroke={c} strokeWidth="1.2" />}
    </svg>
  );
}
