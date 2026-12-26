import { describe, expect, it } from "vitest";
import { EditorState, NodeSelection, TextSelection, type Command } from "prosemirror-state";
import type { Block } from "./api/schemas";
import { exampleTemplate } from "./document/example";
import { readText, writeText } from "./document/marks";
import { figure, insertBlock, keys, moveBlock, setAlign, setFill, setStyle, toggleList } from "./editor/commands";
import { identity, PAGE, paginate, suggestAt } from "./editor/plugins";
import { schema, toBlocks, toDoc } from "./editor/schema";

const HEAD = { logo: "", lines: ["Observatory"] };

describe("a text's marks", () => {
  it("reads back exactly what it writes", () => {
    for (const s of [
      "Plain words, 3 paragraphs.\n\nTwo\nlines.\n\nThree.",
      "**Bold** *italic* __under__ ***both*** and **bo*th*** {plume.max} m",
      "**bold {level}** then *it***alic**",
      "- one\n- two\n\n3. three\n4. four\n\nAfter",
      "{:center}Middle\n\n{:right}End **bold**",
      "One\n\n\\\n\nafter an empty line",
      "5 \\* 3 \\*\\* a\\_b\\_\\_c",
      "\\- not a list\n1\\. nor this",
    ]) expect(writeText(readText(s))).toBe(s);
  });

  it("leaves a lone star and a stray underline as they are", () => {
    expect(readText("3 * 4 ** 5 __ x")).toEqual([{ kind: "p", body: [{ text: "3 * 4 ** 5 __ x" }] }]);
  });

  it("survives any mix of marks, characters and line ends", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const bits = ["a", "b c", " ", "*", "**", "_", "__", "\\", ".", "- ", "1. ", "{x.y}", "{", "(", ")", "#"];
    for (let k = 0; k < 3000; k++) {
      const body = Array.from({ length: 1 + rnd(6) }, () => ({ text: bits[rnd(bits.length)]!, ...(rnd(3) ? {} : { b: true as const }), ...(rnd(3) ? {} : { i: true as const }), ...(rnd(4) ? {} : { u: true as const }) }));
      const once = writeText([{ kind: "p", body }]);
      const words = (s: string) => readText(s).flatMap((p) => (p.kind === "p" ? p.body : [])).map((x) => ("text" in x ? x.text : "code" in x ? `{${x.code}}` : "\n")).join("");
      expect(words(once).trim()).toBe(body.map((x) => x.text).join("").trim());
      expect(writeText(readText(once))).toBe(once);
    }
  });
});

describe("the document", () => {
  it.each(["en", "id"] as const)("holds a template's blocks without changing them (%s)", (l) => {
    const { blocks } = exampleTemplate(l);
    const norm = (list: Block[]) => list.map((b) => JSON.parse(JSON.stringify({ ...b, fill: b.fill, hint: b.hint || undefined, days: b.days || undefined })) as Block);
    expect(norm(toBlocks(toDoc(blocks, HEAD, "template"), "template"))).toEqual(norm(blocks));
  });

  const open = (blocks: Block[], mode: "report" | "template" = "report") => EditorState.create({ doc: toDoc(blocks, HEAD, mode), plugins: [identity(mode, () => new Map(blocks.map((b) => [b.id, b.type])))] });
  const at = (s: EditorState, text: string, end = false) => {
    let pos = -1;
    s.doc.descendants((n, p) => {
      if (n.isText && n.text!.includes(text)) pos = p + n.text!.indexOf(text) + (end ? text.length : 0);
    });
    return s.apply(s.tr.setSelection(TextSelection.create(s.doc, pos)));
  };
  const run = (s: EditorState, ...cs: Command[]) => cs.reduce((x, c) => {
    let out = x;
    expect(c(x, (tr) => (out = x.apply(tr)))).toBe(true);
    return out;
  }, s);
  const type = (s: EditorState, t: string) => s.apply(s.tr.insertText(t));
  const blocks = (s: EditorState, mode: "report" | "template" = "report") => toBlocks(s.doc, mode).map((b) => `${b.type}${b.show ? `:${b.show}` : ""}${b.fill && b.fill !== "standard" ? `!${b.fill}` : ""} ${b.text || b.hint || ""}`);
  const TEXT: Block[] = [{ id: "h", type: "heading", text: "Head" }, { id: "t", type: "text", fill: "standard", text: "One\n\nTwo\n\nThree" }, { id: "q", type: "table", show: "quakes", text: "Counts" }];

  it("starts a text after a heading, and joins them again", () => {
    let s = run(at(open(TEXT), "Head", true), keys.Enter!);
    s = type(s, "New");
    expect(blocks(s)).toEqual(["heading Head", "text New", "text One\n\nTwo\n\nThree", "table:quakes Counts"]);
    s = run(at(s, "New"), keys.Backspace!);
    expect(blocks(s)[0]).toBe("heading HeadNew");
  });

  it("turns a paragraph into a heading and back, keeping its neighbours", () => {
    let s = run(at(open(TEXT), "Two"), setStyle("sub"));
    expect(blocks(s)).toEqual(["heading Head", "text One", "heading:sub Two", "text Three", "table:quakes Counts"]);
    expect(new Set(toBlocks(s.doc, "report").map((b) => b.id)).size).toBe(5);
    s = run(s, setStyle("text"), setAlign("center"));
    expect(blocks(s)[2]).toBe("text {:center}Two");
  });

  it("puts a table or chart where the cursor is, and never inside a caption", () => {
    const s = run(at(open(TEXT), "Two"), insertBlock(figure({ kind: "chart", show: "rain" })));
    expect(blocks(s)).toEqual(["heading Head", "text One\n\nTwo", "chart:rain ", "text Three", "table:quakes Counts"]);
    expect(s.selection).toBeInstanceOf(NodeSelection);
    const c = run(at(open(TEXT), "Counts"), insertBlock(figure({ kind: "chart", show: "rain" })));
    expect(blocks(c).slice(-2)).toEqual(["table:quakes Counts", "chart:rain "]);
  });

  it("makes and ends lists", () => {
    let s = run(at(open(TEXT), "Three", true), toggleList(schema.nodes.bullet_list), keys.Enter!);
    s = run(type(s, "Four"), keys.Enter!, keys.Enter!);
    s = type(s, "Done");
    expect(blocks(s)[1]).toBe("text One\n\nTwo\n\n- Three\n- Four\n\nDone");
  });

  it("moves blocks, and gives a pasted copy an id of its own", () => {
    let s = run(at(open(TEXT), "Head"), moveBlock(1));
    expect(toBlocks(s.doc, "report").map((b) => b.id)).toEqual(["t", "h", "q"]);
    s = s.apply(s.tr.insert(0, s.doc.child(1)));
    const ids = toBlocks(s.doc, "report").map((b) => b.id);
    expect(ids.length).toBe(new Set(ids).size);
  });

  it("lets only the chosen paragraph be written each time", () => {
    const s = run(at(open(TEXT, "template"), "Two"), setFill("write"));
    expect(blocks(s, "template")).toEqual(["heading Head", "text One", "text!write Two", "text Three", "table:quakes Counts"]);
    expect(toBlocks(s.doc, "template")[2]).toMatchObject({ text: "", hint: "Two" });
  });

  it("takes the tick off a confirmed text whose words change, and only then", () => {
    let s = open([{ id: "c", type: "text", fill: "confirm", text: "Stay away", confirmed: true }, ...TEXT]);
    s = type(at(s, "Two"), "x");
    expect(toBlocks(s.doc, "report")[0]!.confirmed).toBe(true);
    s = type(at(s, "Stay"), "x");
    expect(toBlocks(s.doc, "report")[0]!.confirmed).toBeUndefined();
  });

  it("offers blocks after a slash and values after a brace", () => {
    const ask = (t: string) => suggestAt(type(at(open(TEXT), "Two", true), t));
    expect(ask(" /ra")).toMatchObject({ kind: "block", query: "ra" });
    expect(ask("/ra")).toBeNull();
    expect(ask("{plu")).toMatchObject({ kind: "value", query: "plu" });
    expect(ask(" at a@b")).toBeNull();
  });
});

describe("pages", () => {
  const H = PAGE.height - PAGE.top - PAGE.bottom;
  const stride = PAGE.height + PAGE.gap;
  it("move whole what does not fit, with the heading above it", () => {
    const { pushes, pages } = paginate([{ pos: 0, top: 0, bottom: H - 60 }, { pos: 1, top: H - 50, bottom: H - 30, keep: true }, { pos: 2, top: H - 20, bottom: H + 40 }]);
    expect(pages).toBe(2);
    expect([...pushes]).toEqual([[1, stride - (H - 50)]]);
  });
  it("start where a new page is asked for, and count what is longer than one", () => {
    expect([...paginate([{ pos: 0, top: 0, bottom: 10 }, { pos: 1, top: 10, bottom: 10, breakAfter: true }, { pos: 2, top: 20, bottom: 30 }]).pushes]).toEqual([[2, stride - 20]]);
    expect(paginate([{ pos: 0, top: 0, bottom: 20 }]).pages).toBe(1);
  });
});
