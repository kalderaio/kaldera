/** What can be set about the block the cursor is in: what a table shows, how wide a photo is, how a text starts in each report. */
import type { ReactNode } from "react";
import { NodeSelection } from "prosemirror-state";
import { Button, Checkbox, FormField, Input, MultiSelect, Select } from "@openkaldera/ui";
import { CHART_SHOWS, FILLS, TABLE_SHOWS, type Fill, type ReportDocument } from "../api/schemas";
import { PictureButton } from "../document/PictureButton";
import { useOT } from "../text";
import { here, setAttrs, setFill } from "./commands";
import { valueName } from "./names";
import { schema } from "./schema";
import type { Editor } from "./useEditor";

const N = schema.nodes;

export function BlockOptions({ ed, doc }: { ed: Editor; doc: ReportDocument }) {
  const t = useOT();
  const sel = ed.state?.selection;
  const code = sel instanceof NodeSelection && sel.node.type === N.value ? (sel.node.attrs.code as string) : null;
  return (
    <>
      {code && (
        <Section title={valueName(t, code, doc)} note={t("insertValueHint")}>
          <div>
            <Button size="sm" onClick={() => ed.run((s, d) => (d?.(s.tr.insertText(doc.values[code] ?? "")), true))} disabled={doc.values[code] === undefined}>{t("valueToText")}</Button>
          </div>
        </Section>
      )}
      <OwnOptions ed={ed} doc={doc} />
    </>
  );
}

function OwnOptions({ ed, doc }: { ed: Editor; doc: ReportDocument }) {
  const t = useOT();
  const at = ed.state && here(ed.state);
  if (!at) return null;
  const set = (attrs: Record<string, unknown>) => ed.view && setAttrs(at.pos, attrs)(ed.view.state, ed.view.dispatch);
  const a = at.node.attrs;
  if (at.node.type === N.prose && ed.mode === "template") {
    return (
      <Section title={t("thisText")}>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-semibold text-fg">{t("fFill")}</legend>
          {FILLS.map((f: Fill) => (
            <label key={f} className="flex cursor-pointer items-start gap-2 rounded-md border border-line p-2 text-sm has-checked:border-accent has-checked:bg-accent-soft">
              <input type="radio" name="fill" className="mt-0.5 accent-accent" checked={a.fill === f} onChange={() => ed.run(setFill(f))} />
              <span><span className="block font-medium text-fg">{t(`fill_${f}`)}</span><span className="block text-xs text-fg-muted">{t(`fill_${f}_hint`)}</span></span>
            </label>
          ))}
        </fieldset>
        {a.fill === "write" && <p className="text-sm text-fg-muted">{t("writeNote")}</p>}
        {a.fill === "confirm" && (
          <FormField stretch label={t("fHint")}>
            <Input value={a.hint as string} maxLength={500} onChange={(e) => set({ hint: e.target.value })} />
          </FormField>
        )}
      </Section>
    );
  }
  if (at.node.type !== N.figure) return null;
  if (a.kind === "picture") {
    return (
      <Section title={t("block_picture")}>
        {ed.mode === "report" && <PictureButton label={t(a.picture ? "changePicture" : "choosePicture")} onPicture={(picture) => set({ picture })} />}
        <FormField label={t("fWidth")}>
          <Select width="auto" value={String(a.width)} onChange={(e) => set({ width: Number(e.target.value) })} options={[{ value: "0", label: t("widthOwn") }, ...[...new Set([25, 50, 75, 100, ...(a.width ? [a.width as number] : [])])].sort((x, y) => x - y).map((w) => ({ value: String(w), label: `${w}%` }))]} />
        </FormField>
      </Section>
    );
  }
  const shows = a.kind === "table" ? TABLE_SHOWS : CHART_SHOWS;
  const ids = a.lines as string[];
  const known = new Set(doc.lines.map((l) => l.id));
  return (
    <Section title={t(a.kind === "table" ? "block_table" : "block_chart")}>
      <FormField label={t("fShow")}>
        <Select value={a.show as string} onChange={(e) => set({ show: e.target.value, ...(e.target.value === "lines" ? {} : { lines: [] }) })} options={shows.map((s) => ({ value: s, label: t(`show_${s}`) }))} />
      </FormField>
      {a.show === "lines" && (
        <FormField label={t("fLines")} description={doc.lines.length ? undefined : t("linesAfterPreview")}>
          <MultiSelect label={t("fLines")} max={12} value={ids} onChange={(v) => set({ lines: v })} options={[...doc.lines.map((l) => ({ value: l.id, label: l.title || l.id })), ...ids.filter((id) => !known.has(id)).map((id) => ({ value: id, label: id }))]} />
        </FormField>
      )}
      {a.kind === "chart" && (a.show === "quakes" || a.show === "lines") && (
        <>
          <Checkbox checked={!a.days} onChange={(on) => set({ days: on ? 0 : 90 })}>{t("daysOfPeriod")}</Checkbox>
          {!!a.days && (
            <FormField label={t("fDays")} description={t("fDaysHint")}>
              <Input type="number" min={1} max={180} value={a.days as number} onChange={(e) => set({ days: Math.min(180, Math.max(1, Math.round(Number(e.target.value) || 1))) })} />
            </FormField>
          )}
        </>
      )}
    </Section>
  );
}

export function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-line p-4">
      <div>
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
        {note && <p className="mt-0.5 text-xs text-fg-muted">{note}</p>}
      </div>
      {children}
    </section>
  );
}
