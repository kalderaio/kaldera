import { useState } from "react";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import { readUserAgent, useEndUserSessions, usePlatformPermissions, useUserSessions, type UserSession } from "@openkaldera/sdk";
import { Badge, Button, ConfirmDialog, Container, ErrorState, Loading, Pager, Table, Td, Th, usePaged, When } from "@openkaldera/ui";
import { accessMessages } from "./messages";

const METHODS = ["password", "webauthn", "totp", "recovery"] as const;

/** Where a person is signed in, with the administrator's way to end one session or all. */
export function UserSessions({ email }: { email: string }) {
  const t = useT(accessMessages);
  const perms = usePlatformPermissions(["iam.sessions.list", "iam.sessions.end"]);
  const sessions = useUserSessions(email, perms.can("iam.sessions.list"));
  const end = useEndUserSessions(email);
  const [asked, setAsked] = useState<UserSession | "all" | null>(null);
  const [done, setDone] = useState("");
  const rows = sessions.data ?? [];
  const paged = usePaged(rows, "");
  if (!perms.can("iam.sessions.list")) return null;
  const browser = (s: UserSession) => {
    const a = readUserAgent(s.user_agent);
    return a.browser && a.system ? t("sessionOn", a) : a.browser || a.system || t("sessionUnknown");
  };
  const own = asked === "all" ? rows.some((s) => s.current) : (asked?.current ?? false);
  const close = () => {
    end.reset();
    setAsked(null);
  };
  return (
    <div className="mt-6">
      <Container
        title={t("sessionsTitle")}
        description={t("sessionsDescription")}
        flush
        actions={
          rows.length > 0 ? (
            <Button size="sm" variant="danger" disabledReason={perms.reason("iam.sessions.end")} onClick={() => setAsked("all")}>
              {t("endAllSessions")}
            </Button>
          ) : undefined
        }
      >
        {sessions.isPending ? (
          <Loading label={t("sessionsTitle")} />
        ) : sessions.isError ? (
          <ErrorState error={sessions.error} onRetry={() => sessions.refetch()} />
        ) : rows.length === 0 ? (
          <p className="p-5 text-sm text-fg-muted">{t("sessionsNone")}</p>
        ) : (
          <>
            <Table label={t("sessionsTitle")}>
              <thead>
                <tr>
                  <Th>{t("sessionWhere")}</Th>
                  <Th>{t("sessionAddress")}</Th>
                  <Th>{t("sessionStarted")}</Th>
                  <Th>{t("sessionUsed")}</Th>
                  <Th>{t("sessionEnds")}</Th>
                  <Th>
                    <span className="sr-only">{t("colActions")}</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {paged.rows.map((s) => {
                  const how = METHODS.find((m) => m === s.method);
                  return (
                    <tr key={s.id}>
                      <Td>
                        <span className="flex flex-wrap items-center gap-2" title={s.user_agent || undefined}>
                          {browser(s)}
                          {s.current && <Badge tone="info">{t("sessionThis")}</Badge>}
                        </span>
                      </Td>
                      <Td mono>{s.ip || "—"}</Td>
                      <Td>
                        <When at={s.created_at} />
                        {how && <span className="block text-xs text-fg-muted">{t(`sessionBy_${how}`)}</span>}
                      </Td>
                      <Td>
                        <When at={s.last_seen_at} />
                      </Td>
                      <Td className="whitespace-nowrap">{formatDateTime(s.expires_at)}</Td>
                      <Td>
                        <Button
                          size="sm"
                          variant="danger"
                          disabledReason={perms.reason("iam.sessions.end")}
                          aria-label={t("endSessionLabel", { browser: browser(s), address: s.ip || "—" })}
                          onClick={() => setAsked(s)}
                        >
                          {t("endSession")}
                        </Button>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <Pager {...paged.pager} noun={t("sessionsNoun")} />
          </>
        )}
        <p role="status" className={done ? "px-5 py-3 text-sm text-ok" : "sr-only"}>
          {done}
        </p>
      </Container>
      <ConfirmDialog
        open={asked !== null}
        title={asked === "all" ? t("endAllTitle", { user: email }) : t("endSessionTitle", { user: email })}
        description={own ? `${t("endOwnSession")} ${t("endSessionBody")}` : t("endSessionBody")}
        confirmLabel={asked === "all" ? t("endAllSessions") : t("endSession")}
        busy={end.isPending}
        error={end.error ?? undefined}
        onConfirm={() => {
          if (!asked) return;
          end.mutate(asked === "all" ? undefined : asked.id, {
            onSuccess: () => {
              setDone(asked === "all" ? t("endedAll", { user: email }) : t("endedOne"));
              setAsked(null);
            },
          });
        }}
        onCancel={close}
      />
    </div>
  );
}
