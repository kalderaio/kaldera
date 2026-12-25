import { configure } from "@testing-library/react";
import { vi } from "vitest";

// Generous time limits, so a loaded machine (parallel suites, CI neighbours) slows the suite down instead of
// failing it. Tests still assert behaviour, never speed, except the explicit budget tests, which use medians.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
configure({ asyncUtilTimeout: 15_000 });

// Browser APIs jsdom does not provide, for component tests. Production code guards for their absence too.
if (typeof window !== "undefined") {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }) as unknown as MediaQueryList;
  }
  if (!("ResizeObserver" in window)) {
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}
