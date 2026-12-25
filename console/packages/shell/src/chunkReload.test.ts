import { describe, expect, it, vi } from "vitest";
import { RELOAD_GUARD_MS, installChunkReload, isChunkLoadError, reloadOnce } from "./chunkReload";

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe("reloadOnce", () => {
  it("reloads once, then refuses until the guard window has passed", () => {
    const storage = memoryStorage();
    let t = 1_000_000;
    const reload = vi.fn();
    const env = { storage, now: () => t, reload };

    expect(reloadOnce(env)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    t += RELOAD_GUARD_MS - 1;
    expect(reloadOnce(env)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    t += 1;
    expect(reloadOnce(env)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("never reloads without session storage, so it cannot loop", () => {
    const reload = vi.fn();
    expect(reloadOnce({ storage: null, now: Date.now, reload })).toBe(false);
    const throwing = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    expect(reloadOnce({ storage: throwing, now: Date.now, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("isChunkLoadError", () => {
  it("recognises the browsers' dynamic import failures", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/a-1.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for /assets/a-1.css"))).toBe(true);
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError("Failed to fetch dynamically imported module")).toBe(false);
  });
});

describe("installChunkReload", () => {
  it("suppresses vite:preloadError only when it reloads", () => {
    const target = new EventTarget() as Window;
    const reload = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    installChunkReload(target, reload);

    const first = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);

    const second = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
  });
});
