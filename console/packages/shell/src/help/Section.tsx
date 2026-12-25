import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function Section({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-5 py-4">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg">
        <Icon aria-hidden className="size-4 text-fg-muted" />
        {title}
      </h3>
      {children}
    </section>
  );
}
