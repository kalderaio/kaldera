import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/** One group of settings: an icon, a title and why it matters on the left; the fields on the right. */
export function SettingsSection({ icon: Icon, title, hint, children, aside }: { icon: LucideIcon; title: string; hint: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="grid gap-4 border-b border-line py-6 first:pt-0 last:border-b-0 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
      <div>
        <h2 className="flex items-center gap-2 type-subheading text-fg">
          <Icon aria-hidden className="size-4 text-fg-muted" />
          {title}
        </h2>
        <p className="mt-1 text-sm text-fg-muted">{hint}</p>
        {aside && <div className="mt-3">{aside}</div>}
      </div>
      <div className="grid max-w-2xl gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}
