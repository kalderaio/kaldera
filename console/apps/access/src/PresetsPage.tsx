import { useState } from "react";
import { Layers } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions, usePresets } from "@openkaldera/sdk";
import { Button, Card, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { ApplyPresetDialog, PresetBindings } from "./bindings";
import { accessMessages } from "./messages";

/** The common sets of bindings, each applied to a person or group in one request. */
export function PresetsPage() {
  const t = useT(accessMessages);
  const presets = usePresets();
  const perms = usePlatformPermissions(["iam.bindings.set"]);
  const [applying, setApplying] = useState<string | null>(null);
  return (
    <>
      <PageHeader title={t("presetsTitle")} description={t("presetsDescription")} />
      {presets.isPending ? (
        <Loading label={t("presetsTitle")} />
      ) : presets.isError ? (
        <ErrorState error={presets.error} onRetry={() => presets.refetch()} />
      ) : presets.data.length === 0 ? (
        <EmptyState icon={Layers} title={t("noPresets")} description={t("noPresetsBody")} />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {presets.data.map((p) => (
            <li key={p.id}>
              <Card className="flex h-full flex-col gap-3 p-4">
                <div>
                  <h2 className="type-subheading text-fg">{p.display_name || p.id}</h2>
                  {p.description && <p className="mt-0.5 text-xs text-fg-muted">{p.description}</p>}
                </div>
                <PresetBindings preset={p} />
                <div className="mt-auto flex justify-end">
                  <Button size="sm" onClick={() => setApplying(p.id)} disabledReason={perms.reason("iam.bindings.set")} aria-label={t("applyPresetNamed", { preset: p.display_name || p.id })}>
                    {t("applyPreset")}
                  </Button>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {applying && <ApplyPresetDialog preset={applying} onClose={() => setApplying(null)} />}
    </>
  );
}
