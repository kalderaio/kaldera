import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError, apiFetch } from "./api";
import { MockApi, MockError, isMockApi, mockStore, registerMockApi, reply } from "./mockApi";

const items = mockStore("test.items", () => [{ id: "a", title: "First" }]);
registerMockApi(
  new MockApi("/api/demo/v1")
    .get("/items", ({ query }) => ({ items: items.get().filter((i) => !query.get("q") || i.title.includes(query.get("q")!)) }))
    .post("/items", ({ body }) => {
      const b = body as { title?: string };
      if (!b.title) throw new MockError(400, "title is required");
      const item = { id: `i${items.get().length}`, title: b.title };
      items.update((all) => [...all, item]);
      return reply(201, item);
    })
    .get("/items/{id}", ({ params }) => items.get().find((i) => i.id === params.id) ?? reply(404, { error: "no such item" }))
    .delete("/items/{id}", ({ params }) => (items.update((all) => all.filter((i) => i.id !== params.id)), reply(204))),
);

const item = z.object({ id: z.string(), title: z.string() });

describe("mock API", () => {
  afterEach(() => {
    items.reset();
    vi.unstubAllGlobals();
  });

  it("answers apiFetch without the network, with params, query, bodies and statuses", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(isMockApi("/api/demo/v1/items")).toBe(true);
    expect(isMockApi("/api/demox/v1/items")).toBe(false);
    const created = await apiFetch("/api/demo/v1/items", item, { method: "POST", body: JSON.stringify({ title: "Second" }) });
    expect(created.title).toBe("Second");
    expect(await apiFetch(`/api/demo/v1/items/${created.id}`, item)).toEqual(created);
    expect((await apiFetch("/api/demo/v1/items?q=Sec", z.object({ items: z.array(item) }))).items).toEqual([created]);
    await apiFetch(`/api/demo/v1/items/${created.id}`, z.unknown(), { method: "DELETE" });
    await expect(apiFetch(`/api/demo/v1/items/${created.id}`, item)).rejects.toMatchObject({ status: 404, message: "no such item" });
    await expect(apiFetch("/api/demo/v1/items", item, { method: "POST", body: "{}" })).rejects.toEqual(new ApiError(400, "title is required"));
    await expect(apiFetch("/api/demo/v1/items", item, { method: "PUT", body: "{}" })).rejects.toMatchObject({ status: 405 });
    await expect(apiFetch("/api/demo/v1/nothing", item)).rejects.toMatchObject({ status: 404 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps state across reads until reset", () => {
    items.update((all) => [...all, { id: "b", title: "Kept" }]);
    expect(items.get()).toHaveLength(2);
    items.reset();
    expect(items.get()).toEqual([{ id: "a", title: "First" }]);
  });
});
