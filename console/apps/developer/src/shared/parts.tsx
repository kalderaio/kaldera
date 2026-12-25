import { useEffect, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { clsx } from "clsx";
import { ArrowLeft } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { useDeveloper, type Developer } from "../content/useContent";
import { messages } from "../messages";

const METHOD_TONE: Record<string, string> = {
  GET: "bg-info-soft text-info",
  POST: "bg-ok-soft text-ok",
  PUT: "bg-warn-soft text-warn",
  PATCH: "bg-warn-soft text-warn",
  DELETE: "bg-bad-soft text-bad",
};

export function MethodBadge({ method, className }: { method: string; className?: string }) {
  const m = method.toUpperCase();
  return (
    <span translate="no" className={clsx("inline-flex w-16 shrink-0 justify-center rounded-md px-1.5 py-0.5 font-mono text-xs font-bold tracking-wide", METHOD_TONE[m] ?? "bg-surface-2 text-fg-muted", className)}>
      {m}
    </span>
  );
}

export const METHOD_FILL: Record<string, string> = { GET: "bg-info", POST: "bg-ok", PUT: "bg-warn", PATCH: "bg-warn/70", DELETE: "bg-bad" };

/** Waits for the bundled content, then renders the page with it. */
export function WithContent({ children }: { children: (d: Developer) => ReactNode }) {
  const t = useT(messages);
  const q = useDeveloper();
  if (q.isPending)
    return (
      <div aria-busy="true">
        <Loading label={t("loadingContent")} />
      </div>
    );
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <>{children(q.data)}</>;
}

export function NotFound({ what, back, backLabel }: { what: string; back: string; backLabel: string }) {
  const t = useT(messages);
  return <EmptyState headingLevel={1} title={t("notFoundTitle")} description={t("notFoundBody", { what })} action={<BackLink to={back} label={backLabel} />} />;
}

export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className="mb-3 inline-flex items-center gap-1.5 rounded-sm text-sm text-fg-muted hover:text-fg">
      <ArrowLeft aria-hidden className="size-4" />
      {label}
    </Link>
  );
}

/** Scrolls to the heading the URL's #anchor names once the page has rendered it. */
export function useScrollToHash(ready: boolean) {
  const { hash, pathname } = useLocation();
  useEffect(() => {
    if (!ready) return;
    const id = decodeURIComponent(hash.slice(1));
    const el = id ? document.getElementById(`sec-${id}`) ?? document.getElementById(id) : null;
    if (el?.scrollIntoView) el.scrollIntoView({ block: "start" });
  }, [hash, pathname, ready]);
}

/** A small labelled value in a header strip. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="type-eyebrow">{label}</div>
      <div className="mt-0.5 text-sm text-fg">{children}</div>
    </div>
  );
}
