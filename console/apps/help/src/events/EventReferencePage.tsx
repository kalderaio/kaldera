/** The volcanic event reference: every type as a tile with its schematic signal, in the catalogue's order. */
import { useT } from "@openkaldera/app-sdk";
import { PageHeader } from "@openkaldera/ui";
import { helpMessages } from "../messages";
import { TypeCard } from "./TypeCard";
import { useCatalogTypes } from "./useCatalogTypes";

export function EventReferencePage() {
  const t = useT(helpMessages);
  const { types, live } = useCatalogTypes();
  return (
    <>
      <PageHeader title={t("eventsTitle")} description={t("eventsLead")} />
      {live.isSuccess && <p className="-mt-4 mb-4 text-xs text-fg-muted">{t("eventsLive")}</p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {types.map((x) => (
          <TypeCard key={x.code} type={x} />
        ))}
      </div>
    </>
  );
}
