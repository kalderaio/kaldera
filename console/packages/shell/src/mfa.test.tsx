import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineApp, defineMessages } from "@openkaldera/app-sdk";
import { apiFetch, getToken, SessionProvider, setToken } from "@openkaldera/sdk";
import { setLocale } from "@openkaldera/i18n";
import { z } from "zod";
import { ConsoleApp, type ConsoleConfig } from "./Console";
import { MemoryAppStore } from "./store";

function SendPage() {
  const [state, setState] = useState("idle");
  return (
    <>
      <h1>Warnings</h1>
      <button onClick={() => apiFetch("/api/aviation/v1/notices/n1/send", z.object({ sent: z.boolean() }), { method: "POST" }).then(() => setState("sent"), (e: Error) => setState(`failed: ${e.message}`))}>Send</button>
      <p data-testid="state">{state}</p>
    </>
  );
}

const config: ConsoleConfig = {
  region: { id: "r", name: "R" },
  projects: [{ id: "dev", name: "Development" }],
  appStore: new MemoryAppStore(),
  apps: [
    defineApp({
      id: "aviation",
      messages: defineMessages("test.mfa.aviation", { en: { appName: "Aviation", appDescription: "Aviation" }, id: { appName: "Aviation", appDescription: "Aviation" } }),
      category: "applications",
      layer: "applications",
      version: "1.0.0",
      routes: [{ path: "", element: <SendPage /> }],
    }),
  ],
};

type Handler = (path: string, init: RequestInit) => Response | undefined;
let handler: Handler = () => undefined;
const calls: { path: string; auth: string | null; body: unknown }[] = [];

function mount(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SessionProvider>
        <MemoryRouter initialEntries={[path]}>
          <ConsoleApp config={config} />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

const grant = (token: string, amr = ["pwd", "mfa", "otp"]) => ({ token, expires_at: "2026-12-20T10:00:00Z", subject: "ana@obs", principal: "user:ana@obs", amr, auth_time: "2026-12-20T02:00:00Z" });

beforeEach(() => {
  setLocale("en");
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = (typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url).split("?")[0]!;
      calls.push({ path, auth: new Headers(init.headers).get("Authorization"), body: init.body ? JSON.parse(String(init.body)) : undefined });
      const r = handler(path, init);
      if (r) return r;
      if (path === "/api/iam/v1/me") return Response.json({ subject: "ana@obs", principal: "user:ana@obs", kind: "user", apps: ["aviation"] });
      if (path.startsWith("/api/iam/v1/settings")) return Response.json({ version: 1, settings: {} });
      return Response.json({ error: "unavailable" }, { status: 503 });
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sign-in second step", () => {
  it("asks for the authenticator code after the password, then signs in", async () => {
    handler = (path, init) => {
      if (path === "/api/iam/v1/auth/login") return Response.json({ mfa: "verify", ticket: "tk1", ticket_expires_at: "2026-12-20T02:10:00Z", methods: ["totp", "recovery"] });
      if (path === "/api/iam/v1/auth/mfa/verify") {
        const b = JSON.parse(String(init.body)) as { code: string };
        return b.code === "123456" ? Response.json(grant("t-mfa")) : Response.json({ error: "wrong", code: "mfa_invalid" }, { status: 401 });
      }
    };
    mount("/sign-in");
    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "ana@obs" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const heading = await screen.findByRole("heading", { name: "Confirm it is you" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.queryByRole("button", { name: /passkey/i })).toBeNull();

    fireEvent.change(screen.getByLabelText("Code from your authenticator app"), { target: { value: "000 000" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/not accepted/);
    const code = screen.getByLabelText<HTMLInputElement>("Code from your authenticator app");
    expect(code.value).toBe("");
    expect(document.activeElement).toBe(code);

    fireEvent.change(screen.getByLabelText("Code from your authenticator app"), { target: { value: "123 456" } });
    await waitFor(() => expect(getToken()).toBe("t-mfa"));
    expect(calls.filter((c) => c.path === "/api/iam/v1/auth/mfa/verify").map((c) => c.body)).toEqual([
      { ticket: "tk1", method: "totp", code: "000000" },
      { ticket: "tk1", method: "totp", code: "123456" },
    ]);
  });

  it("switches to a recovery code, and an expired ticket returns to the password", async () => {
    handler = (path) => {
      if (path === "/api/iam/v1/auth/login") return Response.json({ mfa: "verify", ticket: "tk2", ticket_expires_at: "x", methods: ["totp", "recovery"] });
      if (path === "/api/iam/v1/auth/mfa/verify") return Response.json({ error: "gone", code: "ticket_expired" }, { status: 401 });
    };
    mount("/sign-in");
    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "ana@obs" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use a recovery code instead" }));
    const input = screen.getByLabelText("Recovery code");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "abcd-efgh-ijkl" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/password again/);
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(getToken()).toBeNull();
  });

  it("a forced first enrolment shows the recovery codes once before the session starts", async () => {
    handler = (path) => {
      if (path === "/api/iam/v1/auth/login") return Response.json({ mfa: "enrol", ticket: "tk3", ticket_expires_at: "x", methods: ["totp"] });
      if (path === "/api/iam/v1/me/mfa/totp/options") return Response.json({ challenge_id: "c1", secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/obs:ana@obs?secret=JBSWY3DPEHPK3PXP&issuer=obs" });
      if (path === "/api/iam/v1/me/mfa/totp") return Response.json({ recovery_codes: ["aaaa-bbbb-cccc", "dddd-eeee-ffff"], grant: grant("t-new") }, { status: 201 });
    };
    mount("/sign-in");
    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "ana@obs" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Set up two-step sign-in" });
    fireEvent.click(screen.getByRole("button", { name: /An authenticator app/ }));
    expect(await screen.findByText("JBSW Y3DP EHPK 3PXP")).toBeTruthy();
    const qr = screen.getByRole("img", { name: /QR code/ });
    expect(qr.querySelector("path")?.getAttribute("d")?.length).toBeGreaterThan(100);
    fireEvent.change(screen.getByLabelText("Code from your authenticator app"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm code" }));

    const list = await screen.findByRole("list", { name: "Recovery codes" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["aaaa-bbbb-cccc", "dddd-eeee-ffff"]);
    const cont = screen.getByRole("button", { name: "Continue" });
    expect((cont as HTMLButtonElement).disabled).toBe(true);
    expect(getToken()).toBeNull();
    fireEvent.click(screen.getByLabelText("I have saved these codes"));
    fireEvent.click(cont);
    await waitFor(() => expect(getToken()).toBe("t-new"));
    expect(calls.find((c) => c.path === "/api/iam/v1/me/mfa/totp")?.body).toEqual({ ticket: "tk3", challenge_id: "c1", code: "654321" });
  });
});

describe("step-up dialog", () => {
  beforeEach(() => setToken("old"));

  it("confirms a code, replaces the session's token and repeats the refused request", async () => {
    let sent = 0;
    handler = (path) => {
      if (path === "/api/aviation/v1/notices/n1/send") {
        sent++;
        return sent === 1 ? Response.json({ error: "confirm it is you", code: "mfa_required", max_age: 600 }, { status: 403 }) : Response.json({ sent: true });
      }
      if (path === "/api/iam/v1/auth/mfa/challenge") return Response.json({ challenge_id: "c", methods: ["totp", "recovery"], webauthn: null });
      if (path === "/api/iam/v1/auth/mfa/verify") return Response.json(grant("fresh"));
    };
    mount("/aviation");
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    const dialog = await screen.findByRole("dialog", { name: "Confirm it is you" });
    fireEvent.change(await within(dialog).findByLabelText("Code from your authenticator app"), { target: { value: "123456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("sent"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(getToken()).toBe("fresh");
    const sends = calls.filter((c) => c.path === "/api/aviation/v1/notices/n1/send");
    expect(sends.map((c) => c.auth)).toEqual(["Bearer old", "Bearer fresh"]);
    expect(calls.find((c) => c.path === "/api/iam/v1/auth/mfa/verify")).toMatchObject({ auth: "Bearer old", body: { method: "totp", code: "123456" } });
  });

  it("closing the dialog leaves the request refused and the session as it was", async () => {
    handler = (path) => {
      if (path === "/api/aviation/v1/notices/n1/send") return Response.json({ error: "confirm it is you", code: "mfa_required" }, { status: 403 });
      if (path === "/api/iam/v1/auth/mfa/challenge") return Response.json({ challenge_id: "c", methods: ["totp"], webauthn: null });
    };
    mount("/aviation");
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    const dialog = await screen.findByRole("dialog", { name: "Confirm it is you" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("failed: confirm it is you"));
    expect(getToken()).toBe("old");
  });
});
