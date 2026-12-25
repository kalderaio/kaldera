import { Link } from "react-router";
import { ArrowLeft } from "lucide-react";

/** A quiet link back to the section a page belongs to. */
export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} relative="path" className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-link hover:underline">
      <ArrowLeft aria-hidden className="size-4" />
      {label}
    </Link>
  );
}
