import { useState, type FormEvent } from "react";
import { catalogMessages } from "./messages";
import { Link } from "react-router";
import { categoryLabel, useRich, useShell, useT, type AppSummary } from "@openkaldera/app-sdk";
import { Alert, Badge, Button, Container, DataTable, FormField, Header, Input, Modal, SpaceBetween } from "@openkaldera/ui";

/** Every app in this console, built-in and installed, and the place to install or remove third-party apps. */
const code = (c: React.ReactNode[]) => <code className="font-mono text-xs">{c}</code>;

export function CatalogPage() {
  const t = useT(catalogMessages);
  const rich = useRich(catalogMessages);
  const { catalog, notify, navigate } = useShell();
  const [selected, setSelected] = useState<AppSummary[]>([]);
  const [installOpen, setInstallOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const target = selected[0];

  const remove = async () => {
    if (!target || target.kind !== "external") return;
    setRemoving(true);
    try {
      await catalog.uninstall(target.id);
      notify({ type: "success", header: t("removed", { name: target.name }) });
      setSelected([]);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <SpaceBetween size="l">
      <Header
        variant="h1"
        description={t("builtInAppsShip")}
        actions={
          <>
            <Button disabled={!target || target.kind !== "external"} loading={removing} onClick={remove}>
              {t("remove")}
            </Button>
            <Button variant="primary" onClick={() => setInstallOpen(true)}>
              {t("installApp")}
            </Button>
          </>
        }
      >
        {t("appCatalog")}
      </Header>

      <DataTable
        label={t("apps")}
        title={t("apps")}
        items={catalog.apps}
        trackBy={(a) => a.id}
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder={t("findAppsByName")}
        filterValue={(a) => `${a.name} ${a.id} ${categoryLabel(a.category)} ${a.description}`}
        defaultSort={{ columnId: "name", descending: false }}
        columns={[
          {
            id: "name",
            header: t("colName"),
            sortValue: (a) => a.name,
            cell: (a) => (
              <div className="min-w-0 max-w-[22rem] xl:max-w-md">
                <Link to={a.basePath} className="font-semibold text-link hover:underline">
                  {a.name}
                </Link>
                <div className="truncate text-xs text-fg-muted" title={a.description}>
                  {a.description}
                </div>
              </div>
            ),
          },
          { id: "kind", header: t("colType"), sortValue: (a) => a.kind, cell: (a) => <Badge tone={a.kind === "builtin" ? "neutral" : "info"}>{a.kind === "builtin" ? t("builtIn") : t("installed")}</Badge> },
          { id: "category", header: t("colLayer"), sortValue: (a) => categoryLabel(a.category), cell: (a) => categoryLabel(a.category) },
          { id: "version", header: t("colVersion"), cell: (a) => <span className="font-mono text-xs">{a.version}</span> },
          {
            id: "scopes",
            header: t("colNeeds"),
            cell: (a) =>
              a.permissions.length === 0 ? (
                <span className="text-fg-subtle">—</span>
              ) : (
                <span className="flex items-center gap-1 whitespace-nowrap" title={a.permissions.join("\n")}>
                  <code className="rounded border border-line bg-surface-2 px-1 font-mono text-xs">{a.permissions[0]}</code>
                  {a.permissions.length > 1 && (
                    <span className="rounded border border-line px-1 text-xs text-fg-muted" aria-label={t("morePermissions", { count: a.permissions.length - 1 })}>
                      +{a.permissions.length - 1}
                    </span>
                  )}
                </span>
              ),
          },
        ]}
      />

      <Container title={t("buildAnApp")} description={t("twoWaysToPut")}>
        <div className="grid gap-6 md:grid-cols-2">
          <div className="text-sm">
            <h3 className="type-subheading text-fg">{t("builtInAppPlatform")}</h3>
            <p className="mt-1 text-fg-muted">
              {rich("builtInHowTo", { code })}
            </p>
          </div>
          <div className="text-sm">
            <h3 className="type-subheading text-fg">{t("installedAppAnyDeveloper")}</h3>
            <p className="mt-1 text-fg-muted">
              {rich("installedHowTo", { code })}
            </p>
          </div>
        </div>
      </Container>

      <InstallModal
        open={installOpen}
        onClose={() => setInstallOpen(false)}
        onInstalled={(app) => {
          setInstallOpen(false);
          notify({ type: "success", header: t("installedNotice", { name: app.name, version: app.version }), content: t("availableUnder", { path: app.basePath }) });
          navigate(app.basePath);
        }}
      />
    </SpaceBetween>
  );
}

function InstallModal({ open, onClose, onInstalled }: { open: boolean; onClose: () => void; onInstalled: (a: AppSummary) => void }) {
  const t = useT(catalogMessages);
  const { catalog } = useShell();
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onInstalled(await catalog.installFromUrl(url.trim()));
      setUrl("");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("installFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("installAnApp")}
      description={t("theConsoleFetchesThe")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={url.trim() === ""} onClick={() => submit()}>
            {t("install")}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <FormField
          label={t("manifestUrl")}
          constraintText={t("manifestConstraint")}
          errorText={error}
          stretch
        >
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t("manifestPlaceholder")} invalid={!!error} />
        </FormField>
        <Alert type="info">
          {t("installedAppsRunIn")}
        </Alert>
      </form>
    </Modal>
  );
}
