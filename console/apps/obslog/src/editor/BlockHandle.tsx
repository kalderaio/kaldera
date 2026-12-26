/** The handle beside the block under the pointer: drag it to move the block, or open it for what else can be done. */
import { useEffect, useState, type RefObject } from "react";
import { ArrowDown, ArrowUp, Copy, GripVertical, Trash2 } from "lucide-react";
import { NodeSelection } from "prosemirror-state";
import { useOT } from "../text";
import { duplicateBlock, moveBlock, removeBlock } from "./commands";
import { Menu } from "@openkaldera/ui";
import { schema } from "./schema";
import { key } from "./Toolbar";
import type { Editor } from "./useEditor";

export function BlockHandle({ ed, sheet, zoom }: { ed: Editor; sheet: RefObject<HTMLDivElement | null>; zoom: number }) {
  const t = useOT();
  const [at, setAt] = useState<{ pos: number; top: number } | null>(null);
  const [held, setHeld] = useState(false);
  const view = ed.view;
  useEffect(() => {
    const el = sheet.current;
    if (!el || !view || held) return;
    const move = (e: MouseEvent) => {
      let found: { pos: number; top: number } | null = null;
      view.state.doc.forEach((_, pos) => {
        const dom = view.nodeDOM(pos);
        if (found || !(dom instanceof HTMLElement)) return;
        const r = dom.getBoundingClientRect();
        if (e.clientY > r.bottom + 4) return;
        const pushed = parseFloat(dom.dataset.push ?? "0") * zoom;
        if (e.clientY < r.top + pushed - 8) return;
        found = { pos, top: (r.top + pushed - el.getBoundingClientRect().top) / zoom };
      });
      setAt((was) => (found && was && was.pos === (found as typeof was).pos && was.top === (found as typeof was).top ? was : found ?? was));
    };
    const out = () => setAt(null);
    el.addEventListener("mousemove", move);
    el.addEventListener("mouseleave", out);
    return () => {
      el.removeEventListener("mousemove", move);
      el.removeEventListener("mouseleave", out);
    };
  }, [view, sheet, zoom, held]);
  const node = at && ed.state?.doc.nodeAt(at.pos);
  if (!view || !at || !node) return null;
  const fixed = node.type === schema.nodes.letterhead && ed.mode === "report";
  if (fixed) return null;
  return (
    <div className="absolute start-[7mm] z-10" style={{ top: at.top }}>
      <Menu
        label={t("blockMenu")}
        onOpenChange={setHeld}
        className="flex h-6 w-5 cursor-grab items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg active:cursor-grabbing"
        buttonProps={{
          draggable: true,
          onDragStart: (e) => {
            const sel = NodeSelection.create(view.state.doc, at.pos);
            view.dispatch(view.state.tr.setSelection(sel));
            const slice = sel.content();
            const dom = view.nodeDOM(at.pos);
            e.dataTransfer.clearData();
            e.dataTransfer.setData("text/html", " ");
            e.dataTransfer.effectAllowed = "move";
            if (dom instanceof HTMLElement) e.dataTransfer.setDragImage(dom, 0, 0);
            view.dragging = { slice, move: true };
          },
        }}
        items={[
          { key: "up", icon: ArrowUp, label: t("blockUp"), hint: key("Alt+Shift+↑"), disabled: at.pos === 0, onSelect: () => ed.run(moveBlock(-1, at.pos)) },
          { key: "down", icon: ArrowDown, label: t("blockDown"), hint: key("Alt+Shift+↓"), disabled: at.pos + node.nodeSize >= view.state.doc.content.size, onSelect: () => ed.run(moveBlock(1, at.pos)) },
          { key: "copy", icon: Copy, label: t("blockCopy"), disabled: node.type === schema.nodes.letterhead, onSelect: () => ed.run(duplicateBlock(at.pos)) },
          { key: "del", icon: Trash2, label: t(ed.mode === "report" ? "blockLeaveOut" : "blockRemove"), danger: true, rule: true, onSelect: () => { setAt(null); ed.run(removeBlock(at.pos)); } },
        ]}
      >
        <GripVertical aria-hidden className="size-4" />
      </Menu>
    </div>
  );
}
