import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Logo, LogoMono } from "./Logo";

describe("Logo", () => {
  it("is named kaldera, and two marks on a page never share gradient or clip ids", () => {
    const { container } = render(
      <>
        <Logo />
        <Logo decorative />
        <LogoMono />
      </>,
    );
    expect(screen.getAllByRole("img", { name: "kaldera" })).toHaveLength(2);
    const ids = [...container.querySelectorAll("[id]")].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const el of container.querySelectorAll("[fill^='url(#'], [clip-path^='url(#']")) {
      const ref = (el.getAttribute("fill") ?? el.getAttribute("clip-path"))!.slice(5, -1);
      expect(ids).toContain(ref);
    }
  });
  it("keeps the mark's colours exactly", () => {
    const { container } = render(<Logo />);
    const stops = [...container.querySelectorAll("stop")].map((s) => s.getAttribute("stop-color"));
    expect(stops).toEqual(expect.arrayContaining(["#D3F6EC", "#A3E9D9", "#6ED8C3", "#22B3A2", "#8E9BFA", "#4C6EF2", "#2F43C4", "#2958EA"]));
  });
});
