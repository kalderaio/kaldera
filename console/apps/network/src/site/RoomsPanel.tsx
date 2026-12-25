import { useState } from "react";
import { Plus } from "lucide-react";
import { format, useT } from "@openkaldera/app-sdk";
import { Button, Container, EmptyState, FloorPlan, Status, type PlanAsset, type PlanRoom, type Tone } from "@openkaldera/ui";
import { isRetired, lifecycleLabel, registryMessages, RoomDialog, roomsOf, type NetworkDocument, type Site } from "@openkaldera/registry";
import { networkMessages } from "../messages";

const TONE: Record<string, Tone> = { installed: "ok", in_stock: "info", in_repair: "bad", decommissioned: "neutral" };

/** A building's rooms on its floor plan, with the equipment placed in each. Select a room to list its equipment. */
export function RoomsPanel({ doc, building, addReason }: { doc: NetworkDocument; building: Site; addReason: string | undefined }) {
  const t = useT(networkMessages);
  const rooms = roomsOf(doc, building.id).filter((r) => !isRetired(r) || isRetired(building));
  const [selected, setSelected] = useState<string | null>(rooms[0]?.id ?? null);
  const [adding, setAdding] = useState(false);
  const roomIds = new Set(rooms.map((r) => r.id));
  const placed = doc.assets.filter((a) => a.site_id && roomIds.has(a.site_id));
  const room = rooms.find((r) => r.id === selected) ?? rooms[0];
  const roomAssets = room ? placed.filter((a) => a.site_id === room.id) : [];

  const planRooms: PlanRoom[] = rooms.map((r) => ({
    id: r.id,
    name: r.display_name,
    kind: r.plan?.use ? format(registryMessages, `use.${r.plan.use}` as never) : "",
    x: r.placement.x ?? 0,
    y: r.placement.y ?? 0,
    w: r.plan?.width_m ?? 1,
    d: r.plan?.depth_m ?? 1,
  }));
  const planAssets: PlanAsset[] = placed.map((a) => ({
    id: a.id,
    label: `${a.asset_tag} ${a.model}`,
    roomId: a.site_id!,
    x: a.placement.x ?? 0,
    y: a.placement.y ?? 0,
    tone: TONE[a.lifecycle] ?? "neutral",
    state: lifecycleLabel(a.lifecycle),
  }));

  return (
    <Container
      title={t("roomsTitle")}
      description={t("roomsDescription")}
      actions={
        !isRetired(building) ? (
          <Button onClick={() => setAdding(true)} disabled={!!addReason} disabledReason={addReason}>
            <Plus aria-hidden className="size-4" />
            {t("addRoom")}
          </Button>
        ) : undefined
      }
    >
      {rooms.length === 0 ? (
        <EmptyState headingLevel={2} title={t("noRooms")} description={t("noRoomsBody")} />
      ) : (
        <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-3">
          <div className="xl:col-span-2">
            <p className="mb-[var(--d-gap-s)] text-xs text-fg-muted">{t("floorPlanDescription")}</p>
            <FloorPlan rooms={planRooms} assets={planAssets} selectedRoomId={room?.id ?? null} onSelectRoom={setSelected} />
          </div>
          <section aria-live="polite">
            <h3 className="type-subheading text-fg">{room?.display_name ?? t("room")}</h3>
            {room?.plan && <p className="mb-[var(--d-gap-s)] text-xs text-fg-muted">{t("roomSize", { w: room.plan.width_m, d: room.plan.depth_m, floor: room.plan.floor || "1" })}</p>}
            {roomAssets.length > 0 ? (
              <ul className="flex flex-col gap-2 text-sm">
                {roomAssets.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-[var(--d-gap-s)] border-b border-line pb-2 last:border-0">
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-fg">{a.model}</span>
                      <span className="font-mono text-xs text-fg-muted">{a.asset_tag}</span>
                    </span>
                    <Status tone={TONE[a.lifecycle] === "bad" ? "bad" : TONE[a.lifecycle] === "ok" ? "ok" : "neutral"}>{lifecycleLabel(a.lifecycle)}</Status>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-fg-muted">{t("noAssetsInRoom")}</p>
            )}
          </section>
        </div>
      )}
      {adding && <RoomDialog open onClose={() => setAdding(false)} parent={building} />}
    </Container>
  );
}
