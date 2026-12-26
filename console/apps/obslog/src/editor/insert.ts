import { ChartColumn, FileSignature, Heading2, Heading3, ImagePlus, List, ListOrdered, SeparatorHorizontal, Table2, Type } from "lucide-react";
import { CHART_SHOWS, TABLE_SHOWS } from "../api/schemas";
import type { OT } from "../text";
import type { Command } from "prosemirror-state";
import { figure, heading, insertBlock, pageBreak, setStyle, signature, styleOf, toggleList } from "./commands";
import type { MenuItem } from "@openkaldera/ui";
import { schema } from "./schema";
import type { Editor } from "./useEditor";

/** Everything that can be put on the page, for the Insert menu and the "/" list. */
export function blockMenu(t: OT, ed: Editor, clean?: Command): MenuItem[] {
  const add = (c: Command) => () => {
    if (clean) ed.run(clean);
    ed.run(c);
  };
  const styled = (level: "title" | "section" | "sub"): Command => (s, d) => (clean && styleOf(s) === "text" && !s.selection.$from.parent.content.size ? setStyle(level)(s, d) : insertBlock(heading(level))(s, d));
  return [
    { key: "section", icon: Heading2, label: t("style_section"), onSelect: add(styled("section")) },
    { key: "sub", icon: Heading3, label: t("style_sub"), onSelect: add(styled("sub")) },
    { key: "title", icon: Type, label: t("style_title"), onSelect: add(styled("title")) },
    ...(clean ? [
      { key: "ul", icon: List, label: t("bullets"), hint: "-", onSelect: add(toggleList(schema.nodes.bullet_list)) },
      { key: "ol", icon: ListOrdered, label: t("numbers"), hint: "1.", onSelect: add(toggleList(schema.nodes.ordered_list)) },
    ] : []),
    { key: "picture", icon: ImagePlus, label: t("block_picture"), rule: true, onSelect: add(insertBlock(figure({ kind: "picture" }))) },
    ...TABLE_SHOWS.map((show): MenuItem => ({ key: `table-${show}`, icon: Table2, label: t("insertTable", { what: t(`show_${show}`) }), onSelect: add(insertBlock(figure({ kind: "table", show }))) })),
    ...CHART_SHOWS.map((show): MenuItem => ({ key: `chart-${show}`, icon: ChartColumn, label: t("insertChart", { what: t(`show_${show}`) }), onSelect: add(insertBlock(figure({ kind: "chart", show }))) })),
    { key: "signature", icon: FileSignature, label: t("block_signature"), rule: true, onSelect: add(insertBlock(signature)) },
    { key: "break", icon: SeparatorHorizontal, label: t("block_page_break"), onSelect: add(insertBlock(pageBreak)) },
  ];
}
