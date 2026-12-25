import { createContext, useContext } from "react";
import { Link } from "react-router";
import { LockKeyhole } from "lucide-react";
import { useT } from "@openkaldera/i18n";
import type { ConsoleSupport } from "./help";
import { shellMessages } from "./messages";
import type { AppRegistry } from "./registry";

/** The apps the signed-in person may open, for the pages the frame renders (the home page). */
export const GrantedRegistry = createContext<AppRegistry | null>(null);

export function useGrantedRegistry(fallback: AppRegistry): AppRegistry {
  return useContext(GrantedRegistry) ?? fallback;
}

/** Shown instead of an app the person was not granted: what happened, whom to ask, and a way home. */
export function NoAccess({ app, support }: { app: string; support?: ConsoleSupport }) {
  const t = useT(shellMessages);
  const contact = support && (support.name || support.email || support.phone || support.url) ? support : null;
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-3 px-6 py-16 text-center" data-no-access="">
      <LockKeyhole aria-hidden className="size-10 text-fg-subtle" />
      <h1 className="type-title text-fg">{t("noAccessTitle")}</h1>
      <p className="text-sm text-fg-muted">{t("noAccessBody", { app })}</p>
      {contact ? (
        <div className="w-full rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm">
          <h2 className="font-semibold text-fg">{t("noAccessAsk")}</h2>
          <ul className="mt-1 flex flex-col items-center gap-0.5">
            {contact.name && <li className="text-fg">{contact.name}</li>}
            {contact.email && (
              <li>
                <a href={`mailto:${contact.email}`} className="text-link underline">{contact.email}</a>
              </li>
            )}
            {contact.phone && (
              <li>
                <a href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`} className="text-link underline">{contact.phone}</a>
              </li>
            )}
            {contact.url && /^https?:/i.test(contact.url) && (
              <li>
                <a href={contact.url} target="_blank" rel="noopener noreferrer" className="text-link underline">{contact.url}</a>
              </li>
            )}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">{t("noAccessAskAdmin")}</p>
      )}
      <Link to="/" className="mt-2 text-sm font-semibold text-link hover:underline">
        {t("goHome")}
      </Link>
    </div>
  );
}
