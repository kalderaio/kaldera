/** Keeps a report's document saved while it is written, a moment after the typing stops. */
import { useEffect, useRef, useState } from "react";
import { ApiError } from "@openkaldera/sdk";
import { useUpdateReport } from "../api/hooks";
import type { Block, Report } from "../api/schemas";
import { changesFrom, withLeftOut } from "../document/changes";

export type SaveState = "saved" | "waiting" | "saving" | "failed" | "conflict";
const PAUSE = 2000;

export function useAutosave(r: Report, start: Block[], onSaved: (r: Report) => void) {
  const update = useUpdateReport();
  const [saved, setSaved] = useState(r.document!.blocks);
  const [blocks, setBlocks] = useState(start);
  const [state, setState] = useState<SaveState>("saved");
  const [error, setError] = useState<Error | null>(null);
  const now = useRef({ saved, blocks, revision: r.revision, running: null as Promise<boolean> | null, stopped: false });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { mutateAsync } = update;

  const flush = async (): Promise<boolean> => {
    clearTimeout(timer.current);
    const x = now.current;
    if (x.running && !(await x.running)) return false;
    if (x.stopped) return false;
    const document = changesFrom(x.saved, x.blocks);
    if (!document) {
      setState("saved");
      return true;
    }
    setState("saving");
    x.running = mutateAsync({ id: r.id, input: { revision: x.revision, document } }).then(
      (next) => {
        x.revision = next.revision;
        x.saved = next.document!.blocks;
        setSaved(x.saved);
        setError(null);
        setState(changesFrom(x.saved, x.blocks) ? "waiting" : "saved");
        onSaved(next);
        return true;
      },
      (e: Error) => {
        const conflict = e instanceof ApiError && e.status === 409;
        x.stopped = conflict;
        setError(e);
        setState(conflict ? "conflict" : "failed");
        return false;
      },
    );
    const ok = await x.running;
    x.running = null;
    return ok;
  };
  const flushNow = useRef(flush);
  flushNow.current = flush;

  const change = (onPage: Block[]) => {
    const x = now.current;
    x.blocks = withLeftOut(x.saved, onPage);
    setBlocks(x.blocks);
    if (x.stopped) return;
    setState("waiting");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushNow.current(), PAUSE);
  };
  /** Takes over what the server made of the report, such as after its data was read again. */
  const adopt = (next: Report) => {
    now.current.revision = next.revision;
    now.current.saved = next.document!.blocks;
    setSaved(next.document!.blocks);
  };

  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => {
      if (changesFrom(now.current.saved, now.current.blocks)) e.preventDefault();
    };
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("beforeunload", leave);
      if (timer.current) void flushNow.current();
    };
  }, []);

  return { blocks, saved, state, error, change, flush, adopt, dirty: !!changesFrom(saved, blocks) };
}
