/** On an event's page: which catalogue it is in, where it came from, and proposing it to main. */
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { GitBranch, Send } from "lucide-react";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, Field, Textarea } from "@openkaldera/ui";
import { MAIN, useProposeEvent, type Catalogue, type CatalogueRights } from "../api/catalogues";
import type { CatalogEvent } from "../api";
import { pickerMessages } from "../messages";
import { useAppBase } from "./useCurrentCatalogue";
import { catalogueName, KindBadge, RightsBadge } from "./CatalogueSwitcher";

export function eventHref(base: string, catalogue: string, id: string): string {
  return `${base}/events/${encodeURIComponent(id)}${catalogue === MAIN ? "" : `?catalogue=${encodeURIComponent(catalogue)}`}`;
}

/** The provenance line: a copy names its source, an event proposed to main names the catalogue it came from. */
export function provenance(e: Pick<CatalogEvent, "catalogue" | "derived_from">): { kind: "copied" | "proposed"; catalogue: string; event: string; version: number } | null {
  if (!e.derived_from) return null;
  return { kind: e.catalogue === MAIN ? "proposed" : "copied", ...e.derived_from };
}

export function EventCatalogue({ e, catalogue, rights, names }: { e: CatalogEvent; catalogue: Catalogue | null; rights: CatalogueRights; names: Map<string, string> }) {
  const t = useT(pickerMessages);
  const base = useAppBase();
  const p = provenance(e);
  if (e.catalogue === MAIN && !p) return null;
  const nameOf = (id: string) => (id === MAIN ? t("officialName") : (names.get(id) ?? id));
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
      {e.catalogue !== MAIN && (
        <>
          <span className="font-medium text-fg">{t("eventInCatalogue", { name: catalogue ? catalogueName(t, catalogue) : e.catalogue })}</span>
          {catalogue && <KindBadge kind={catalogue.kind} />}
          <RightsBadge rights={rights} />
        </>
      )}
      {p && (
        <span className="inline-flex flex-wrap items-center gap-1.5 text-fg-muted">
          <GitBranch aria-hidden className="size-4" />
          {t(p.kind === "proposed" ? "proposedFrom" : "copiedFrom", { catalogue: nameOf(p.catalogue) })}
          <Link to={eventHref(base, p.catalogue, p.event)} className="font-medium text-link hover:underline">
            {t("openSource", { version: p.version })}
          </Link>
        </span>
      )}
    </div>
  );
}

export function ProposeButton({ e, disabledReason }: { e: CatalogEvent; disabledReason?: string }) {
  const t = useT(pickerMessages);
  const notify = useNotify();
  const navigate = useNavigate();
  const base = useAppBase();
  const propose = useProposeEvent();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} disabledReason={disabledReason}>
        <Send aria-hidden className="size-4" />
        {t("propose")}
      </Button>
      <ConfirmDialog
        open={open}
        tone="primary"
        title={t("proposeTitle")}
        description={t("proposeBody", { catalogue: e.catalogue })}
        confirmLabel={t("propose")}
        busy={propose.isPending}
        error={propose.error}
        onCancel={() => {
          propose.reset();
          setOpen(false);
        }}
        onConfirm={() =>
          propose.mutate(
            { id: e.id, note: note.trim() || undefined },
            {
              onSuccess: (created) => {
                setOpen(false);
                notify({ type: "success", header: t("proposed"), content: t("openProposed") });
                navigate(eventHref(base, MAIN, created.id));
              },
            },
          )
        }
      >
        <Field label={t("proposeNote")}>
          <Textarea value={note} maxLength={500} onChange={(ev) => setNote(ev.target.value)} />
        </Field>
      </ConfirmDialog>
    </>
  );
}
