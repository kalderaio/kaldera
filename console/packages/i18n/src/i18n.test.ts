import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { IntlMessageFormat } from "intl-messageformat";
import { allMessages, format, formatNumber, setLocale } from "./index";
// @ts-expect-error: plain ES module used by this test and runnable from the command line.
import { scan } from "../test/scan.mjs";

// Load every catalog in the console, and every first-party app (each carries its own catalog).
const catalogs = import.meta.glob(["../../*/src/**/messages.ts", "../../../apps/*/src/messages.ts"], { eager: true });
const apps = import.meta.glob<{ app: { id: string; messages: { en: Record<string, string>; id: Record<string, string> } } }>("../../../apps/*/src/index.tsx", { eager: true });

/** Argument names used by an ICU message, so en and id can be checked to take the same values. */
function argumentsOf(message: string, locale: string): string[] {
  const names = new Set<string>();
  const walk = (nodes: unknown[]) => {
    for (const n of nodes as { type: number; value?: string; options?: Record<string, { value: unknown[] }>; children?: unknown[] }[]) {
      if (n.value && n.type !== 0 && n.type !== 7) names.add(n.value); // 0 literal, 7 pound
      if (n.options) for (const o of Object.values(n.options)) walk(o.value);
      if (n.children) walk(n.children);
    }
  };
  walk(new IntlMessageFormat(message, locale).getAst() as unknown[]);
  return [...names].sort();
}

describe("message catalogs", () => {
  it("loads the catalogs of every package and app", () => {
    expect(Object.keys(catalogs).length).toBeGreaterThan(5);
    expect(allMessages().length).toBeGreaterThan(5);
  });

  it("has the same keys in English and Bahasa Indonesia", () => {
    const problems: string[] = [];
    for (const m of allMessages()) {
      const en = Object.keys(m.en).sort();
      const id = Object.keys(m.id).sort();
      for (const k of en) if (!id.includes(k)) problems.push(`${m.ns}.${k} is missing in id`);
      for (const k of id) if (!en.includes(k)) problems.push(`${m.ns}.${k} is missing in en`);
      for (const k of en) if (m.id[k] !== undefined && m.id[k]!.trim() === "") problems.push(`${m.ns}.${k} is empty in id`);
    }
    expect(problems).toEqual([]);
  });

  it("parses every message as ICU MessageFormat and uses the same arguments in both languages", () => {
    const problems: string[] = [];
    for (const m of allMessages()) {
      for (const k of Object.keys(m.en)) {
        try {
          const en = argumentsOf(m.en[k]!, "en-GB");
          const id = argumentsOf(m.id[k] ?? "", "id-ID");
          if (en.join() !== id.join()) problems.push(`${m.ns}.${k}: en uses {${en}} but id uses {${id}}`);
        } catch (e) {
          problems.push(`${m.ns}.${k}: ${(e as Error).message}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("gives every app a name and description in both languages", () => {
    const missing: string[] = [];
    for (const [path, mod] of Object.entries(apps)) {
      for (const loc of ["en", "id"] as const) {
        for (const k of ["appName", "appDescription"]) if (!mod.app.messages[loc][k]) missing.push(`${path} ${loc}.${k}`);
      }
    }
    expect(Object.keys(apps).length).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });
});

describe("hard-coded text", () => {
  it("has no user-visible text outside the catalogs in packages/ and apps/", () => {
    const root = join(import.meta.dirname, "../../..");
    const findings = scan(root) as { file: string; line: number; text: string }[];
    expect(findings.map((f) => `${f.file}:${f.line} ${f.text}`)).toEqual([]);
  });
});

describe("formatting", () => {
  it("formats dates with the default options in both locales (V8 rejects some option combinations)", async () => {
    const { formatDateTime } = await import("./index");
    expect(formatDateTime("2026-11-28T03:04:05Z", undefined, "en")).toBe("28 Nov 2026, 03:04:05 UTC");
    expect(formatDateTime("2026-11-28T03:04:05Z", undefined, "id")).toBe("28 Nov 2026, 03.04.05 UTC");
  });

  it("follows the locale for plurals and numbers", () => {
    const m = allMessages().find((x) => x.ns === "ui")!;
    setLocale("en");
    expect(format(m, "matches", { count: 1 })).toBe("1 match");
    expect(format(m, "matches", { count: 3 })).toBe("3 matches");
    expect(formatNumber(12345.5)).toBe("12,345.5");
    setLocale("id");
    expect(format(m, "matches", { count: 3 })).toBe("3 cocok");
    expect(formatNumber(12345.5)).toBe("12.345,5");
    expect(document.documentElement.lang).toBe("id");
    setLocale("en");
  });
});

describe("rich text", () => {
  it("keeps the sentence whole and renders tags as elements", async () => {
    const { formatRich, defineMessages } = await import("./index");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const m = defineMessages("test.rich", { en: { s: "<code>read:ST01</code> reads one station." }, id: { s: "<code>read:ST01</code> membaca satu stasiun." } });
    const html = renderToStaticMarkup(createElement("p", null, formatRich(m, "s", { code: (c) => createElement("code", null, c) }, "id")));
    expect(html).toBe("<p><code>read:ST01</code> membaca satu stasiun.</p>");
  });
});
