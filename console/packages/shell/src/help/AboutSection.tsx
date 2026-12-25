import { useEffect, useState } from "react";
import { LifeBuoy } from "lucide-react";
import type { Region } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/i18n";
import { Logo } from "@openkaldera/ui";
import { fetchConsoleVersion, isDevRelease, type ConsoleVersion } from "../consoleVersion";
import { helpMessages } from "./messages";
import { Section } from "./Section";

/** Who answers questions about this installation, from the console's configuration (all optional). */
export type ConsoleSupport = { name?: string; email?: string; phone?: string; url?: string };

function useConsoleVersion(): ConsoleVersion {
  const [v, setV] = useState<ConsoleVersion>({});
  useEffect(() => {
    let live = true;
    void fetchConsoleVersion().then((body) => live && body && setV(body));
    return () => {
      live = false;
    };
  }, []);
  return v;
}

/** The product and the release this installation runs, the region, and whom to ask. */
export function AboutSection({ region, support }: { region: Region; support?: ConsoleSupport }) {
  const t = useT(helpMessages);
  const served = useConsoleVersion();
  const version = isDevRelease(served.release) ? undefined : served.release;
  const commit = served.commit || undefined;
  const hasSupport = !!(support && (support.name || support.email || support.phone || support.url));
  return (
    <Section icon={LifeBuoy} title={t("about")}>
      <p className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg">
        <Logo size={20} decorative />
        {version ? t("productVersion", { version }) : t("productDev")}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {commit && (
          <>
            <dt className="text-fg-muted">{t("commit")}</dt>
            <dd className="font-mono" title={commit}>
              {commit.slice(0, 12)}
            </dd>
          </>
        )}
        <dt className="text-fg-muted">{t("region")}</dt>
        <dd>
          {region.name} <span className="font-mono text-fg-muted">({region.id})</span>
        </dd>
        <dt className="text-fg-muted">{t("support")}</dt>
        <dd>
          {hasSupport ? (
            <span className="flex flex-col">
              {support.name && <span>{support.name}</span>}
              {support.email && (
                <a href={`mailto:${support.email}`} className="text-link underline">
                  {support.email}
                </a>
              )}
              {support.phone && (
                <a href={`tel:${support.phone.replace(/[^+\d]/g, "")}`} className="text-link underline">
                  {support.phone}
                </a>
              )}
              {support.url && /^https?:/i.test(support.url) && (
                <a href={support.url} target="_blank" rel="noopener noreferrer" className="text-link underline">
                  {support.url}
                </a>
              )}
            </span>
          ) : (
            <span className="text-fg-muted">{t("noSupport")}</span>
          )}
        </dd>
      </dl>
    </Section>
  );
}
