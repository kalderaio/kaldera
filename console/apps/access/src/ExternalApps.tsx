import { useMemo, useState, type ChangeEvent } from "react";
import { clsx } from "clsx";
import { Plus, Puzzle } from "lucide-react";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import {
  ApiError,
  usePlatformPermissions,
  useExternalApps,
  useRegisterApp,
  useRemoveApp,
  useSetAppEnabled,
  useUpdateApp,
  type IamApp,
} from "@openkaldera/sdk";
import { describeResource } from "@openkaldera/registry";
import { Alert, Badge, Button, ConfirmDialog, Container, Dialog, EmptyState, ErrorState, Field, KeyValuePairs, Loading, Textarea } from "@openkaldera/ui";
import { approvable, permissionDiff, readManifest, reviewPermissions, type ManifestDraft, type ReviewedPermission } from "./appManifest";
import { accessMessages } from "./messages";
import { usePermissionText } from "./permissionText";

type Review = { kind: "register" } | { kind: "update"; app: IamApp };

const appLabel = (a: IamApp) => (typeof a.manifest?.name === "string" && a.manifest.name) || a.id;

/** The external apps registered in IAM: register, review a new version, enable or disable, remove. */
export function ExternalAppsPanel({ selected, onSelect }: { selected: string | undefined; onSelect: (id: string) => void }) {
  const t = useT(accessMessages);
  const perms = usePlatformPermissions(["iam.apps.manage"]);
  const apps = useExternalApps();
  const [review, setReview] = useState<Review | null>(null);
  const [toggling, setToggling] = useState<IamApp | null>(null);
  const [removing, setRemoving] = useState<IamApp | null>(null);
  const toggle = useSetAppEnabled();
  const remove = useRemoveApp();
  const reason = perms.reason("iam.apps.manage");
  const canManage = perms.can("iam.apps.manage");

  return (
    <Container
      title={t("extTitle")}
      description={t("extDescription")}
      actions={
        <Button variant="primary" size="sm" onClick={() => setReview({ kind: "register" })} disabled={!!reason} disabledReason={reason}>
          <Plus aria-hidden className="size-4" />
          {t("extRegister")}
        </Button>
      }
      flush
    >
      {apps.isPending ? (
        <Loading label={t("extTitle")} />
      ) : apps.isError ? (
        <ErrorState error={apps.error} onRetry={() => apps.refetch()} />
      ) : apps.data.length === 0 ? (
        <EmptyState icon={Puzzle} title={t("extNone")} description={t("extNoneBody")} />
      ) : (
        <ul className="divide-y divide-line">
          {apps.data.map((a) => (
            <li key={a.id} className={clsx("flex flex-col gap-3 px-5 py-4", selected === a.id && "bg-accent/5")}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-fg">
                    {appLabel(a)}
                    <Badge tone={a.enabled ? "ok" : "neutral"}>{a.enabled ? t("extEnabled") : t("extDisabled")}</Badge>
                  </p>
                  <p className="text-xs text-fg-muted">
                    <span className="font-mono">{a.id}</span> · {t("extVersion", { version: a.version })} · {t("extPermissionCount", { count: a.permissions.length })}
                  </p>
                  {a.approved_at && <p className="text-xs text-fg-muted">{t("extApproved", { who: describeResource(a.approved_by).id || a.approved_by, when: formatDateTime(a.approved_at, { dateStyle: "medium" }) })}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" aria-pressed={selected === a.id} onClick={() => onSelect(a.id)}>
                    {t("extWhoHasAccess")}
                  </Button>
                  {canManage && (
                    <>
                      <Button size="sm" onClick={() => setReview({ kind: "update", app: a })}>
                        {t("extNewVersion")}
                      </Button>
                      <Button size="sm" onClick={() => setToggling(a)}>
                        {a.enabled ? t("extDisable") : t("extEnable")}
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => setRemoving(a)}>
                        {t("extRemove")}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {review && <ReviewDialog review={review} onClose={() => setReview(null)} />}
      <ConfirmDialog
        open={toggling !== null}
        title={toggling?.enabled ? t("extDisableTitle", { app: toggling ? appLabel(toggling) : "" }) : t("extEnableTitle", { app: toggling ? appLabel(toggling) : "" })}
        description={toggling?.enabled ? t("extDisableBody") : t("extEnableBody")}
        confirmLabel={toggling?.enabled ? t("extDisable") : t("extEnable")}
        cancelLabel={t("cancel")}
        tone={toggling?.enabled ? "destructive" : "primary"}
        busy={toggle.isPending}
        error={toggle.error}
        onCancel={() => {
          setToggling(null);
          toggle.reset();
        }}
        onConfirm={() => toggling && toggle.mutate({ id: toggling.id, enabled: !toggling.enabled }, { onSuccess: () => setToggling(null) })}
      />
      <ConfirmDialog
        open={removing !== null}
        title={t("extRemoveTitle", { app: removing ? appLabel(removing) : "" })}
        description={t("extRemoveBody")}
        confirmLabel={t("extRemove")}
        cancelLabel={t("cancel")}
        tone="destructive"
        busy={remove.isPending}
        error={remove.error}
        onCancel={() => {
          setRemoving(null);
          remove.reset();
        }}
        onConfirm={() => removing && remove.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
      />
    </Container>
  );
}

/** Reviews a manifest before it is registered, or a new version of a registered app: the administrator approves
 * exactly the permissions it declares. */
function ReviewDialog({ review, onClose }: { review: Review; onClose: () => void }) {
  const t = useT(accessMessages);
  const register = useRegisterApp();
  const update = useUpdateApp();
  const save = review.kind === "register" ? register : update;
  const [source, setSource] = useState("");
  const read = useMemo(() => readManifest(source), [source]);
  const m = read.ok ? read.manifest : null;
  const reviewed = useMemo(() => reviewPermissions(m?.permissions ?? []), [m]);
  const before = review.kind === "update" ? review.app.permissions : [];
  const diff = review.kind === "update" && m ? permissionDiff(before, m.permissions) : null;
  const wrongApp = review.kind === "update" && m && m.id !== review.app.id;
  const sameVersion = review.kind === "update" && m && m.version === review.app.version;
  const problem = !read.ok && read.problem !== "empty" ? t(read.problem === "json" ? "extBadJson" : "extBadShape") : undefined;
  const blocked = !m || !approvable(reviewed) || !!wrongApp;

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) setSource(await f.text());
  };
  const submit = () => {
    if (!m || blocked) return;
    const body = { manifest: m.raw, approved_permissions: m.permissions };
    if (review.kind === "register") register.mutate(body, { onSuccess: onClose });
    else update.mutate({ id: review.app.id, ...body }, { onSuccess: onClose });
  };

  return (
    <Dialog
      open
      size="xl"
      onClose={onClose}
      title={review.kind === "register" ? t("extRegisterTitle") : t("extUpdateTitle", { app: appLabel(review.app) })}
      description={review.kind === "register" ? t("extRegisterDescription") : t("extUpdateDescription", { version: review.app.version })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" onClick={submit} loading={save.isPending} disabled={blocked} disabledReason={blocked && m ? t("extCannotApprove") : undefined}>
            {review.kind === "register" ? t("extApproveRegister", { count: m?.permissions.length ?? 0 }) : t("extApproveVersion", { version: m?.version ?? "" })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t("extManifest")} hint={t("extManifestHint")} error={problem}>
          <Textarea value={source} onChange={(e) => setSource(e.target.value)} rows={8} spellCheck={false} className="font-mono text-xs" />
        </Field>
        <label className="flex flex-col gap-1.5 text-sm text-fg-muted">
          {t("extUpload")}
          <input type="file" accept="application/json,.json" onChange={onFile} className="text-sm" />
        </label>
        {m && <ManifestSummary m={m} />}
        {wrongApp && <Alert type="error" header={t("extWrongApp", { id: m.id, app: review.kind === "update" ? review.app.id : "" })} />}
        {sameVersion && <Alert type="warning" header={t("extSameVersion")} />}
        {m && <PermissionReview reviewed={reviewed} added={diff?.added} />}
        {diff && diff.removed.length > 0 && <RemovedPermissions names={diff.removed} />}
        {save.error && (
          <Alert type="error" header={t("extSaveFailed")}>
            {save.error instanceof ApiError ? save.error.message : String(save.error)}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}

function ManifestSummary({ m }: { m: ManifestDraft }) {
  const t = useT(accessMessages);
  return (
    <KeyValuePairs
      columns={3}
      items={[
        { label: t("extName"), value: m.name },
        { label: t("extId"), value: <span className="font-mono">{m.id}</span> },
        { label: t("extVersionLabel"), value: m.version },
        { label: t("extPublisher"), value: m.publisher || "—" },
        { label: t("extEntry"), value: <span className="break-all font-mono text-xs">{m.entry || "—"}</span> },
        { label: t("extDescriptionLabel"), value: m.description || "—" },
      ]}
    />
  );
}

function PermissionReview({ reviewed, added }: { reviewed: ReviewedPermission[]; added?: string[] }) {
  const t = useT(accessMessages);
  const describe = usePermissionText();
  const bad = reviewed.filter((r) => !r.known || !r.delegable).length;
  return (
    <section aria-labelledby="ext-perms" className="flex flex-col gap-2">
      <h3 id="ext-perms" className="text-sm font-medium text-fg">
        {t("extDeclared", { count: reviewed.length })}
      </h3>
      {bad > 0 && <Alert type="error" header={t("extBlocked", { count: bad })}>{t("extBlockedBody")}</Alert>}
      {reviewed.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("extNoPermissions")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {reviewed.map((r) => (
            <li key={r.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <p className="text-sm text-fg">{describe(r.name) ?? r.name}</p>
                <p className="font-mono text-xs text-fg-muted">{r.name}</p>
              </div>
              <span className="flex gap-1.5">
                {added?.includes(r.name) && <Badge tone="warn">{t("extAdded")}</Badge>}
                {!r.known ? <Badge tone="bad">{t("extUnknown")}</Badge> : !r.delegable && <Badge tone="bad">{t("extReserved")}</Badge>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RemovedPermissions({ names }: { names: string[] }) {
  const t = useT(accessMessages);
  const describe = usePermissionText();
  return (
    <section aria-labelledby="ext-removed" className="flex flex-col gap-2">
      <h3 id="ext-removed" className="text-sm font-medium text-fg">
        {t("extRemoved", { count: names.length })}
      </h3>
      <ul className="flex flex-col gap-1">
        {names.map((n) => (
          <li key={n} className="text-sm text-fg-muted">
            <span className="line-through">{describe(n) ?? n}</span> <span className="font-mono text-xs">{n}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
