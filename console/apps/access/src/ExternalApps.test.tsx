import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSION_INFO } from "@openkaldera/app-sdk";
import { ExternalAppsPanel } from "./ExternalApps";
import { permissionDiff, readManifest, reviewPermissions } from "./appManifest";
import { describePermission } from "./permissionText";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

const weather = {
  id: "weather",
  name: "//iam.openkaldera.org/apps/weather",
  kind: "external",
  enabled: true,
  permissions: ["fdsnws.stations.read"],
  manifest: { name: "Weather", version: "1.0.0" },
  version: "1.0.0",
  approved_by: "user:admin@x",
  approved_at: "2026-11-20T00:00:00Z",
};

const manifest = (version: string, permissions: string[]) =>
  JSON.stringify({ manifestVersion: 1, id: "weather", name: "Weather", version, publisher: "Lab", entry: "https://x.example/app.html", integrity: "sha256-x", permissions });

function stub() {
  const calls: { method: string; url: string; body?: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
      const q = new URLSearchParams(url.split("?")[1] ?? "");
      if (url.startsWith("/api/iam/v1/me/permissions"))
        return json({ results: q.getAll("resource").flatMap((resource) => q.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      if (url === "/api/iam/v1/apps?kind=external") return json({ apps: [weather] });
      if (url.startsWith("/api/iam/v1/apps/weather/disable")) return json({ ...weather, enabled: false });
      if (url === "/api/iam/v1/apps/weather" && init?.method === "DELETE") return new Response(null, { status: 204 });
      if (url.startsWith("/api/iam/v1/apps")) return json(weather, init?.method === "POST" ? 201 : 200);
      return json({});
    }),
  );
  return calls;
}

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ExternalAppsPanel selected={undefined} onSelect={() => {}} />
    </QueryClientProvider>,
  );

describe("the manifest review", () => {
  it("reads what it needs and refuses what is not a manifest", () => {
    expect(readManifest("")).toEqual({ ok: false, problem: "empty" });
    expect(readManifest("{")).toEqual({ ok: false, problem: "json" });
    expect(readManifest('{"id":"x"}')).toEqual({ ok: false, problem: "shape" });
    const r = readManifest(manifest("1.0.0", ["fdsnws.stations.read"]));
    expect(r.ok && r.manifest.permissions).toEqual(["fdsnws.stations.read"]);
  });

  it("puts what cannot be approved first", () => {
    const rs = reviewPermissions(["fdsnws.stations.read", "iam.bindings.set", "made.up.thing"]);
    expect(rs.map((r) => [r.name, r.known, r.delegable])).toEqual([
      ["iam.bindings.set", true, false],
      ["made.up.thing", false, false],
      ["fdsnws.stations.read", true, true],
    ]);
  });

  it("shows what a new version adds and drops", () => {
    expect(permissionDiff(["a.b.c", "d.e.f"], ["d.e.f", "g.h.i"])).toEqual({ added: ["g.h.i"], removed: ["a.b.c"] });
  });

  it("describes permissions in plain words in both languages", () => {
    expect(describePermission("fdsnws.stations.read", "en")).toBe("Read stations");
    expect(describePermission("registry.sites.readPreciseLocation", "id")).toBe("Melihat koordinat persis lokasi");
    expect(describePermission("iam.apps.useAll", "en")).toBe("Open every app");
    expect(describePermission("made.up.thing", "en")).toBeUndefined();
    for (const name of Object.keys(PERMISSION_INFO)) expect(describePermission(name, "en") ?? name).not.toMatch(/^(verb|res|name)\./);
  });
});

describe("ExternalAppsPanel", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("registers exactly the declared permissions, and blocks reserved ones", async () => {
    const calls = stub();
    mount();
    const register = await screen.findByRole("button", { name: /Register an app/ });
    await waitFor(() => expect(register.hasAttribute("disabled")).toBe(false));
    fireEvent.click(register);
    const dialog = await screen.findByRole("dialog", { name: "Register an external app" });
    const box = within(dialog).getByRole("textbox", { name: /Manifest/ });

    fireEvent.change(box, { target: { value: manifest("1.0.0", ["fdsnws.stations.read", "iam.bindings.set"]) } });
    expect(within(dialog).getByText("Reserved for first-party apps")).toBeTruthy();
    expect(within(dialog).getByText("Read stations")).toBeTruthy();
    const approve = within(dialog).getByRole("button", { name: /Approve 2 permissions and register/ });
    expect(approve.getAttribute("aria-disabled")).toBe("true");

    fireEvent.change(box, { target: { value: manifest("1.0.0", ["fdsnws.stations.read"]) } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Approve 1 permission and register/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/iam/v1/apps")).toBe(true));
    const body = JSON.parse(calls.find((c) => c.method === "POST" && c.url === "/api/iam/v1/apps")!.body!);
    expect(body.approved_permissions).toEqual(["fdsnws.stations.read"]);
    expect(body.manifest.publisher).toBe("Lab");
  });

  it("shows a new version's added permissions before it is approved", async () => {
    const calls = stub();
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "New version" }));
    const dialog = await screen.findByRole("dialog", { name: "New version of Weather" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Manifest/ }), { target: { value: manifest("1.1.0", ["qc.stations.read"]) } });
    expect(within(dialog).getByText("New in this version")).toBeTruthy();
    expect(within(dialog).getByText(/No longer asked for: 1 permission/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve version 1.1.0" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.url === "/api/iam/v1/apps/weather")).toBe(true));
  });

  it("disables and removes after confirming", async () => {
    const calls = stub();
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Disable" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "Disable Weather?" })).getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/iam/v1/apps/weather/disable")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Remove Weather?" });
    expect(within(confirm).getByText(/every grant on it/)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/iam/v1/apps/weather")).toBe(true));
  });
});
