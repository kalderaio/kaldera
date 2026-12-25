import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { formatDateTime } from "@openkaldera/i18n";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { ApiError } from "@openkaldera/sdk";
import { Button, ConfirmDialog, Container, Field, Flashbar, Input, Select, Toggle } from "@openkaldera/ui";
import { useDeleteCamera, useSaveCamera, type CameraBody, type DomeCamera, type Roi } from "./api";
import { domeMessages, type en } from "./messages";
import { newBody, problems } from "./model";

type T = (key: keyof typeof en, values?: Record<string, string | number>) => string;
const numOr = (s: string, d: number) => (s.trim() === "" || !Number.isFinite(Number(s)) ? d : Number(s));
const toPct = (v: number) => Math.round(v * 1000) / 10;

function Num({ label, value, onChange, disabled, step = "any", pct = false }: { label: string; value: number; onChange: (v: number) => void; disabled: boolean; step?: string; pct?: boolean }) {
  return (
    <Field label={pct ? `${label} (%)` : label}>
      <Input type="number" inputMode="decimal" step={step} value={pct ? toPct(value) : value} disabled={disabled} onChange={(e) => onChange(pct ? numOr(e.target.value, toPct(value)) / 100 : numOr(e.target.value, value))} />
    </Field>
  );
}

/**
 * A tracked camera's settings: what it looks at and how far, the dome's foot and the regions (the same as dragged on
 * the still), and the detection levels. Saves with the version edited; a conflict asks to reload.
 */
export function Editor({
  camera,
  draft,
  setDraft,
  volcanoes,
  can,
  reason,
  drawing,
  setDrawing,
  onReload,
}: {
  camera: DomeCamera;
  draft: CameraBody;
  setDraft: (b: CameraBody) => void;
  volcanoes: { value: string; label: string }[];
  can: boolean;
  reason?: string;
  drawing: boolean;
  setDrawing: (v: boolean) => void;
  onReload: () => void;
}) {
  const t = useT(domeMessages);
  const notify = useNotify();
  const save = useSaveCamera();
  const del = useDeleteCamera();
  const [conflict, setConflict] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const off = !can;
  const changed = JSON.stringify(draft) !== JSON.stringify(bodyKeyed(camera));
  const issues = problems(draft);
  const set = (p: Partial<CameraBody>) => setDraft({ ...draft, ...p });
  const setRoi = (i: number, p: Partial<Roi>) => set({ rois: draft.rois.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  const levels = (k: keyof CameraBody["levels"], v: number) => set({ levels: { ...draft.levels, [k]: v } });
  const bl = draft.baseline;

  const onSave = () =>
    save.mutate(
      { sid: camera.sid, version: camera.version, body: draft },
      {
        onSuccess: (c) => {
          setConflict(false);
          notify({ type: "success", header: t("saved", { version: c.version }) });
        },
        onError: (e) => (e instanceof ApiError && e.status === 409 ? setConflict(true) : notify({ type: "error", header: t("saveFailed"), content: e.message })),
      },
    );
  const onDelete = () =>
    del.mutate(
      { sid: camera.sid, version: camera.version },
      {
        onSuccess: () => {
          setConfirm(false);
          notify({ type: "success", header: t("removed") });
        },
        onError: (e) => {
          setConfirm(false);
          if (e instanceof ApiError && e.status === 409) setConflict(true);
          else notify({ type: "error", header: t("removeFailed"), content: e.message });
        },
      },
    );

  return (
    <Container
      title={t("editTitle")}
      description={camera.updated_at ? t("versionLine", { version: camera.version, who: camera.updated_by, when: formatDateTime(camera.updated_at) }) : undefined}
      actions={
        <Button size="sm" variant="ghost" disabled={off} disabledReason={reason} onClick={() => setConfirm(true)}>
          <Trash2 aria-hidden className="size-4" />
          {t("remove")}
        </Button>
      }
    >
      <div className="grid gap-5">
        {conflict && (
          <Flashbar tone="bad" title={t("conflict")}>
            <span className="me-2">{t("conflictHint")}</span>
            <Button
              size="sm"
              onClick={() => {
                setConflict(false);
                onReload();
              }}
            >
              {t("reload")}
            </Button>
          </Flashbar>
        )}
        {camera.error && <Flashbar tone="warn" title={t("problemTitle")}>{camera.error}</Flashbar>}
        <p className="text-sm text-fg-muted">{t("editHint")}</p>

        <section aria-label={t("baselineTitle")} className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-subheading text-fg">{t("baselineTitle")}</h3>
            <Button size="sm" variant="ghost" disabled={off} disabledReason={reason} onClick={() => set({ baseline: bl ? null : newBody(draft.volcano, "", false).baseline })}>
              {bl ? t("removeBaseline") : t("addBaseline")}
            </Button>
          </div>
          {bl ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {(["x0", "y0", "x1", "y1", "search"] as const).map((k) => (
                <Num key={k} pct label={t(`b_${k}`)} step="0.1" value={bl[k]} disabled={off} onChange={(v) => set({ baseline: { ...bl, [k]: Math.max(0, Math.min(1, v)) } })} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-fg-muted">{t("noBaseline")}</p>
          )}
        </section>

        <section aria-label={t("roisTitle")} className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-subheading text-fg">{t("roisTitle")}</h3>
            <Button size="sm" variant={drawing ? "primary" : "secondary"} aria-pressed={drawing} disabled={off || draft.rois.length >= 12} disabledReason={reason} onClick={() => setDrawing(!drawing)}>
              <Plus aria-hidden className="size-4" />
              {t("addRoi")}
            </Button>
          </div>
          {drawing && <p className="text-sm text-accent">{t("drawHint")}</p>}
          {draft.rois.length === 0 ? <p className="text-sm text-fg-muted">{t("noRois")}</p> : <RoiTable rois={draft.rois} off={off} t={t} setRoi={setRoi} remove={(i) => set({ rois: draft.rois.filter((_, j) => j !== i) })} />}
        </section>

        <section aria-label={t("geometryTitle")} className="grid gap-2">
          <h3 className="type-subheading text-fg">{t("geometryTitle")}</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label={t("f_label")}>
              <Input value={draft.label} maxLength={80} disabled={off} onChange={(e) => set({ label: e.target.value })} />
            </Field>
            <Field label={t("f_volcano")}>
              <Select options={withCurrent(volcanoes, draft.volcano)} value={draft.volcano} disabled={off} onChange={(e) => set({ volcano: e.target.value })} />
            </Field>
            <Field label={t("f_kind")}>
              <Select options={(["visible", "thermal"] as const).map((k) => ({ value: k, label: t(`kind_${k}`) }))} value={draft.kind} disabled={off} onChange={(e) => set({ kind: e.target.value as CameraBody["kind"] })} />
            </Field>
            <Field label={t("f_sky")}>
              <Select options={(["bright", "dark"] as const).map((k) => ({ value: k, label: t(`sky_${k}`) }))} value={draft.sky} disabled={off} onChange={(e) => set({ sky: e.target.value as CameraBody["sky"] })} />
            </Field>
            <Num label={t("f_distance_m")} value={draft.distance_m} disabled={off} onChange={(v) => set({ distance_m: v })} />
            <Num label={t("f_hfov_deg")} value={draft.hfov_deg} disabled={off} onChange={(v) => set({ hfov_deg: v })} />
            <Num label={t("f_profile_every_min")} step="1" value={draft.profile_every_min} disabled={off} onChange={(v) => set({ profile_every_min: Math.round(v) })} />
            <Num label={t("f_link_window_s")} value={draft.link_window_s} disabled={off} onChange={(v) => set({ link_window_s: v })} />
          </div>
          <Toggle checked={draft.enabled} disabled={off} description={off ? reason : undefined} onChange={(v) => set({ enabled: v })}>
            {t("f_enabled")}
          </Toggle>
        </section>

        <section aria-label={t("levelsTitle")} className="grid gap-2">
          <h3 className="type-subheading text-fg">{t("levelsTitle")}</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(["change", "min_changed", "glow", "min_hot_px"] as const).map((k) => (
              <Num key={k} label={t(`f_${k}`)} step={k === "min_changed" ? "0.001" : "1"} value={draft.levels[k]} disabled={off} onChange={(v) => levels(k, v)} />
            ))}
          </div>
        </section>

        {issues.length > 0 && (
          <ul className="grid gap-1 text-sm text-bad" aria-live="polite">
            {issues.map((p) => (
              <li key={p}>{t(`problem_${p}`)}</li>
            ))}
          </ul>
        )}
        <div className="sticky bottom-0 -mx-5 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-5 py-3">
          {changed && <span className="me-auto text-sm font-medium text-warn">{t("unsaved", { n: countDiff(bodyKeyed(camera), draft) })}</span>}
          <Button variant="ghost" disabled={!changed} onClick={() => setDraft(bodyKeyed(camera))}>
            {t("reset")}
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={off || !changed || issues.length > 0} disabledReason={off ? reason : undefined} onClick={onSave}>
            {t("save")}
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        title={t("removeTitle", { label: camera.label || camera.sid })}
        description={t("removeBody")}
        confirmLabel={t("remove")}
        cancelLabel={t("cancel")}
        busy={del.isPending}
        onConfirm={onDelete}
        onCancel={() => setConfirm(false)}
      />
    </Container>
  );
}

function RoiTable({ rois, off, t, setRoi, remove }: { rois: Roi[]; off: boolean; t: T; setRoi: (i: number, p: Partial<Roi>) => void; remove: (i: number) => void }) {
  const head = "px-1 py-1.5 text-start font-normal";
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[40rem] text-sm">
        <thead className="text-xs text-fg-muted">
          <tr>
            <th className={head}>{t("roiId")}</th>
            <th className={head}>{t("roiName")}</th>
            <th className={head}>{t("roiKind")}</th>
            {(["x", "y", "w", "h"] as const).map((k) => (
              <th key={k} className={head}>
                {t(`roi_${k}`)} (%)
              </th>
            ))}
            <th className={head}>
              <span className="sr-only">{t("remove")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rois.map((r, i) => {
            const name = r.name || r.id;
            return (
              <tr key={i} className="border-t border-line">
                <td className="p-1">
                  <Input aria-label={t("roiField", { name, field: t("roiId") })} className="w-20" value={r.id} disabled={off} onChange={(e) => setRoi(i, { id: e.target.value })} />
                </td>
                <td className="p-1">
                  <Input aria-label={t("roiField", { name, field: t("roiName") })} className="min-w-0" value={r.name} maxLength={60} disabled={off} onChange={(e) => setRoi(i, { name: e.target.value })} />
                </td>
                <td className="p-1">
                  <Select
                    aria-label={t("roiField", { name, field: t("roiKind") })}
                    options={(["rockfall", "incandescence"] as const).map((k) => ({ value: k, label: t(`kind_${k}`) }))}
                    value={r.kind}
                    disabled={off}
                    onChange={(e) => setRoi(i, { kind: e.target.value as Roi["kind"] })}
                  />
                </td>
                {(["x", "y", "w", "h"] as const).map((k) => (
                  <td key={k} className="p-1">
                    <Input
                      aria-label={t("roiField", { name, field: t(`roi_${k}`) })}
                      className="w-20"
                      type="number"
                      inputMode="decimal"
                      step="0.1"
                      value={toPct(r[k])}
                      disabled={off}
                      onChange={(e) => setRoi(i, { [k]: Math.max(0, Math.min(1, numOr(e.target.value, toPct(r[k])) / 100)) })}
                    />
                  </td>
                ))}
                <td className="p-1 text-end">
                  <Button size="sm" variant="ghost" iconOnly disabled={off} aria-label={t("removeRoi", { name })} onClick={() => remove(i)}>
                    <Trash2 aria-hidden className="size-4" />
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The settings in the same key order as a draft, so the two compare as text. */
export function bodyKeyed(c: DomeCamera): CameraBody {
  return {
    volcano: c.volcano,
    label: c.label,
    kind: c.kind,
    enabled: c.enabled,
    baseline: c.baseline ? { x0: c.baseline.x0, y0: c.baseline.y0, x1: c.baseline.x1, y1: c.baseline.y1, search: c.baseline.search } : null,
    sky: c.sky,
    distance_m: c.distance_m,
    hfov_deg: c.hfov_deg,
    rois: c.rois.map((r) => ({ id: r.id, name: r.name, kind: r.kind, x: r.x, y: r.y, w: r.w, h: r.h })),
    levels: { change: c.levels.change, min_changed: c.levels.min_changed, glow: c.levels.glow, min_hot_px: c.levels.min_hot_px },
    profile_every_min: c.profile_every_min,
    link_window_s: c.link_window_s,
  };
}

function countDiff(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a && b && typeof a === "object" && typeof b === "object") {
    let n = 0;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) n += countDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
    return n;
  }
  return 1;
}

const withCurrent = (opts: { value: string; label: string }[], v: string) => (v && !opts.some((o) => o.value === v) ? [{ value: v, label: v }, ...opts] : opts);

/** An untracked still stream: pick the volcano, then start tracking with the service's defaults (version 0). */
export function StartTracking({ sid, label, thermal, volcanoes, can, reason }: { sid: string; label: string; thermal: boolean; volcanoes: { value: string; label: string }[]; can: boolean; reason?: string }) {
  const t = useT(domeMessages);
  const notify = useNotify();
  const save = useSaveCamera();
  const [volcano, setVolcano] = useState(volcanoes[0]?.value ?? "");
  const [name, setName] = useState(label);
  const [kind, setKind] = useState<CameraBody["kind"]>(thermal ? "thermal" : "visible");
  return (
    <Container title={t("startTitle")} description={t("startHint")}>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
        <Field label={t("f_volcano")}>
          <Select options={volcanoes} value={volcano} placeholder={volcanoes.length ? undefined : "—"} disabled={!can} onChange={(e) => setVolcano(e.target.value)} />
        </Field>
        <Field label={t("f_label")}>
          <Input value={name} maxLength={80} disabled={!can} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("f_kind")}>
          <Select width="auto" options={(["visible", "thermal"] as const).map((k) => ({ value: k, label: t(`kind_${k}`) }))} value={kind} disabled={!can} onChange={(e) => setKind(e.target.value as CameraBody["kind"])} />
        </Field>
        <Button
          variant="primary"
          loading={save.isPending}
          disabled={!can || !volcano}
          disabledReason={!can ? reason : undefined}
          onClick={() =>
            save.mutate(
              { sid, version: 0, body: newBody(volcano, name, kind === "thermal") },
              {
                onSuccess: () => notify({ type: "success", header: t("started") }),
                onError: (e) => notify({ type: "error", header: t("saveFailed"), content: e.message }),
              },
            )
          }
        >
          {t("start")}
        </Button>
      </div>
    </Container>
  );
}
