import { useState, type FormEvent, type RefObject } from "react";
import { Link } from "react-router";
import { Button, Card, CardHeader, Input, SegmentedControl } from "@openkaldera/ui";
import { useAddNote, type Note } from "./api";
import type { Happening, Kind } from "./model";
import { useET, volcanoLink, type Clock } from "./shared";

const FIRST = 12;
const TONE: Record<Kind, string> = { seen: "text-fg", alarm: "text-bad", sent: "text-ok", decision: "text-warn", detected: "text-info" };

export function Happened({ items, since, missing, volcano, canNote, clock, inputRef }: { items: Happening[]; since: number; missing: string; volcano: string; canNote: boolean; clock: Clock; inputRef: RefObject<HTMLInputElement | null> }) {
  const t = useET();
  const [shown, setShown] = useState(FIRST);
  return (
    <Card className="flex flex-col md:absolute md:inset-0">
      <CardHeader title={t("happened")} actions={<Link to={volcanoLink("/obslog", volcano)} className="text-sm text-link hover:underline">{t("fullLog")}</Link>} />
      {canNote && <NoteForm volcano={volcano} inputRef={inputRef} />}
      {missing && <p className="border-b border-line px-4 py-2 text-sm text-warn">{t("happenedMissing", { parts: missing })}</p>}
      {items.length === 0 ? (
        <p className="px-4 py-3 text-sm text-fg-muted">{t("happenedNone", { time: clock(since) })}</p>
      ) : (
        <ul tabIndex={0} aria-label={t("happened")} className="min-h-0 flex-1 divide-y divide-line focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent md:overflow-y-auto">
          {items.slice(0, shown).map((h) => (
            <li key={h.id} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2 px-4 py-2">
              <time dateTime={h.at} className="text-xs font-semibold leading-5 tabular-nums text-fg">{clock(h.at)}</time>
              <div className="min-w-0">
                <p className="break-words text-sm text-fg">{h.text}</p>
                <p className="text-xs text-fg-muted">
                  <span className={`font-semibold ${TONE[h.kind]}`}>{t(`kind_${h.kind}`)}</span>
                  {h.who && ` · ${h.who}`}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {items.length > shown && (
        <div className="border-t border-line p-2 text-center">
          <Button size="sm" variant="ghost" onClick={() => setShown((n) => n + 30)}>{t("happenedMore", { count: Math.min(30, items.length - shown) })}</Button>
        </div>
      )}
    </Card>
  );
}

function NoteForm({ volcano, inputRef }: { volcano: string; inputRef: RefObject<HTMLInputElement | null> }) {
  const t = useET();
  const [kind, setKind] = useState<Note["kind"]>("seen");
  const [text, setText] = useState("");
  const add = useAddNote(volcano);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() && !add.isPending) add.mutate({ kind, text: text.trim() }, { onSuccess: () => setText("") });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <label htmlFor="eruption-note" className="text-sm font-medium text-fg">{t("noteLabel")}</label>
      <Input id="eruption-note" ref={inputRef} value={text} maxLength={500} autoComplete="off" className="max-sm:h-11" onChange={(e) => { setText(e.target.value); if (add.isSuccess) add.reset(); }} />
      <div className="flex items-center justify-between gap-2">
        <SegmentedControl label={t("noteKind")} value={kind} onChange={setKind} options={[{ value: "seen", label: t("noteSeen") }, { value: "decided", label: t("noteDecided") }]} />
        <Button type="submit" className="max-sm:h-11" loading={add.isPending}>{t("noteAdd")}</Button>
      </div>
      <p role="status" className="text-xs text-ok empty:hidden">{add.isSuccess ? t("noteAdded") : ""}</p>
      {add.error && <p role="alert" className="text-sm font-medium text-bad">{t("noteFailed", { message: add.error.message })}</p>}
    </form>
  );
}
