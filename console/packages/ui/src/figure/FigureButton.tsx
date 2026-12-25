import { Check, Download, Loader2 } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import { IconButton, type ButtonSize } from "../primitives/Button";
import { captureSvg, figureName, holdsFigure, inLightColours, saveBlob, svgToPng, type FigureSvg } from "./capture";

const ROOT = "section, [data-figure-root]";
const LIGHT_KEY = "kal.figure.light";
const canCopy = () => typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;

function storedLight(): boolean {
  try {
    return localStorage.getItem(LIGHT_KEY) !== "no";
  } catch {
    return true;
  }
}

/**
 * Copies or saves the chart it stands next to, for slides and reports. It takes the nearest section (a card or a panel) or
 * element marked data-figure-root,
 * or `target`, and shows only once that holds a chart, unless `always` is set.
 */
export function FigureButton({ title, target, always = false, size = "sm" }: { title: string; target?: RefObject<HTMLElement | null>; always?: boolean; size?: ButtonSize }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const [shown, setShown] = useState(always);
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const [light, setLight] = useState(storedLight);
  const [state, setState] = useState<"idle" | "busy" | "copied" | "saved" | "failed">("idle");
  const root = () => target?.current ?? anchor.current?.closest<HTMLElement>(ROOT) ?? null;

  useEffect(() => {
    if (shown) return;
    const el = target?.current ?? anchor.current?.closest<HTMLElement>(ROOT);
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      timer = undefined;
      if (holdsFigure(el)) setShown(true);
    };
    const later = () => (timer ??= setTimeout(look, 200));
    later();
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(later);
    mo?.observe(el, { childList: true, subtree: true });
    return () => {
      mo?.disconnect();
      clearTimeout(timer);
    };
  }, [shown, target]);

  const open = at !== null;
  const close = (focus = true) => {
    setAt(null);
    if (focus) button.current?.focus();
  };
  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const n = e.target as Node;
      if (!menu.current?.contains(n) && !button.current?.contains(n)) setAt(null);
    };
    const gone = () => setAt(null);
    document.addEventListener("mousedown", away);
    window.addEventListener("resize", gone);
    window.addEventListener("scroll", gone, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("resize", gone);
      window.removeEventListener("scroll", gone, true);
    };
  }, [open]);
  useEffect(() => {
    if (state === "idle" || state === "busy") return;
    const timer = setTimeout(() => setState("idle"), state === "failed" ? 6000 : 2500);
    return () => clearTimeout(timer);
  }, [state]);

  const draw = async (): Promise<FigureSvg> => {
    const el = root();
    if (!el) throw new Error("no figure");
    const note = `${target ? `${title} · ` : ""}${document.title} · ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;
    return light ? inLightColours(() => captureSvg(el, note)) : captureSvg(el, note);
  };
  const run = async (how: "copy" | "png" | "svg") => {
    close();
    setState("busy");
    try {
      const name = figureName(title, new Date());
      if (how === "copy") {
        // The promise goes in at once: browsers allow writing to the clipboard only straight after the click.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": draw().then(svgToPng) })]);
      } else {
        const f = await draw();
        saveBlob(`${name}.${how}`, how === "png" ? await svgToPng(f) : new Blob([f.text], { type: "image/svg+xml" }));
      }
      setState(how === "copy" ? "copied" : "saved");
    } catch {
      setState("failed");
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    const all = [...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (i + 1) % all.length, ArrowUp: (i - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    all[to]?.focus();
  };
  const toggle = () => {
    if (open) return close();
    const r = button.current!.getBoundingClientRect();
    setAt({ top: Math.min(r.bottom + 4, Math.max(8, window.innerHeight - 190)), right: Math.max(8, document.documentElement.clientWidth - r.right) });
  };
  const flip = () => {
    setLight(!light);
    try {
      localStorage.setItem(LIGHT_KEY, light ? "no" : "yes");
    } catch {
      // Not remembered; it still applies on this page.
    }
  };

  const item = "flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-start text-sm text-fg hover:bg-surface-2 focus:bg-surface-2 focus:outline-none";
  const said = { idle: "", busy: "", copied: "figureCopied", saved: "figureSaved", failed: "figureFailed" } as const;
  return (
    <span ref={anchor} data-figure-skip className="relative inline-flex shrink-0 items-center empty:hidden">
      {shown && (
        <>
          <IconButton
            ref={button}
            size={size}
            icon={state === "busy" ? Loader2 : state === "copied" || state === "saved" ? Check : Download}
            label={format(uiMessages, "figureMenu", { title })}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            aria-busy={state === "busy" || undefined}
            onClick={toggle}
          />
          <span role="status" className={state === "failed" ? "absolute end-0 top-full z-20 mt-1 w-56 rounded-md border border-line bg-surface px-2 py-1 text-xs text-bad shadow-card" : "sr-only"}>
            {said[state] && format(uiMessages, said[state])}
          </span>
        </>
      )}
      {at &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="menu"
            aria-label={format(uiMessages, "figureMenu", { title })}
            onKeyDown={onKeyDown}
            style={{ position: "fixed", top: at.top, right: at.right }}
            className="z-50 w-60 rounded-lg border border-line bg-surface p-1 shadow-card"
          >
            {canCopy() && (
              <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => void run("copy")}>
                {format(uiMessages, "figureCopy")}
              </button>
            )}
            <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => void run("png")}>
              {format(uiMessages, "figurePng")}
            </button>
            <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => void run("svg")}>
              {format(uiMessages, "figureSvg")}
            </button>
            <button type="button" role="menuitemcheckbox" aria-checked={light} tabIndex={-1} className={`${item} border-t border-line`} onClick={flip}>
              <span aria-hidden className="inline-flex size-4 items-center justify-center rounded border border-control">
                {light && <Check className="size-3" />}
              </span>
              {format(uiMessages, "figureLight")}
            </button>
          </div>,
          document.body,
        )}
    </span>
  );
}
