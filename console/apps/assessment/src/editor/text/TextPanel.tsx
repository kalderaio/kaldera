/**
 * The report's text in both languages (Bahasa Indonesia first, as published) and the proposed level. Read-only once
 * submitted, or for those who may not write.
 */
import { useState } from "react";
import clsx from "clsx";
import { useT } from "@openkaldera/app-sdk";
import { FormField, Tabs, Textarea } from "@openkaldera/ui";
import type { AssessmentText, Level } from "../../api/schemas";
import { assessmentMessages } from "../../messages";
import { LevelPicker } from "./LevelPicker";

const FIELDS = [
  { key: "summary", label: "fieldSummary", hint: "fieldSummaryHint", rows: 5 },
  { key: "interpretation", label: "fieldInterpretation", hint: "fieldInterpretationHint", rows: 5 },
  { key: "recommendations", label: "fieldRecommendations", hint: "fieldRecommendationsHint", rows: 4 },
] as const;

type Lang = "id" | "en";

export function TextPanel({ text, onField, readOnly, currentLevel }: { text: AssessmentText; onField: <K extends keyof AssessmentText>(k: K, v: AssessmentText[K]) => void; readOnly: boolean; currentLevel: Level | null }) {
  const t = useT(assessmentMessages);
  const [lang, setLang] = useState<Lang>("id");
  const filled = (l: Lang) => FIELDS.filter((f) => text[`${f.key}_${l}`].trim()).length;
  const tab = (l: Lang, label: string) => `${label} (${filled(l)}/${FIELDS.length})`;
  return (
    <div className="flex flex-col gap-5">
      <div>
        <Tabs label={t("languageTabs")} panelId="report-text" value={lang} onChange={setLang} tabs={[{ id: "id", label: tab("id", "Bahasa Indonesia") }, { id: "en", label: tab("en", "English") }]} />
        <div role="tabpanel" id="report-text" aria-labelledby={`report-text-tab-${lang}`} lang={lang} className="flex flex-col gap-4 pt-4">
          {FIELDS.map((f) => {
            const k = `${f.key}_${lang}` as const;
            return (
              <FormField key={k} label={t(f.label)} description={t(f.hint)} stretch>
                <Textarea rows={f.rows} value={text[k]} readOnly={readOnly} onChange={(e) => onField(k, e.target.value)} className={clsx(readOnly && "bg-surface-2")} />
              </FormField>
            );
          })}
        </div>
      </div>
      <LevelPicker current={currentLevel} value={text.level} onChange={(l) => onField("level", l)} disabled={readOnly} />
    </div>
  );
}
