/** The event-type vocabulary: the palette, then each type in display order with how many events use it. */
import { useState } from "react";
import { Plus } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { Button, Card, CardHeader, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { useTypeMutations, useTypes, useTypeUsage, type EventType } from "../api/eventTypes";
import { settingsMessages } from "../messages";
import { ReadOnlyNote } from "../shared/ReadOnlyNote";
import { TypeChip } from "../shared/TypeChip";
import { TypeDrawer } from "./TypeDrawer";
import { TypeHistory } from "./TypeHistory";
import { TypeRow } from "./TypeRow";

export function EventTypesPage() {
  const t = useT(settingsMessages);
  const perms = usePlatformPermissions(["events.eventTypes.manage"]);
  const admin = perms.can("events.eventTypes.manage");
  const types = useTypes();
  const usage = useTypeUsage();
  const { reorder } = useTypeMutations();
  const [editing, setEditing] = useState<EventType | null | "new">(null);

  if (types.isPending) return <Loading label={t("loading")} />;
  if (types.isError) return <ErrorState error={types.error} onRetry={() => types.refetch()} />;
  const list = types.data;
  const counts = usage.data ?? {};
  const max = Math.max(0, ...Object.values(counts));
  const active = list.filter((x) => x.active).length;
  const events = Object.values(counts).reduce((a, b) => a + b, 0);
  const move = (i: number, d: -1 | 1) => {
    const codes = list.map((x) => x.code);
    [codes[i], codes[i + d]] = [codes[i + d]!, codes[i]!];
    reorder.mutate(codes);
  };
  const current = editing === "new" ? null : editing;

  return (
    <>
      <PageHeader
        title={t("typesTitle")}
        description={t("typesDescription")}
        actions={
          admin && (
            <Button variant="primary" onClick={() => setEditing("new")}>
              <Plus aria-hidden className="size-4" />
              {t("addType")}
            </Button>
          )
        }
      />
      {!admin && !perms.pending && <ReadOnlyNote />}

      {/* The palette as analysts see it, in order. */}
      <Card className="mb-4 p-4">
        <div className="flex flex-wrap gap-1.5">
          {list.map((x) => (
            <TypeChip key={x.code} code={x.code} color={x.color} title={x.name_en} muted={!x.active} size="md" />
          ))}
        </div>
        <p className="mt-3 text-xs text-fg-muted">{t("typesSummary", { active, inactive: list.length - active, events })}</p>
      </Card>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader title={t("typesTitle")} />
          <ol aria-label={t("typesTitle")} className="divide-y divide-line" aria-busy={reorder.isPending}>
            {list.map((x, i) => (
              <TypeRow
                key={x.code}
                type={x}
                count={counts[x.code] ?? 0}
                max={max}
                admin={admin}
                first={i === 0}
                last={i === list.length - 1}
                onMove={(d) => move(i, d)}
                onEdit={() => setEditing(x)}
              />
            ))}
          </ol>
        </Card>
        <div>
          <TypeHistory />
        </div>
      </div>

      <TypeDrawer open={editing !== null} type={current} usage={current ? (counts[current.code] ?? 0) : 0} onClose={() => setEditing(null)} />
    </>
  );
}
