/** The document's desk: a bar with its name and actions, the toolbar, the outline, the pages, and a pane for what needs attention. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { clsx } from "clsx";
import { ArrowLeft, PanelRight } from "lucide-react";
import { IconButton, useLargeScreen, useSmallScreen } from "@openkaldera/ui";
import type { Block, ReportDocument } from "../api/schemas";
import { useAddPicture } from "../api/hooks";
import { plain } from "../document/marks";
import "../document/paper.css";
import { pictureData } from "../document/shrink";
import { WORDS } from "../document/words";
import { fmt, useOT } from "../text";
import { BlockHandle } from "./BlockHandle";
import { PAGE } from "./plugins";
import { schema, type Mode } from "./schema";
import { SuggestList } from "./SuggestList";
import { Toolbar, type Zoom } from "./Toolbar";
import { useEditor, type DocData, type Editor } from "./useEditor";

type Props = {
  mode: Mode;
  editable: boolean;
  data: DocData;
  known: Block[];
  onChange: (blocks: Block[], letterhead: ReportDocument["letterhead"] | null) => void;
  notice?: ReactNode;
  side?: (ed: Editor) => ReactNode;

  sideLabel: string;
  /** Changes when the data was read again: words that must be confirmed anew lose their tick. */
  dataKey?: number;
};

/** The frame around either view of a document: its name, its state and what can be done with it. */
export function DeskFrame({ back, backLabel, name, meta, tabs, actions, children }: { back: string; backLabel: string; name: ReactNode; meta?: ReactNode; tabs?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col lg:h-[calc(100dvh-3rem)]">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-3 py-2">
        <Link to={back} aria-label={backLabel} title={backLabel} className="flex size-8 shrink-0 items-center justify-center rounded-control text-fg-muted hover:bg-surface-2 hover:text-fg">
          <ArrowLeft aria-hidden className="size-4" />
        </Link>
        <div className="min-w-0 flex-1 basis-64">
          {name}
          {meta && <div className="flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">{meta}</div>}
        </div>
        {tabs}
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function DocumentDesk({ mode, editable, data, known, onChange, notice, side, sideLabel, dataKey = 0 }: Props) {
  const t = useOT();
  const { doc, report } = data;
  const small = useSmallScreen();
  const large = useLargeScreen();
  const canvas = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const [chosen, setChosen] = useState<Zoom>("fit");
  const [sideOpen, setSideOpen] = useState(true);
  const [pictureError, setPictureError] = useState("");
  const add = useAddPicture();
  const paged = !small;
  const zoom = !paged ? 1 : chosen === "fit" ? (room ? Math.min(1, Math.max(0.4, (room - 32) / PAGE.width)) : 1) : chosen;

  useEffect(() => {
    const el = canvas.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => setRoom(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const onFiles = async (files: File[], put: (picture: string) => void) => {
    setPictureError("");
    for (const f of files) {
      try {
        put((await add.mutateAsync(await pictureData(f))) as string);
      } catch (e) {
        setPictureError(e instanceof Error && e.message !== "unreadable" ? e.message : t("pictureUnreadable"));
      }
    }
  };
  const ed = useEditor({ mode, editable, data, known, zoom, paged, onChange, onFiles });
  const fresh = useRef(known);
  fresh.current = known;
  useEffect(() => {
    if (!dataKey || !ed.view) return;
    const tr = ed.view.state.tr;
    const undone = new Set(fresh.current.filter((b) => b.fill === "confirm" && !b.confirmed).map((b) => b.id));
    ed.view.state.doc.forEach((n, pos) => {
      if (n.attrs.confirmed && undone.has(n.attrs.id as string)) tr.setNodeMarkup(pos, null, { ...n.attrs, confirmed: false });
    });
    if (tr.docChanged) ed.view.dispatch(tr.setMeta("addToHistory", false));
  }, [dataKey, ed.view]);
  const askValue = () => ed.run((s, d) => (d?.(s.tr.insertText("{").scrollIntoView()), true));

  const text = ed.state?.doc;
  const count = useMemo(() => (text ? (text.textBetween(0, text.content.size, " ", " x ").match(/[\p{L}\p{N}][\p{L}\p{N}.,'’-]*/gu) ?? []).length : 0), [text]);
  const heads = useMemo(() => {
    const out: { id: string; text: string; level: string }[] = [];
    text?.forEach((n) => {
      if (n.type === schema.nodes.heading && n.content.size) out.push({ id: n.attrs.id as string, level: n.attrs.level as string, text: plain(n.textBetween(0, n.content.size, undefined, (l) => l.type.spec.leafText?.(l) ?? ""), doc.values) });
    });
    return out;
  }, [text, doc.values]);
  const at = ed.state?.selection.from ?? 0;
  const current = useMemo(() => {
    let id = "";
    text?.forEach((n, pos) => {
      if (pos <= at && n.type === schema.nodes.heading) id = n.attrs.id as string;
    });
    return id;
  }, [text, at]);
  const pane = side?.(ed);
  const height = ed.pages * PAGE.height + (ed.pages - 1) * PAGE.gap;

  return (
    <>
      {editable && <Toolbar ed={ed} zoom={chosen} onZoom={paged ? setChosen : undefined} onValue={askValue} />}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {heads.length > 0 && (
          <nav aria-label={t("outline")} className="hidden w-52 shrink-0 overflow-y-auto border-e border-line bg-surface p-3 2xl:block">
            <h2 className="mb-2 px-2 text-xs font-semibold text-fg-muted">{t("outline")}</h2>
            <ul className="flex flex-col gap-0.5">
              {heads.map((h) => (
                <li key={h.id}>
                  <button type="button" aria-current={h.id === current || undefined} onClick={() => ed.goTo(h.id)} className={clsx("w-full truncate rounded-md px-2 py-1 text-start text-sm hover:bg-surface-2", h.level === "sub" && "ps-5", h.id === current ? "bg-accent-soft font-medium text-accent" : "text-fg-muted")}>
                    {h.text}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <div ref={canvas} tabIndex={-1} className="relative min-h-0 flex-1 bg-canvas md:overflow-auto">
            {(notice || pictureError) && (
              <div className="mx-auto flex max-w-[210mm] flex-col gap-2 p-3">
                {notice}
                {pictureError && <p role="alert" className="text-sm text-bad">{pictureError}</p>}
              </div>
            )}
            <div className={paged ? "mx-auto w-fit px-4 py-5" : ""}>
              <div ref={sheet} className={clsx("light-paper relative", !paged && "border-y border-line bg-white px-4 py-5")} style={paged ? { width: PAGE.width, minHeight: height, zoom } : undefined}>
                {paged && Array.from({ length: ed.pages }, (_, i) => <PageSheet key={i} n={i + 1} of={ed.pages} doc={doc} draft={mode === "report" && report.status !== "signed"} />)}
                <div style={paged ? { paddingInline: PAGE.side, paddingTop: PAGE.top, paddingBottom: PAGE.bottom } : undefined}>
                  <div ref={ed.mount} />
                </div>
                {editable && paged && <BlockHandle ed={ed} sheet={sheet} zoom={zoom} />}
              </div>
            </div>
          </div>
          <footer className="flex shrink-0 items-center gap-3 border-t border-line bg-surface px-3 py-1 text-xs text-fg-muted">
            {paged && <span>{t("pageCount", { count: ed.pages })}</span>}
            <span>{t("wordCount", { count, n: fmt.num(count) })}</span>
            {editable && <span className="hidden md:inline">{t("editorTip")}</span>}
            {pane && large && <span className="ms-auto"><IconButton icon={PanelRight} label={t(sideOpen ? "hidePane" : "showPane", { pane: sideLabel })} aria-expanded={sideOpen} onClick={() => setSideOpen(!sideOpen)} /></span>}
          </footer>
        </div>
        {pane && (sideOpen || !large) && (
          <aside aria-label={sideLabel} className="border-t border-line bg-surface lg:w-80 lg:shrink-0 lg:overflow-y-auto lg:border-s lg:border-t-0">
            {pane}
          </aside>
        )}
      </div>
      {ed.portals}
      {editable && <SuggestList ed={ed} doc={doc} />}
    </>
  );
}

function PageSheet({ n, of, doc, draft }: { n: number; of: number; doc: ReportDocument; draft: boolean }) {
  const w = WORDS[doc.language];
  return (
    <div aria-hidden className="absolute inset-x-0 border border-line bg-white text-[8pt] text-[#444] shadow-card" style={{ top: (n - 1) * (PAGE.height + PAGE.gap), height: PAGE.height }}>
      {draft && <span className="absolute top-[7mm] end-[20mm]">{w.draft}</span>}
      <span className="absolute bottom-[8mm] start-[20mm] max-w-[130mm] truncate">{doc.footer}</span>
      <span className="absolute bottom-[8mm] end-[20mm]">{`${w.page} ${n} ${w.of} ${of}`}</span>
    </div>
  );
}

