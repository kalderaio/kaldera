import { useState } from "react";
import { PackageCheck, Plus, X } from "lucide-react";
import { Button, Container, EmptyState, IconButton, Input } from "@openkaldera/ui";
import { usePatchPlan } from "../api/client";
import type { Equipment as Item, Plan } from "../api/schemas";
import { Meter } from "../shared/bits";
import { usePT } from "../shared/text";

/** The packing list: what goes to the field, ticked off as it is packed. */
export function Equipment({ plan, canEdit }: { plan: Plan; canEdit: boolean }) {
  const t = usePT();
  const patch = usePatchPlan();
  const [item, setItem] = useState("");
  const [qty, setQty] = useState("1");
  const packed = plan.equipment.filter((e) => e.packed).length;
  const save = (equipment: Item[]) => patch.mutate({ id: plan.id, patch: { equipment } });
  return (
    <Container
      title={t("equipment")}
      description={plan.equipment.length ? t("packedCount", { packed, total: plan.equipment.length }) : undefined}
      actions={plan.equipment.length > 0 ? <span className="w-32"><Meter value={packed / plan.equipment.length} label={t("equipment")} /></span> : undefined}
    >
      {plan.equipment.length === 0 && !canEdit && <EmptyState icon={PackageCheck} title={t("noEquipmentTitle")} description={t("noEquipmentBody")} />}
      {plan.equipment.length > 0 && (
        <ul className="mb-4 grid gap-1 sm:grid-cols-2">
          {plan.equipment.map((e) => (
            <li key={e.id} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-surface-2/60">
              <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-accent" checked={e.packed} disabled={!canEdit} onChange={(ev) => save(plan.equipment.map((x) => (x.id === e.id ? { ...x, packed: ev.target.checked } : x)))} />
                <span className={e.packed ? "text-fg-muted" : "text-fg"}>{e.item}</span>
                <span className="text-xs tabular-nums text-fg-subtle">{t("quantity", { count: e.quantity })}</span>
              </label>
              {canEdit && <IconButton variant="ghost" size="sm" icon={X} label={t("removeItem", { item: e.item })} onClick={() => save(plan.equipment.filter((x) => x.id !== e.id))} />}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            const n = Number(qty);
            if (!item.trim() || !(n >= 1)) return;
            save([...plan.equipment, { id: "", item: item.trim(), quantity: Math.round(n), packed: false }]);
            setItem("");
            setQty("1");
          }}
        >
          <div className="min-w-40 flex-1">
            <Input aria-label={t("equipmentItem")} placeholder={t("equipmentItem")} value={item} onChange={(e) => setItem(e.target.value)} maxLength={200} />
          </div>
          <div className="w-20">
            <Input aria-label={t("equipmentQty")} type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </div>
          <Button type="submit" size="sm" disabled={!item.trim()}>
            <Plus aria-hidden className="size-4" />
            {t("add")}
          </Button>
        </form>
      )}
      {patch.isError && <p role="alert" className="mt-2 text-sm text-bad">{patch.error.message}</p>}
    </Container>
  );
}
