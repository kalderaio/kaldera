/** The event form's frequency index: per track, either side of zero, with the bands it used and a way to the workbench. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { EventPanel, type Draft } from "./EventPanel";

const draft: Draft = { id: null, version: null, server: null, start: Date.UTC(2026, 11, 1), end: Date.UTC(2026, 11, 1) + 8000, type: "", status: "preliminary", certainty: "known", note: "", firstStation: "", picks: [] };

function show(fi: Parameters<typeof EventPanel>[0]["fi"], onAnalyse = vi.fn()) {
  render(
    <MemoryRouter>
      <EventPanel
        draft={draft} types={[]} timeZone="UTC" tracks={[]} preview={[]} rights={{ write: true, review: false }} saving={false} error={null} savedAt={null}
        onChange={() => {}} onRemovePick={() => {}} onSave={() => {}} onDelete={() => {}} onClear={() => {}} onAcceptSuggestion={() => {}}
        fi={fi} onAnalyse={onAnalyse}
      />
    </MemoryRouter>,
  );
  return onAnalyse;
}

describe("event frequency index", () => {
  beforeEach(() => localStorage.clear());

  it("lists FI per track with the mean and the bands from the volcano's settings", () => {
    const onAnalyse = show({ rows: [{ sid: "a", label: "ST01 HHZ", fi: -0.8 }, { sid: "b", label: "ST02 HHZ", fi: -0.4 }, { sid: "c", label: "ST03 HHZ", fi: null }], bands: { lower: [1, 2], upper: [10, 20] } });
    const head = screen.getByRole("button", { name: /Frequency index/ });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(head.textContent).toContain("Mean -0.6");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Mean -0.6")).toBeTruthy();
    expect(screen.getByText("-0.8")).toBeTruthy();
    expect(screen.getByText(/10–20 Hz over 1–2 Hz/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open in the workbench" }));
    expect(onAnalyse).toHaveBeenCalled();
  });

  it("says when the volcano has no FI bands", () => {
    show({ rows: [], bands: null });
    expect(screen.getByText("FI bands are not set for this volcano.")).toBeTruthy();
  });
});
