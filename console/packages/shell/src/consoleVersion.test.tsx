import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { setLocale } from "@openkaldera/i18n";
import { UPDATE_CHECK_MS, useNewRelease } from "./consoleVersion";
import { UpdateBanner } from "./UpdateBanner";

let served: string | Error = "1.4.0";
const fetchMock = vi.fn(async () => (served instanceof Error ? Promise.reject(served) : new Response(JSON.stringify({ release: served, commit: "abc" }))));
const reload = vi.fn();

function Harness() {
  const u = useNewRelease();
  return u.release ? <UpdateBanner release={u.release} onDismiss={u.dismiss} reload={reload} /> : null;
}

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS); });
const banner = () => screen.queryByText(/was updated to/);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  reload.mockClear();
  setLocale("en");
  served = "1.4.0";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("new version notice", () => {
  it("stays hidden while the release is the one loaded", async () => {
    render(<Harness />);
    await flush();
    await tick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]).toEqual(["/version", expect.anything()]);
    expect(banner()).toBeNull();
  });

  it("offers a reload when the release changes, and never reloads by itself", async () => {
    render(<Harness />);
    await flush();
    served = "1.5.0";
    await tick();
    expect(banner()?.textContent).toBe("kaldera was updated to 1.5.0. Reload to use the new version.");
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it("hides on dismiss until the release changes again", async () => {
    render(<Harness />);
    await flush();
    served = "1.5.0";
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(banner()).toBeNull();
    await tick();
    expect(banner()).toBeNull();
    served = "1.5.1";
    await tick();
    expect(banner()?.textContent).toContain("1.5.1");
  });

  it("never shows in a development build", async () => {
    served = "0.0.0-dev";
    render(<Harness />);
    await flush();
    served = "1.5.0";
    await tick();
    expect(banner()).toBeNull();
  });

  it("checks when the window regains focus or becomes visible, and stays silent on network errors", async () => {
    render(<Harness />);
    await flush();
    served = new Error("offline");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(banner()).toBeNull();
    served = "1.5.0";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(banner()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    served = "1.6.0";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(banner()?.textContent).toContain("1.6.0");
  });

  it("reads in Indonesian and has no axe violations", async () => {
    setLocale("id");
    const { container } = render(<UpdateBanner release="1.5.0" onDismiss={() => undefined} reload={reload} />);
    expect(screen.getByText("kaldera telah diperbarui ke 1.5.0. Muat ulang untuk memakai versi baru.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Muat ulang" })).toBeTruthy();
    vi.useRealTimers();
    const r = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});
