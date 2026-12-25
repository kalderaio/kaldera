/** Accepting a suggestion in the event form, with the button and with the A key, as the picker page wires it. */
import { describe, expect, it } from "vitest";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { eventSchema, type EventType } from "../api";
import { draftReadOnly, EventPanel, type Draft } from "./EventPanel";
import { suggestionState } from "./suggestion";
import { useAcceptShortcut } from "./useAcceptShortcut";

const TYPES: EventType[] = [
  { code: "TA", name_en: "Type A", name_id: "Jenis A", color: "#d6336c", observation: "", sort: 1, active: true },
  { code: "TB", name_en: "Type B", name_id: "Jenis B", color: "#f76707", observation: "", sort: 2, active: true },
  { code: "AUTO", name_en: "Automatic", name_id: "Otomatis", color: "#495057", observation: "", sort: 99, active: false },
];

const server = eventSchema.parse({
  id: "e1", volcano: "v", time: "2026-11-28T00:00:00Z", duration_s: 12, type: "AUTO", evaluation_mode: "automatic", evaluation_status: "preliminary",
  created_at: "2026-11-28T00:00:00Z", updated_at: "2026-11-28T00:00:00Z", version: 3, magnitude: 1.4, magnitude_type: "ML",
  magnitudes: [{ type: "ML", value: 1.4, method: "ml" }, { type: "Md", value: 1.7, method: "md" }],
  classification: {
    suggested_type: "TB", confidence: 0.82, probabilities: { TB: 0.82, TA: 0.15 }, signal_class: "lp", method: "rules", model: "", based_on_version: 3, at: "2026-11-28T00:00:10Z",
    features: { frequency_index: -0.7, peak_frequency_hz: 2.1, duration_s: 12, kurtosis: 3.4, decay: 0.2, stations: 4 },
  },
});

function Harness({ write = true }: { write?: boolean }) {
  const [draft, setDraft] = useState<Draft>({ id: "e1", version: 3, server, start: Date.parse(server.time), end: Date.parse(server.time) + 12_000, type: "AUTO", status: "preliminary", certainty: "known", note: "", firstStation: "", picks: [] });
  const rights = { write, review: false };
  const accept = () => setDraft((d) => ({ ...d, type: server.classification!.suggested_type }));
  useAcceptShortcut(suggestionState(draft.type, server.classification) === "differs" && !draftReadOnly(draft, rights), accept);
  return (
    <MemoryRouter>
      <output data-testid="type">{draft.type}</output>
      <EventPanel
        draft={draft} types={TYPES} timeZone="UTC" tracks={[]} preview={[]} rights={rights} saving={false} error={null} savedAt={null}
        onChange={(p) => setDraft((d) => ({ ...d, ...p }))} onRemovePick={() => {}} onSave={() => {}} onDelete={() => {}} onClear={() => {}}
        onAcceptSuggestion={accept} magnitudeOrder={["ML", "Md"]}
      />
    </MemoryRouter>
  );
}

describe("accepting a suggestion", () => {
  it("shows the suggestion with its confidence, method and deciding measures, and every magnitude", () => {
    render(<Harness />);
    const card = screen.getByRole("region", { name: "Suggested type" });
    expect(card.textContent).toContain("TB");
    expect(card.textContent).toContain("82%");
    expect(card.textContent).toContain("Rules");
    expect(card.textContent).toContain("Frequency Index");
    expect(card.textContent).toContain("rich in low frequencies");
    expect(screen.getByText("All measures (6)")).toBeTruthy();
    const mags = screen.getByRole("list", { name: "Magnitudes" });
    expect(mags.textContent).toMatch(/^ML.*preferred.*Md/);
  });

  it("with the button sets the type, then says it matches until saved", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Accept suggestion" }));
    expect(screen.getByTestId("type").textContent).toBe("TB");
    expect(screen.queryByRole("region", { name: "Suggested type" })).toBeNull();
    expect(screen.getByText(/Save to keep it/).getAttribute("role")).toBe("status");
  });

  it("with the A key, but not while typing in the note", () => {
    render(<Harness />);
    const note = screen.getByRole("textbox");
    fireEvent.keyDown(note, { key: "a" });
    expect(screen.getByTestId("type").textContent).toBe("AUTO");
    fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
    expect(screen.getByTestId("type").textContent).toBe("AUTO");
    fireEvent.keyDown(document.body, { key: "a" });
    expect(screen.getByTestId("type").textContent).toBe("TB");
  });

  it("cannot be accepted without the right to edit", () => {
    render(<Harness write={false} />);
    const button = screen.getByRole("button", { name: "Accept suggestion" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    fireEvent.keyDown(document.body, { key: "A" });
    expect(screen.getByTestId("type").textContent).toBe("AUTO");
  });
});
