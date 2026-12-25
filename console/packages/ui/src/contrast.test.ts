import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, readTokens } from "./contrast";

const css = readFileSync(resolve(__dirname, "./styles.css"), "utf8");

// Text on a surface must meet WCAG AA (4.5:1 for normal text, 3:1 for large text and UI components).
const TEXT_PAIRS: [string, string][] = [
  ["c-fg", "c-surface"],
  ["c-fg", "c-canvas"],
  ["c-fg-muted", "c-surface"],
  ["c-fg-muted", "c-canvas"],
  ["c-link", "c-surface"],
  ["c-ok", "c-surface"],
  ["c-bad", "c-surface"],
  ["c-warn", "c-surface"],
  ["c-info", "c-surface"],
  ["c-accent-fg", "c-accent"],
  ["c-chrome-fg", "c-chrome"],
  ["c-chrome-muted", "c-chrome"],
  ["c-chrome-fg", "c-chrome-hover"],
  ["c-sidebar-fg", "c-sidebar"],
  ["c-sidebar-muted", "c-sidebar"],
  ["c-accent", "c-sidebar-active"], // the active item's indigo label on its tint
  ["c-accent", "c-accent-soft"], // secondary (tonal) button labels
  ["c-accent", "c-accent-soft-2"], // tonal hover
  ["c-bad", "c-bad-soft"], // danger (tonal) button labels
  ["c-bad", "c-bad-soft-2"],
  ["c-accent-fg", "c-accent-strong"], // primary hover
  ["c-fg-muted", "c-surface-2"], // muted text on the hover wash
  ["c-ok", "c-ok-soft"],
  ["c-warn", "c-warn-soft"],
  ["c-info", "c-info-soft"],
  ["c-link", "c-canvas"],
  ["c-fg-subtle", "c-surface"], // placeholders and subtle captions
  ["c-fg-subtle", "c-canvas"],
  ["c-bad-fg", "c-bad"], // solid destructive button labels
  ["c-bad-fg", "c-bad-strong"], // destructive hover
];

const UI_PAIRS: [string, string][] = [
  ["c-control", "c-surface"], // borders of controls
  ["c-accent", "c-surface"], // focus ring and active marks
  ["c-accent", "c-canvas"], // focus ring on the canvas
  ["c-accent", "c-sidebar"], // the active-item indicator
  ["c-accent", "c-sidebar-active"],
  ["c-control", "c-canvas"],
  ["c-chrome-muted", "c-chrome-raised"], // the search field's text in the top bar
  ["c-chrome-focus", "c-chrome"], // the focus ring on the dark bar
  ["c-chrome-focus", "c-chrome-raised"],
  ["c-accent-fg", "c-control"], // the switch knob on its off track
  ["c-accent-fg", "c-accent"], // the switch knob on its on track
  ["c-fg-subtle", "c-surface-2"], // icons on the hover wash
  ["c-bad", "c-surface"], // invalid field border
];

for (const [name, block] of [
  ["light", ":root"],
  ["dark", ":root.dark"],
] as const) {
  const t = readTokens(css, block);
  describe(`${name} theme`, () => {
    for (const [fg, bg] of TEXT_PAIRS) {
      it(`${fg} on ${bg} meets 4.5:1`, () => {
        expect(contrastRatio(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
      });
    }
    for (const [fg, bg] of UI_PAIRS) {
      it(`${fg} on ${bg} meets 3:1 for UI components`, () => {
        expect(contrastRatio(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(3);
      });
    }
  });
}
