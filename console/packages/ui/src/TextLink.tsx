import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Link } from "react-router";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";

const linkClass = "rounded-sm text-link underline-offset-2 hover:underline";

/**
 * A link styled as text. In-console paths use the router; an absolute http(s) address opens in a new tab without
 * giving that page a handle on this one (noopener) or the console's address (noreferrer), and says so.
 */
export function TextLink({ to, children }: { to: string; children: ReactNode }) {
  if (/^https?:\/\//i.test(to)) {
    return (
      <a href={to} target="_blank" rel="noopener noreferrer" className={linkClass}>
        {children}
        <ExternalLink aria-hidden className="ms-1 inline size-3.5 align-[-2px]" />
        <span className="sr-only">{format(uiMessages, "opensInNewTab")}</span>
      </a>
    );
  }
  return (
    <Link to={to} className={linkClass}>
      {children}
    </Link>
  );
}
