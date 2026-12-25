/**
 * The editor's state: the text as typed (kept apart from the server's copy until saved), whether it differs, and
 * the actions that change the assessment, each with the version it applies to. A step taken with unsaved text
 * saves the text first, so "Submit" never submits an older text than the one on screen.
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { applyAssessment, AssessmentConflict, saveText, step as runStep, type Step } from "../api/assessments";
import { TEXT_FIELDS, textOf, type Assessment, type AssessmentText } from "../api/schemas";

export function sameText(a: AssessmentText, b: AssessmentText): boolean {
  return a.level === b.level && TEXT_FIELDS.every((k) => a[k] === b[k]);
}

export function useEditor(server: Assessment | undefined) {
  const qc = useQueryClient();
  const [text, setText] = useState<AssessmentText | null>(server ? textOf(server) : null);
  const [busy, setBusy] = useState<Step | "save" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState<{ current: Assessment; retry: Step | "save"; comment: string } | null>(null);
  const loadedId = useRef<string | null>(null);

  // A different assessment (or the first load) resets the text; a newer version of the same one keeps what is typed.
  useEffect(() => {
    if (!server) return;
    if (loadedId.current !== server.id) {
      loadedId.current = server.id;
      setText(textOf(server));
    }
  }, [server]);

  const dirty = !!server && !!text && server.status === "draft" && !sameText(text, textOf(server));

  // Leaving the tab with unsaved text asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const apply = (a: Assessment) => {
    qc.setQueryData(["events", "assessments", "one", a.id], a);
    applyAssessment(qc, a);
  };

  const run = async (what: Step | "save", comment = "", base?: Assessment) => {
    if (!server || !text) return;
    setBusy(what);
    setError(null);
    try {
      let cur = base ?? server;
      if ((what === "save" || dirty) && cur.status === "draft") {
        cur = await saveText(cur, text);
        apply(cur);
      }
      if (what !== "save") {
        cur = await runStep(cur, what, comment);
        apply(cur);
      }
      setText(textOf(cur));
    } catch (e) {
      if (e instanceof AssessmentConflict) setConflict({ current: e.current, retry: what, comment });
      else setError(e);
    } finally {
      setBusy(null);
    }
  };

  return {
    text,
    setField: <K extends keyof AssessmentText>(k: K, v: AssessmentText[K]) => setText((t) => (t ? { ...t, [k]: v } : t)),
    dirty,
    busy,
    error,
    setError,
    conflict,
    run,
    /** Take the other person's version and drop what was typed. */
    loadTheirs: () => {
      if (!conflict) return;
      apply(conflict.current);
      setText(textOf(conflict.current));
      setConflict(null);
    },
    /** Apply what is on screen over their version. */
    overwrite: () => {
      if (!conflict) return;
      const c = conflict;
      setConflict(null);
      void run(c.retry, c.comment, c.current);
    },
    dismissConflict: () => setConflict(null),
  };
}

export type Editor = ReturnType<typeof useEditor>;
