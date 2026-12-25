import { clsx } from "clsx";
import { useSearchParams } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { WhoHasAccess } from "@openkaldera/registry";
import { resourceName, useExternalApps } from "@openkaldera/sdk";
import { Container, PageHeader } from "@openkaldera/ui";
import { AppIconOf, useConsoleApps } from "./AppPicker";
import { ExternalAppsPanel } from "./ExternalApps";
import { accessMessages } from "./messages";

/** Who may open each app (app_user on the app, or on the platform for every app), and the external apps registered
 * at runtime. */
export function AppsAccessPage() {
  const t = useT(accessMessages);
  const apps = useConsoleApps();
  const external = useExternalApps();
  const [params, setParams] = useSearchParams();
  const ext = external.data?.find((a) => a.id === params.get("app"));
  const selected = ext
    ? { id: ext.id, name: (typeof ext.manifest?.name === "string" && ext.manifest.name) || ext.id }
    : (apps.find((a) => a.id === params.get("app")) ?? apps[0]);
  const pick = (id: string) => setParams({ app: id }, { replace: true });
  return (
    <>
      <PageHeader title={t("appsTitle")} description={t("appsDescription")} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Container title={t("appsPick")}>
            <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 xl:grid-cols-2">
              {apps.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    aria-pressed={selected?.id === a.id}
                    onClick={() => pick(a.id)}
                    className={clsx(
                      "flex min-h-9 w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-start text-sm focus-visible:outline-2 focus-visible:outline-accent",
                      selected?.id === a.id ? "border-accent/50 bg-accent/10 text-fg" : "border-line text-fg-muted hover:text-fg",
                    )}
                  >
                    <AppIconOf app={a} />
                    <span className="min-w-0 truncate">{a.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Container>
          <ExternalAppsPanel selected={ext?.id} onSelect={pick} />
        </div>
        {selected && <WhoHasAccess key={selected.id} resource={resourceName("app", selected.id)} label={selected.name} />}
      </div>
    </>
  );
}
