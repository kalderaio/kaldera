import { useId, useState } from "react";
import { useSearchParams } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { WhoHasAccess } from "@openkaldera/registry";
import { PLATFORM_NAME, useMe } from "@openkaldera/sdk";
import { Container, PageHeader, Tabs } from "@openkaldera/ui";
import { PrincipalBindings } from "./bindings";
import { accessMessages } from "./messages";
import { buildResource, normalisePrincipal, pickResource, type PickedResource } from "./model";
import { PrincipalField, ResourcePicker } from "./pickers";

type By = "resource" | "principal";

/** Bindings by resource (who has access to it) and by person or group (what they hold). */
export function BindingsPage() {
  const t = useT(accessMessages);
  const panel = useId();
  const [params, setParams] = useSearchParams();
  const by: By = params.get("principal") !== null || params.get("by") === "principal" ? "principal" : "resource";
  const setBy = (b: By) => setParams(b === "principal" ? { by: "principal" } : {}, { replace: true });
  return (
    <>
      <PageHeader title={t("bindingsTitle")} description={t("bindingsDescription")} />
      <Tabs
        label={t("bindingsTitle")}
        panelId={panel}
        value={by}
        onChange={setBy}
        tabs={[
          { id: "resource", label: t("byResource") },
          { id: "principal", label: t("byPrincipal") },
        ]}
      />
      <div id={panel} role="tabpanel" className="mt-6">
        {by === "resource" ? <ByResource initial={params.get("resource") ?? PLATFORM_NAME} /> : <ByPrincipal initial={params.get("principal") ?? ""} />}
      </div>
    </>
  );
}

function ByResource({ initial }: { initial: string }) {
  const t = useT(accessMessages);
  const [picked, setPicked] = useState<PickedResource>(() => pickResource(initial) ?? { type: "platform", ids: {} });
  const result = buildResource(picked);
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Container title={t("pickResource")}>
        <ResourcePicker value={picked} onChange={setPicked} />
      </Container>
      {"name" in result ? <WhoHasAccess key={result.name} resource={result.name} /> : <Container title={t("whoTitleShort")}><p className="text-sm text-fg-muted">{t("pickResourceFirst")}</p></Container>}
    </div>
  );
}

function ByPrincipal({ initial }: { initial: string }) {
  const t = useT(accessMessages);
  const me = useMe();
  const [text, setText] = useState(initial);
  const principal = normalisePrincipal(text) ?? (text.trim() === "" ? me.data?.principal : undefined);
  return (
    <div className="flex flex-col gap-6">
      <Container title={t("pickPrincipal")}>
        <div className="max-w-md">
          <PrincipalField label={t("principal")} hint={t("principalHintSelf")} value={text} onChange={setText} error={text.trim() && !normalisePrincipal(text) ? t("principalInvalid") : null} />
        </div>
      </Container>
      {principal && <PrincipalBindings key={principal} principal={principal} />}
    </div>
  );
}
