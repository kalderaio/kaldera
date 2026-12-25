import { useT } from "@openkaldera/app-sdk";
import { Container, Field, Input, Select, Textarea } from "@openkaldera/ui";
import type { WoodAnderson } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { Num, type Edit } from "./fields";

/** How events are typed and how large they are. */
export function Magnitude({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const setWa = (p: Partial<WoodAnderson>) => set((x) => ({ ...x, magnitude: { ...x.magnitude, wa: { ...x.magnitude?.wa, ...p } } }));
  const setMlDistance = (p: { a?: number; b?: number }) =>
    set((x) => {
      const next = { ...x.magnitude?.ml_distance, ...p };
      return { ...x, magnitude: { ...x.magnitude, ml_distance: next.a === undefined && next.b === undefined ? undefined : next } };
    });
  return (
    <Container title={t("magnitudeTitle")} description={t("magnitudeDescription")}>
      <div className="grid grid-cols-2 gap-3">
        <Num label={t("classifierLag")} hint={t("lagHint")} value={d.classification?.lag_s} onChange={(v) => set((x) => ({ ...x, classification: { ...x.classification, lag_s: v } }))} disabled={disabled} step="1" />
        <Field label={t("magnitudeTypes")} hint={t("commaList")}>
          <Input value={(d.magnitude?.types ?? []).join(", ")} disabled={disabled} onChange={(e) => set((x) => ({ ...x, magnitude: { ...x.magnitude, types: e.target.value.split(/[\s,]+/).filter(Boolean) } }))} />
        </Field>
        <div className="col-span-2">
          <Field label={t("magnitudeStreams")} hint={t("magnitudeStreamsHint")}>
            <Textarea
              rows={2}
              className="font-mono text-xs"
              value={(d.magnitude?.streams ?? []).join("\n")}
              disabled={disabled}
              onChange={(e) => set((x) => ({ ...x, magnitude: { ...x.magnitude, streams: e.target.value.split(/[\s,]+/).filter(Boolean) } }))}
            />
          </Field>
        </div>
        <div className="col-span-2 grid grid-cols-1 items-start gap-3 sm:grid-cols-3">
          <Num label={t("mlConstant")} hint={t("mlHint")} value={d.magnitude?.ml_constant} onChange={(v) => set((x) => ({ ...x, magnitude: { ...x.magnitude, ml_constant: v } }))} disabled={disabled} />
          <Num label={t("mlDistanceA")} hint={t("mlDistanceHint")} value={d.magnitude?.ml_distance?.a} onChange={(v) => setMlDistance({ a: v })} disabled={disabled} />
          <Num label={t("mlDistanceB")} value={d.magnitude?.ml_distance?.b} onChange={(v) => setMlDistance({ b: v })} disabled={disabled} />
        </div>
        <div className="col-span-2 grid grid-cols-2 items-start gap-3 sm:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))]">
          <Field label={t("waAmplitude")} hint={t("waHint")}>
            <Select
              value={d.magnitude?.wa?.amplitude ?? "zero-to-peak"}
              disabled={disabled}
              onChange={(e) => setWa({ amplitude: e.target.value as "zero-to-peak" | "peak-to-peak" })}
              options={[
                { value: "zero-to-peak", label: t("waZeroToPeak") },
                { value: "peak-to-peak", label: t("waPeakToPeak") },
              ]}
            />
          </Field>
          <Num label={t("waA")} value={d.magnitude?.wa?.a} onChange={(v) => setWa({ a: v })} disabled={disabled} />
          <Num label={t("waB")} value={d.magnitude?.wa?.b} onChange={(v) => setWa({ b: v })} disabled={disabled} />
          <Num label={t("waC")} value={d.magnitude?.wa?.c} onChange={(v) => setWa({ c: v })} disabled={disabled} />
        </div>
      </div>
    </Container>
  );
}
