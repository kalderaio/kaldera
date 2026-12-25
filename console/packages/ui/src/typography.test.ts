import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// No text below 12px, captions and map labels included, in every workspace package and app.
const CONSOLE = resolve(__dirname, "../../..");
const ROOTS = ["src", "packages", "apps"].map((d) => join(CONSOLE, d));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "dist") return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(tsx|ts|css)$/.test(name) && !/\.test\.ts$/.test(name) ? [p] : [];
  });
}

describe("typography", () => {
  it("never uses a font size below 12px", () => {
    const offenders: string[] = [];
    for (const file of ROOTS.flatMap(walk)) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) {
        if (Number(m[1]) < 12) offenders.push(`${file}: text-[${m[1]}px]`);
      }
      for (const m of text.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
        if (Number(m[1]) < 12) offenders.push(`${file}: font-size ${m[1]}px`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("defines the scale used by the primitives", () => {
    const css = readFileSync(join(__dirname, "styles.css"), "utf8");
    for (const cls of [".type-display", ".type-title", ".type-heading", ".type-subheading", ".type-body", ".type-caption", ".type-eyebrow", ".type-figure", ".type-code"]) {
      expect(css).toContain(cls);
    }
  });
});
