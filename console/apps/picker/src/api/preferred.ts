/** A reviewer's choice of an event's preferred origin and moment tensor ("" returns to the rule). */
import { BASE } from "./base";
import { send } from "./events";
import type { CatalogEvent } from "./schemas";

export function setPreferredOrigin(eventId: string, originId: string): Promise<CatalogEvent> {
  return send("PUT", `${BASE}/events/${encodeURIComponent(eventId)}/preferred-origin`, { origin_id: originId }) as Promise<CatalogEvent>;
}

export function setPreferredMomentTensor(eventId: string, momentTensorId: string): Promise<CatalogEvent> {
  return send("PUT", `${BASE}/events/${encodeURIComponent(eventId)}/preferred-moment-tensor`, { moment_tensor_id: momentTensorId }) as Promise<CatalogEvent>;
}
