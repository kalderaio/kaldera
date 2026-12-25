import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { planPermissionRequests, PermissionBatcher, usePermissions, usePlatformPermissions } from "./permissions";
import { PLATFORM_NAME } from "./resname";

const ST01 = "//registry.openkaldera.org/volcanoes/volcano1/stations/ST01";
const ST02 = "//registry.openkaldera.org/volcanoes/volcano1/stations/ST02";

describe("planPermissionRequests", () => {
  it("sends every resource × permission in one request when it fits", () => {
    expect(
      planPermissionRequests([
        { resource: ST01, permission: "a" },
        { resource: ST02, permission: "b" },
        { resource: ST01, permission: "a" },
      ]),
    ).toEqual([{ resources: [ST01, ST02], permissions: ["a", "b"] }]);
  });

  it("splits by permission set and stays within the limit", () => {
    const pairs = Array.from({ length: 30 }, (_, i) => ({ resource: `r${i}`, permission: i < 20 ? "a" : "b" }));
    const reqs = planPermissionRequests(pairs, 10);
    for (const r of reqs) expect(r.resources.length * r.permissions.length).toBeLessThanOrEqual(10);
    expect(reqs.flatMap((r) => r.resources).sort()).toEqual(pairs.map((p) => p.resource).sort());
    expect(reqs).toHaveLength(3);
  });
});

describe("PermissionBatcher", () => {
  it("answers checks asked in the same turn with one request", async () => {
    const fetcher = vi.fn(async (req: { resources: string[]; permissions: string[] }) =>
      req.resources.flatMap((resource) => req.permissions.map((permission) => ({ resource, permission, allowed: permission === "a" }))),
    );
    const b = new PermissionBatcher(fetcher);
    const got = await Promise.all([b.load(ST01, "a"), b.load(ST02, "b"), b.load(ST01, "a")]);
    expect(got).toEqual([true, false, true]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects every waiter when IAM cannot answer", async () => {
    const b = new PermissionBatcher(async () => {
      throw new Error("down");
    });
    await expect(Promise.all([b.load(ST01, "a"), b.load(ST02, "a")])).rejects.toThrow("down");
  });
});

describe("usePermissions", () => {
  afterEach(() => vi.unstubAllGlobals());

  function Probe({ resource, perms, label }: { resource: string; perms: string[]; label: string }) {
    const p = usePermissions(resource, perms);
    return <p>{`${label}: ${p.pending ? "pending" : perms.map((x) => `${x}=${p.can(x)}`).join(",")} ${p.reason(perms[0]!) ?? "ok"}`}</p>;
  }
  function PlatformProbe() {
    const p = usePlatformPermissions(["iam.users.list"]);
    return <p>{`platform: ${p.pending ? "pending" : p.can("iam.users.list")}`}</p>;
  }
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
  );

  it("asks once for everything a page renders, and disables with a reason what is denied", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const q = new URLSearchParams(url.split("?")[1]);
      const results = q.getAll("resource").flatMap((resource) => q.getAll("permission").map((permission) => ({ resource, permission, allowed: resource !== ST02 })));
      return new Response(JSON.stringify({ results }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      wrap(
        <>
          <Probe label="one" resource={ST01} perms={["device.desiredState.update", "logs.stations.request"]} />
          <Probe label="two" resource={ST02} perms={["device.desiredState.update"]} />
          <PlatformProbe />
        </>,
      ),
    );
    await screen.findByText("one: device.desiredState.update=true,logs.stations.request=true ok");
    expect(await screen.findByText(/^two: device.desiredState.update=false You don't have permission/)).toBeTruthy();
    expect(screen.getByText("platform: true")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const q = new URLSearchParams(String(fetchMock.mock.calls[0]![0]).split("?")[1]);
    expect(q.getAll("resource").sort()).toEqual([PLATFORM_NAME, ST01, ST02].sort());
    expect(q.getAll("permission").sort()).toEqual(["device.desiredState.update", "iam.users.list", "logs.stations.request"]);
  });

  it("allows nothing when IAM cannot answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "authorization unavailable" }), { status: 503, headers: { "Content-Type": "application/json" } })));
    render(wrap(<Probe label="x" resource={ST01} perms={["a"]} />));
    await waitFor(() => expect(screen.getByText("x: a=false Your permissions could not be checked just now.")).toBeTruthy());
  });
});
