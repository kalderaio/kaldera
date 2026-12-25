import { useId } from "react";

/**
 * The kaldera mark (public/kaldera-mark.svg), inlined so it needs no request. Each instance gets its own
 * gradient and clip ids (useId), so two marks on one page never share definitions. Pass `decorative` next to the
 * wordmark so the name is not read twice.
 */
export function Logo({ size = 24, decorative = false, className }: { size?: number; decorative?: boolean; className?: string }) {
  const raw = useId().replace(/:/g, "");
  const id = (s: string) => `${raw}-${s}`;
  const a11y = decorative ? { "aria-hidden": true as const } : { role: "img", "aria-label": "kaldera" };
  return (
    <svg {...a11y} width={size} height={size} viewBox="0 0 48 48" className={className} focusable="false">
      <defs>
        <clipPath id={id("sphere")}>
          <circle cx="24" cy="24" r="22" />
        </clipPath>
        <linearGradient id={id("b1")} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#D3F6EC" />
          <stop offset="1" stopColor="#A3E9D9" />
        </linearGradient>
        <linearGradient id={id("b2")} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#6ED8C3" />
          <stop offset="1" stopColor="#22B3A2" />
        </linearGradient>
        <linearGradient id={id("b3")} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#8E9BFA" />
          <stop offset="1" stopColor="#4C6EF2" />
        </linearGradient>
        <linearGradient id={id("b4")} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#2F43C4" />
          <stop offset="1" stopColor="#2958EA" />
        </linearGradient>
        <radialGradient id={id("shade")} cx=".32" cy=".28" r=".85">
          <stop offset=".55" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#0B1A5C" stopOpacity=".18" />
        </radialGradient>
      </defs>
      <g clipPath={`url(#${id("sphere")})`}>
        <rect width="48" height="48" fill={`url(#${id("b1")})`} />
        <path d={BANDS[0]} fill={`url(#${id("b2")})`} />
        <path d={BANDS[1]} fill={`url(#${id("b3")})`} />
        <path d={BANDS[2]} fill={`url(#${id("b4")})`} />
        <rect width="48" height="48" fill={`url(#${id("shade")})`} />
      </g>
    </svg>
  );
}

const BANDS = ["M0 22C5 14 11 22 17 16S30 3 48 6V48H0Z", "M0 33C6 25 13 33 20 27S34 14 48 16.5V48H0Z", "M0 43C7 36 14 43 22 38S37 27 48 28V48H0Z"] as const;

/** The mark in one colour (currentColor). */
export function LogoMono({ size = 24, decorative = false, className }: { size?: number; decorative?: boolean; className?: string }) {
  const raw = useId().replace(/:/g, "");
  const clip = `${raw}-sphere`;
  const a11y = decorative ? { "aria-hidden": true as const } : { role: "img", "aria-label": "kaldera" };
  return (
    <svg {...a11y} width={size} height={size} viewBox="0 0 48 48" className={className} focusable="false">
      <defs>
        <clipPath id={clip}>
          <circle cx="24" cy="24" r="22" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`} fill="currentColor">
        <rect width="48" height="48" opacity={0.25} />
        <path d={BANDS[0]} opacity={0.5} />
        <path d={BANDS[1]} opacity={0.75} />
        <path d={BANDS[2]} />
      </g>
    </svg>
  );
}
