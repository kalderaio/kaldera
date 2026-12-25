import { MockApi, registerMockApi } from "@openkaldera/sdk";

// A test fixture only: it answers as the service does, for the UI tests and the accessibility sweep.
import { PLANNER_API } from "../api/client";
import { registerExtras } from "./extras";
import { registerMaintenance } from "./maintenance";
import { registerPeople } from "./people";
import { registerPlans } from "./plans";
import { plannerStore } from "./state";
import { registerTasks } from "./tasks";

export function plannerMockApi(opts: { latencyMs?: number } = {}): MockApi {
  const api = new MockApi(PLANNER_API, opts);
  registerTasks(api);
  registerPlans(api);
  registerMaintenance(api);
  registerPeople(api);
  registerExtras(api);
  return api;
}

registerMockApi(plannerMockApi());

export const resetPlannerMock = () => plannerStore.reset();
