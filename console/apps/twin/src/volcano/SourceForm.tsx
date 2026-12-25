import { formatNumber } from "@openkaldera/app-sdk";
import { Button, Card, CardHeader, Field, Input, SegmentedControl } from "@openkaldera/ui";
import type { SceneSource, SourceInput, SourceOut } from "./api";
import { useTT } from "../shared/condition";

const MOGI = ["east_km", "north_km", "depth_km", "dv_m3_per_yr"] as const;
const OKADA = ["east_km", "north_km", "depth_km", "strike_deg", "dip_deg", "length_km", "width_km", "strike_slip_m_per_yr", "dip_slip_m_per_yr", "opening_m_per_yr"] as const;
type Param = (typeof OKADA)[number] | "dv_m3_per_yr";

export type SourceFormValue = { kind: "mogi" | "okada" } & Record<Param, string>;

const LABEL: Record<Param, keyof TTKeys> = {
  east_km: "fEast",
  north_km: "fNorth",
  depth_km: "fDepth",
  dv_m3_per_yr: "fDv",
  strike_deg: "fStrike",
  dip_deg: "fDip",
  length_km: "fLength",
  width_km: "fWidth",
  strike_slip_m_per_yr: "fStrikeSlip",
  dip_slip_m_per_yr: "fDipSlip",
  opening_m_per_yr: "fOpening",
};
type TTKeys = Record<"fEast" | "fNorth" | "fDepth" | "fDv" | "fStrike" | "fDip" | "fLength" | "fWidth" | "fStrikeSlip" | "fDipSlip" | "fOpening", string>;

const STEP: Record<Param, string> = { east_km: "0.1", north_km: "0.1", depth_km: "0.1", dv_m3_per_yr: "100000", strike_deg: "5", dip_deg: "5", length_km: "0.1", width_km: "0.1", strike_slip_m_per_yr: "0.05", dip_slip_m_per_yr: "0.05", opening_m_per_yr: "0.05" };

const OKADA_DEFAULTS = { strike_deg: "135", dip_deg: "80", length_km: "2", width_km: "1.5", strike_slip_m_per_yr: "0", dip_slip_m_per_yr: "0", opening_m_per_yr: "0.3" };

export function defaultForm(preferred: SceneSource | null): SourceFormValue {
  return {
    kind: "mogi",
    east_km: preferred ? String(+(preferred.e_m / 1000).toFixed(3)) : "0",
    north_km: preferred ? String(+(preferred.n_m / 1000).toFixed(3)) : "0",
    depth_km: preferred ? String(+preferred.depth_km.toFixed(3)) : "2",
    dv_m3_per_yr: preferred ? String(Math.round(preferred.dv_m3_per_yr)) : "1000000",
    ...OKADA_DEFAULTS,
  };
}

/** A form from a source: a saved run's, or the preferred model's. */
export function formFromSource(s: SourceOut | SceneSource): SourceFormValue {
  if ("e_m" in s) return defaultForm(s);
  const v = (x: number | null, d: string) => (x === null ? d : String(x));
  return {
    kind: s.kind,
    east_km: String(s.east_km),
    north_km: String(s.north_km),
    depth_km: String(s.depth_km),
    dv_m3_per_yr: v(s.dv_m3_per_yr, "1000000"),
    strike_deg: v(s.strike_deg, OKADA_DEFAULTS.strike_deg),
    dip_deg: v(s.dip_deg, OKADA_DEFAULTS.dip_deg),
    length_km: v(s.length_km, OKADA_DEFAULTS.length_km),
    width_km: v(s.width_km, OKADA_DEFAULTS.width_km),
    strike_slip_m_per_yr: v(s.strike_slip_m_per_yr, "0"),
    dip_slip_m_per_yr: v(s.dip_slip_m_per_yr, "0"),
    opening_m_per_yr: v(s.opening_m_per_yr, "0"),
  };
}

export type FormError = "fErrNumber" | "fErrPosition" | "fErrDepth" | "fErrDv" | "fErrStrike" | "fErrDip" | "fErrSize" | "fErrSlip" | "fErrNoSlip" | "fErrAboveGround";

/** The source a form describes, or the first rule it breaks (the service's own rules). */
export function sourceFromForm(f: SourceFormValue): { source: SourceInput | null; error: FormError | null } {
  const fields = f.kind === "mogi" ? MOGI : OKADA;
  const n: Partial<Record<Param, number>> = {};
  for (const k of fields) {
    const v = Number(f[k]);
    if (f[k].trim() === "" || !Number.isFinite(v)) return { source: null, error: "fErrNumber" };
    n[k] = v;
  }
  const bad = (error: FormError) => ({ source: null, error });
  if (Math.abs(n.east_km!) > 50 || Math.abs(n.north_km!) > 50) return bad("fErrPosition");
  if (n.depth_km! < 0.05 || n.depth_km! > 30) return bad("fErrDepth");
  if (f.kind === "mogi") {
    if (n.dv_m3_per_yr === 0 || Math.abs(n.dv_m3_per_yr!) > 1e10) return bad("fErrDv");
    return { source: { kind: "mogi", east_km: n.east_km!, north_km: n.north_km!, depth_km: n.depth_km!, dv_m3_per_yr: n.dv_m3_per_yr! }, error: null };
  }
  if (n.strike_deg! < 0 || n.strike_deg! > 360) return bad("fErrStrike");
  if (n.dip_deg! < 0 || n.dip_deg! > 90) return bad("fErrDip");
  if (n.length_km! < 0.01 || n.length_km! > 50 || n.width_km! < 0.01 || n.width_km! > 50) return bad("fErrSize");
  const slips = [n.strike_slip_m_per_yr!, n.dip_slip_m_per_yr!, n.opening_m_per_yr!];
  if (slips.some((s) => Math.abs(s) > 100)) return bad("fErrSlip");
  if (slips.every((s) => s === 0)) return bad("fErrNoSlip");
  if (n.depth_km! - (Math.sin((n.dip_deg! * Math.PI) / 180) * n.width_km!) / 2 < 0) return bad("fErrAboveGround");
  return {
    source: {
      kind: "okada", east_km: n.east_km!, north_km: n.north_km!, depth_km: n.depth_km!, strike_deg: n.strike_deg!, dip_deg: n.dip_deg!, length_km: n.length_km!, width_km: n.width_km!,
      strike_slip_m_per_yr: n.strike_slip_m_per_yr!, dip_slip_m_per_yr: n.dip_slip_m_per_yr!, opening_m_per_yr: n.opening_m_per_yr!,
    },
    error: null,
  };
}

/** The source's kind and parameters, with a small drawing of what each kind is. */
export function SourceForm({ value, onChange, error, preferred, onPreferred }: { value: SourceFormValue; onChange: (v: SourceFormValue) => void; error: FormError | null; preferred: SceneSource | null; onPreferred: () => void }) {
  const t = useTT();
  const fields = value.kind === "mogi" ? MOGI : OKADA;
  return (
    <Card className="min-w-0 self-start">
      <CardHeader title={t("fSourceTitle")} description={value.kind === "mogi" ? t("fMogiHint") : t("fOkadaHint")} />
      <div className="flex flex-col gap-4 px-4 pb-4">
        <SegmentedControl label={t("fKind")} value={value.kind} onChange={(kind) => onChange({ ...value, kind })} options={[{ value: "mogi", label: t("fKindMogi") }, { value: "okada", label: t("fKindOkada") }]} />
        <KindSketch kind={value.kind} />
        <div className="grid grid-cols-2 gap-3">
          {fields.map((k) => (
            <Field key={k} label={t(LABEL[k])}>
              <Input type="number" inputMode="decimal" step={STEP[k]} value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
            </Field>
          ))}
        </div>
        {value.kind === "mogi" && Number.isFinite(Number(value.dv_m3_per_yr)) && (
          <p className="text-xs text-fg-muted">{t("fDvWords", { v: formatNumber(Number(value.dv_m3_per_yr) / 1e6, { maximumFractionDigits: 2 }) })}</p>
        )}
        {error && <p role="alert" className="text-sm text-bad">{t(error)}</p>}
        <Button variant="secondary" onClick={onPreferred}>{preferred ? t("fFromPreferred") : t("fReset")}</Button>
      </div>
    </Card>
  );
}

/** A point source swelling at depth, or a tilted rectangle opening and slipping. */
function KindSketch({ kind }: { kind: "mogi" | "okada" }) {
  const t = useTT();
  return (
    <svg viewBox="0 0 300 110" role="img" aria-label={kind === "mogi" ? t("fSketchMogi") : t("fSketchOkada")} className="block h-auto w-full rounded-lg bg-surface-2">
      <path d="M0 34 L110 20 Q150 6 190 20 L300 34 V110 H0Z" fill="var(--c-surface)" />
      <path d="M0 34 L110 20 Q150 6 190 20 L300 34" fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.5} />
      {kind === "mogi" ? (
        <g>
          <circle cx={150} cy={72} r={14} fill="var(--c-bad)" fillOpacity={0.3} stroke="var(--c-bad)" strokeWidth={1.5} />
          {[0, 60, 120, 180, 240, 300].map((a) => {
            const r = (a * Math.PI) / 180;
            return <line key={a} x1={150 + 17 * Math.cos(r)} y1={72 + 17 * Math.sin(r)} x2={150 + 27 * Math.cos(r)} y2={72 + 27 * Math.sin(r)} stroke="var(--c-bad)" strokeWidth={1.4} />;
          })}
          <line x1={150} y1={14} x2={150} y2={56} stroke="var(--c-fg-muted)" strokeDasharray="3 3" />
        </g>
      ) : (
        <g>
          <path d="M120 48 L190 48 L172 98 L102 98 Z" fill="var(--c-bad)" fillOpacity={0.25} stroke="var(--c-bad)" strokeWidth={1.5} />
          <line x1={120} y1={48} x2={190} y2={48} stroke="var(--c-bad)" strokeWidth={3} />
          <path d="M146 73 l-10 -4 M146 73 l10 4" stroke="var(--c-bad)" strokeWidth={1.6} />
        </g>
      )}
    </svg>
  );
}
