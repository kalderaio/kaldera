import { useState } from "react";
import { ShieldCheck, ShieldOff } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { mfaErrorText, mfaMessages, useResetUserMfa, usePlatformPermissions, type IamUser } from "@openkaldera/sdk";
import { Button, ConfirmDialog, Container } from "@openkaldera/ui";
import { accessMessages } from "./messages";

/** Whether a person has a second factor, as a shield and a word. */
export function MfaMark({ on }: { on: boolean }) {
  const t = useT(mfaMessages);
  const Icon = on ? ShieldCheck : ShieldOff;
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm ${on ? "text-ok" : "text-fg-muted"}`}>
      <Icon aria-hidden className="size-4" />
      {on ? t("mfaOn") : t("mfaOff")}
    </span>
  );
}

/** A person's two-step sign-in, and the platform owner's audited reset for when every factor is lost. */
export function UserMfa({ user }: { user: IamUser }) {
  const t = useT(accessMessages);
  const perms = usePlatformPermissions(["iam.users.mfaReset"]);
  const reset = useResetUserMfa();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <Container title={t("mfaTitle")}>
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex items-start gap-3">
          <MfaMark on={user.mfa_enrolled} />
        </div>
        <p className="text-fg-muted">{user.mfa_enrolled ? t("mfaEnrolled") : t("mfaNotEnrolled")}</p>
        {user.mfa_enrolled && (
          <>
            <p className="text-xs text-fg-muted">{t("resetMfaHint")}</p>
            <Button variant="danger" className="self-start" disabledReason={perms.reason("iam.users.mfaReset")} onClick={() => setOpen(true)}>
              {t("resetMfa")}
            </Button>
          </>
        )}
        <p role="status" className="text-sm text-ok">
          {done ? t("resetMfaDone", { user: user.email }) : ""}
        </p>
      </div>
      <ConfirmDialog
        open={open}
        title={t("resetMfaTitle", { user: user.email })}
        description={t("resetMfaBody")}
        confirmLabel={t("resetMfaConfirm")}
        busy={reset.isPending}
        error={reset.error ? mfaErrorText(reset.error) : undefined}
        onConfirm={() =>
          reset.mutate(user.email, {
            onSuccess: () => {
              setOpen(false);
              setDone(true);
            },
          })
        }
        onCancel={() => {
          reset.reset();
          setOpen(false);
        }}
      />
    </Container>
  );
}
