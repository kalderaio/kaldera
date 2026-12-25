/** The label colour that reads best on an event type's colour (white or near-black), as the settings app checks it. */
import { contrastRatio } from "@openkaldera/ui";

const DARK = "#0b0d11";
const LIGHT = "#ffffff";

export function labelColor(color: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return LIGHT;
  return contrastRatio(DARK, color) > contrastRatio(LIGHT, color) ? DARK : LIGHT;
}
