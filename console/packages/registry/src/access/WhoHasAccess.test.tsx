import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WhoHasAccess } from "./WhoHasAccess";

const SITE = "//registry.openkaldera.org/sites/site-st01";
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

function stub(allowed: (permission: string) => boolean) {
  const calls: { method: string; url: string; body?: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
      const q = new URLSearchParams(url.split("?")[1] ?? "");
      if (url.startsWith("/api/iam/v1/me/permissions"))
        return json({ results: q.getAll("resource").flatMap((resource) => q.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed(permission) }))) });
      if (url.startsWith("/api/iam/v1/bindings") && init?.method) return new Response(null, { status: init.method === "DELETE" ? 204 : 200 });
      if (url.startsWith("/api/iam/v1/bindings"))
        return json({
          resource: SITE,
          grants: [
            { principal: "user:ana@obs.example", roles: ["owner", "operator", "viewer"], source: { resource: SITE, role: "owner" } },
            { principal: "user:budi@obs.example", roles: ["viewer"], valid_until: "2027-01-31T00:00:00Z", source: { resource: SITE, role: "viewer", group: "group:interns" } },
            { principal: "group:interns", roles: ["viewer"], source: { resource: SITE, role: "viewer" } },
            { principal: "user:*", roles: ["viewer"], source: { resource: "//iam.openkaldera.org/platform", role: "viewer", inherited: true } },
          ],
        });
      return json({});
    }),
  );
  return calls;
}

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WhoHasAccess resource={SITE} label="Pos Alpha" />
    </QueryClientProvider>,
  );

describe("WhoHasAccess", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows one row per principal with their roles and where each comes from", async () => {
    stub(() => true);
    mount();
    const list = await screen.findByRole("list", { name: "Who has access" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    const ana = rows.find((r) => within(r).queryByText("ana@obs.example"))!;
    expect(within(ana).getByText("Owner")).toBeTruthy();
    expect(within(ana).getByText("also includes Operator, Viewer")).toBeTruthy();
    expect(within(ana).getByText("Given here")).toBeTruthy();
    const budi = rows.find((r) => within(r).queryByText("budi@obs.example"))!;
    expect(within(budi).getByText("Via interns")).toBeTruthy();
    expect(within(budi).getByText(/until/)).toBeTruthy();
    expect(screen.getByText("From the platform")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Owner: 1 holder" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Viewer: 4 holders" })).toBeTruthy();
  });

  it("filters by role, kind and text, and shows the grants behind a row", async () => {
    stub(() => true);
    mount();
    const list = await screen.findByRole("list", { name: "Who has access" });
    fireEvent.click(screen.getByRole("button", { name: "Owner: 1 holder" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("1 of 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search by name, email or group" }), { target: { value: "interns" } });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    fireEvent.click(screen.getByRole("radio", { name: /People/ }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    const details = screen.getByRole("button", { name: "Details for ana@obs.example" });
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/gives Owner, Operator, Viewer/)).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Role for ana@obs.example" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Matrix/ }));
    const matrix = screen.getByRole("table");
    expect(within(matrix).getByText("Operator, with a broader role: Given here")).toBeTruthy();
    expect(within(matrix).getByText("Viewer: From the platform")).toBeTruthy();
  });

  it("changes a role given here by granting the new one, then withdrawing the old", async () => {
    const calls = stub(() => true);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Details for ana@obs.example" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Role for ana@obs.example" }), { target: { value: "viewer" } });
    expect(await screen.findByText("ana@obs.example is now Viewer.")).toBeTruthy();
    const writes = calls.filter((c) => c.method !== "GET").map((c) => [c.method, JSON.parse(c.body!)]);
    expect(writes).toEqual([
      ["PUT", { bindings: [{ resource: SITE, role: "viewer", principal: "user:ana@obs.example" }] }],
      ["DELETE", { bindings: [{ resource: SITE, role: "owner", principal: "user:ana@obs.example" }] }],
    ]);
  });

  it("disables Share with the reason for those who do not own the resource", async () => {
    stub((p) => p !== "iam.bindings.set");
    mount();
    await screen.findByRole("list", { name: "Who has access" });
    const share = screen.getByRole("button", { name: /Share/ });
    expect(share.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(/You don't have permission for this here \(iam.bindings.set\)/)).toBeTruthy();
  });

  it("checks the share form before granting, then sends the binding", async () => {
    const calls = stub(() => true);
    mount();
    await screen.findByRole("list", { name: "Who has access" });
    fireEvent.click(screen.getByRole("button", { name: /Share/ }));
    const dialog = await screen.findByRole("dialog", { name: "Share Pos Alpha" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Give role" }));
    expect(within(dialog).getByText("Required.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "Citra@Obs.Example" } });
    fireEvent.change(within(dialog).getByLabelText("Role"), { target: { value: "operator" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Give role" }));
    expect(await within(dialog).findByText("citra@obs.example is now Operator.")).toBeTruthy();
    const put = calls.find((c) => c.method === "PUT")!;
    expect(JSON.parse(put.body!)).toEqual({ bindings: [{ resource: SITE, role: "operator", principal: "user:citra@obs.example" }] });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove Owner from ana@obs.example" }));
    expect(await within(dialog).findByText("Owner removed from ana@obs.example.")).toBeTruthy();
    expect(JSON.parse(calls.find((c) => c.method === "DELETE")!.body!)).toEqual({ bindings: [{ resource: SITE, role: "owner", principal: "user:ana@obs.example" }] });
  });
});
