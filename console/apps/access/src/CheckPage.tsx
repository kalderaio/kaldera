import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { CircleCheck, CircleX } from "lucide-react";
import { PERMISSION_NAMES, useT } from "@openkaldera/app-sdk";
import { useAccessLabels } from "@openkaldera/registry";
import { checkAccess, usePlatformPermissions, type CheckResult } from "@openkaldera/sdk";
import { Button, Card, Container, ErrorState, Field, Input, PageHeader } from "@openkaldera/ui";
import { accessMessages } from "./messages";
import { buildResource, normalisePrincipal, validateCheck, type CheckErrors, type PickedResource } from "./model";
import { PrincipalField, ResourcePicker } from "./pickers";

/** "Can X do Y on Z?": asks IAM, which answers with the relation and object it checked. */
export function CheckPage() {
  const t = useT(accessMessages);
  const list = useId();
  const perms = usePlatformPermissions(["iam.checks.other"]);
  const [principal, setPrincipal] = useState("");
  const [permission, setPermission] = useState("");
  const [picked, setPicked] = useState<PickedResource>({ type: "platform", ids: {} });
  const [errors, setErrors] = useState<CheckErrors>({});
  const ask = useMutation({ mutationFn: checkAccess });
  const others = perms.can("iam.checks.other");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const resource = buildResource(picked);
    const found = validateCheck({ principal: others ? principal : "", permission, resource }, PERMISSION_NAMES);
    setErrors(found);
    if (Object.keys(found).length || !("name" in resource)) return;
    ask.mutate({ principal: others ? normalisePrincipal(principal) : undefined, permission: permission.trim(), resource: resource.name });
  };
  const errorText = (k: keyof CheckErrors) => {
    const e = errors[k];
    if (!e) return null;
    if (k === "principal") return t("principalInvalid");
    if (k === "permission") return e === "required" ? t("fieldRequired") : t("permissionUnknown");
    return t("resourceInvalid");
  };
  return (
    <>
      <PageHeader title={t("checkTitle")} description={t("checkDescription")} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Container title={t("checkQuestion")}>
          <form onSubmit={submit} noValidate className="flex flex-col gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              {others ? (
                <PrincipalField label={t("checkWho")} hint={t("principalHintSelf")} value={principal} onChange={setPrincipal} error={errorText("principal")} />
              ) : (
                <Field label={t("checkWho")} hint={perms.pending ? undefined : t("checkOnlySelf")}>
                  <Input value={t("checkYourself")} readOnly aria-readonly />
                </Field>
              )}
              <Field label={t("checkPermission")} hint={t("checkPermissionHint")} error={errorText("permission")}>
                <Input value={permission} onChange={(e) => setPermission(e.target.value)} list={`${list}-perms`} autoComplete="off" invalid={!!errors.permission} />
              </Field>
              <datalist id={`${list}-perms`}>
                {PERMISSION_NAMES.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </div>
            <ResourcePicker value={picked} onChange={setPicked} error={errorText("resource")} />
            <div className="flex justify-end">
              <Button type="submit" variant="primary" loading={ask.isPending}>
                {t("checkAsk")}
              </Button>
            </div>
          </form>
        </Container>
        <div aria-live="polite">
          {ask.isError ? <ErrorState error={ask.error} /> : ask.data ? <Answer r={ask.data} /> : <Card className="p-5 text-sm text-fg-muted">{t("checkEmpty")}</Card>}
        </div>
      </div>
    </>
  );
}

function Answer({ r }: { r: CheckResult }) {
  const t = useT(accessMessages);
  const l = useAccessLabels();
  const Icon = r.allowed ? CircleCheck : CircleX;
  return (
    <Card className={`flex flex-col gap-3 border-2 p-5 ${r.allowed ? "border-ok/50" : "border-bad/50"}`}>
      <div className="flex items-center gap-3">
        <Icon aria-hidden className={`size-8 shrink-0 ${r.allowed ? "text-ok" : "text-bad"}`} />
        <h2 className="type-heading text-fg">{r.allowed ? t("checkYes") : t("checkNo")}</h2>
      </div>
      <p className="text-sm text-fg">
        {t(r.allowed ? "checkSentenceYes" : "checkSentenceNo", { principal: r.principal || t("checkYourself"), permission: r.permission, resource: l.resource(r.resource) })}
      </p>
      {l.roleHint(r.relation) && <p className="text-sm text-fg-muted">{t("checkNeeds", { relation: l.role(r.relation), hint: l.roleHint(r.relation) })}</p>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-fg-muted">{t("checkRelation")}</dt>
        <dd className="font-mono text-fg">{r.relation || "—"}</dd>
        <dt className="text-fg-muted">{t("checkObject")}</dt>
        <dd className="break-all font-mono text-fg">{r.object || "—"}</dd>
        <dt className="text-fg-muted">{t("resource")}</dt>
        <dd className="break-all font-mono text-fg">{r.resource}</dd>
      </dl>
    </Card>
  );
}
