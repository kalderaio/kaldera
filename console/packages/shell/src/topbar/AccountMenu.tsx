import { useState } from "react";
import { clsx } from "clsx";
import { Check, ChevronDown, Languages, LogOut, Monitor, Moon, ShieldCheck, Sun, UserRound } from "lucide-react";
import { Link } from "react-router";
import { LOCALES, setLocale, useLocale, useT } from "@openkaldera/i18n";
import { Avatar, useMe, usePlatformPermissions } from "@openkaldera/sdk";
import type { Theme } from "@openkaldera/ui";
import { shellMessages } from "../messages";
import { chromeButton, menuItem, menuPanel, useDismiss, useMenuKeys } from "./menu";

/** The signed-in person, as an avatar: who they are (inside the menu), theme, language, their access, signing out. */
export function AccountMenu({ theme, onTheme, onSignOut }: { theme: Theme; onTheme: (t: Theme) => void; onSignOut: () => void }) {
  const t = useT(shellMessages);
  const locale = useLocale();
  const me = useMe();
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const { menu, onKeyDown } = useMenuKeys(open);
  const email = me.data?.subject ?? t("tokenSession");
  const isEmail = email.includes("@");
  const themes = [
    { value: "light", label: t("themeLight"), icon: Sun },
    { value: "system", label: t("themeSystem"), icon: Monitor },
    { value: "dark", label: t("themeDark"), icon: Moon },
  ] as const;
  return (
    <div className="relative ms-1" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={t("accountMenu", { email })} className={chromeButton}>
        {/* An avatar only: the address is shown inside the menu, not on screen all the time (screen shares, people nearby). */}
        <Avatar email={me.data ? email : undefined} version={me.data?.avatar_version} size={28} />
        <ChevronDown aria-hidden className="size-3.5 text-chrome-muted max-sm:hidden" />
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={t("accountMenu", { email })} onKeyDown={onKeyDown} className={clsx(menuPanel, "w-72")}>
          <div className="border-b border-line px-2.5 pb-3 pt-2">
            <div className="text-xs text-fg-muted">{t("signedInAs")}</div>
            <div className="mt-1.5 flex items-center gap-2.5">
              <Avatar email={me.data ? email : undefined} version={me.data?.avatar_version} size={36} />
              <div className="min-w-0">
                {me.data?.display_name && <div className="truncate text-sm font-medium">{me.data.display_name}</div>}
                <div className={clsx("truncate", me.data?.display_name ? "text-xs text-fg-muted" : "text-sm font-medium")}>{email}</div>
              </div>
            </div>
            {me.data && <AccountRole token={!isEmail} />}
          </div>
          <div role="group" aria-label={t("colourTheme")}>
            <div aria-hidden className="px-2.5 pb-1 pt-2 text-xs font-bold text-fg-muted">{t("appearance")}</div>
            <div className="grid grid-cols-3 gap-1 px-1.5 pb-2">
              {themes.map((o) => (
                <button
                  key={o.value}
                  role="menuitemradio"
                  tabIndex={-1}
                  aria-checked={theme === o.value}
                  onClick={() => onTheme(o.value)}
                  className={clsx("flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-accent", theme === o.value ? "bg-surface-2 font-semibold text-fg" : "text-fg-muted hover:bg-surface-2")}
                >
                  <o.icon aria-hidden className="size-3.5" />
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <div role="group" aria-label={t("language")} className="border-t border-line pt-1">
            <div aria-hidden className="flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-xs font-bold text-fg-muted">
              <Languages className="size-3.5" />
              {t("language")}
            </div>
            {LOCALES.map((l) => (
              <button key={l.code} role="menuitemradio" tabIndex={-1} aria-checked={locale === l.code} lang={l.code} onClick={() => setLocale(l.code)} className={clsx(menuItem, "justify-between")}>
                {l.label}
                {locale === l.code && <Check aria-hidden className="size-4 text-accent" />}
              </button>
            ))}
          </div>
          <div className="mt-1 border-t border-line pt-1">
            {isEmail && (
              <Link to="/access/profile" onClick={() => setOpen(false)} role="menuitem" tabIndex={-1} className={menuItem}>
                <UserRound aria-hidden className="size-4" />
                {t("yourProfile")}
              </Link>
            )}
            <Link to="/access" onClick={() => setOpen(false)} role="menuitem" tabIndex={-1} className={menuItem}>
              <ShieldCheck aria-hidden className="size-4 text-fg-muted" />
              {t("yourAccess")}
            </Link>
            <button role="menuitem" tabIndex={-1} onClick={onSignOut} className={clsx(menuItem, "text-bad hover:bg-bad-soft")}>
              <LogOut aria-hidden className="size-4" />
              {t("signOut")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** "Administrator" for an owner of the platform, asked of IAM only while the menu is open. */
function AccountRole({ token }: { token: boolean }) {
  const t = useT(shellMessages);
  const perms = usePlatformPermissions(["iam.settings.update"]);
  if (!perms.can("iam.settings.update") && !token) return null;
  return (
    <div className="mt-1 text-xs text-fg-muted">
      {perms.can("iam.settings.update") ? t("administrator") : t("tokenSession")}
      {token && perms.can("iam.settings.update") && t("tokenSessionSuffix")}
    </div>
  );
}
