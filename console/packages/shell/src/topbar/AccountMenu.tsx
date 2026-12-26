import { useState } from "react";
import { clsx } from "clsx";
import { ChevronDown, LogOut, ShieldCheck, SlidersHorizontal, UserRound } from "lucide-react";
import { Link } from "react-router";
import { useT } from "@openkaldera/i18n";
import { Avatar, useMe, usePlatformPermissions } from "@openkaldera/sdk";
import { shellMessages } from "../messages";
import { chromeButton, menuItem, menuPanel, useDismiss, useMenuKeys } from "./menu";

/** The signed-in person, as an avatar: who they are (inside the menu), their profile, preferences and access, signing out. */
export function AccountMenu({ onPreferences, onSignOut }: { onPreferences: () => void; onSignOut: () => void }) {
  const t = useT(shellMessages);
  const me = useMe();
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const { menu, onKeyDown } = useMenuKeys(open);
  const email = me.data?.subject ?? t("tokenSession");
  const isEmail = email.includes("@");
  return (
    <div className="relative ms-1" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={t("accountMenu", { email })} className={chromeButton}>
        {/* An avatar only: the address is shown inside the menu, not on screen all the time (screen shares, people nearby). */}
        <Avatar email={me.data ? email : undefined} version={me.data?.avatar_version} size={28} />
        <ChevronDown aria-hidden className="size-3.5 text-chrome-muted max-sm:hidden" />
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={t("accountMenu", { email })} onKeyDown={onKeyDown} className={clsx(menuPanel, "max-h-[calc(100dvh-3.5rem)] w-72 overflow-y-auto overscroll-contain")}>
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
          <div className="pt-1.5">
            {isEmail && (
              <Link to="/access/profile" onClick={() => setOpen(false)} role="menuitem" tabIndex={-1} className={menuItem}>
                <UserRound aria-hidden className="size-4" />
                {t("yourProfile")}
              </Link>
            )}
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setOpen(false);
                // The dialog gives focus back to what had it, and this item is gone by then.
                ref.current?.querySelector<HTMLElement>("button[aria-haspopup]")?.focus();
                onPreferences();
              }}
              className={menuItem}
            >
              <SlidersHorizontal aria-hidden className="size-4" />
              {t("preferences")}
            </button>
            <Link to="/access" onClick={() => setOpen(false)} role="menuitem" tabIndex={-1} className={menuItem}>
              <ShieldCheck aria-hidden className="size-4" />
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
