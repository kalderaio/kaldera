/**
 * Writing an observation, made for a phone at the post: big choices instead of typing, the drawing of what the post
 * sees updating as it is filled, and the camera frame nearest the time attached as the photo.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { Minus, Plus, Trash2 } from "lucide-react";
import { inputZone, useDisplayZone, useNotify } from "@openkaldera/app-sdk";
import { AssistantDraftNotice, useAssistantDraft, type AssistantDraftState } from "@openkaldera/sdk";
import { Alert, Button, Card, ConfirmDialog, ErrorState, FormField, IconButton, Input, Loading, PageHeader, Select, Textarea } from "@openkaldera/ui";
import { useDeleteEntry, useEntry, usePosts, useSaveEntry, useVolcanoes } from "../api/hooks";
import { ACTIVITY_KINDS, GLOWS, INTENSITIES, PLUME_COLOURS, SOUNDS, SUMMITS, VISIBILITIES, WEATHERS, type Activity, type Entry, type EntryInput } from "../api/schemas";
import { CheckChips, RadioChips } from "../shared/Chips";
import { DirectionPicker } from "../shared/DirectionPicker";
import { FramePicker } from "../shared/Frames";
import { op } from "../shared/paths";
import { fmt, useOT } from "../text";
import { VolcanoView } from "../visual/VolcanoView";
import { entryFromDraft } from "./assistantDraft";

const blank = (post: string): EntryInput => ({
  post_id: post,
  observed_at: new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString(),
  weather: "clear",
  visibility: "good",
  visibility_km: null,
  summit: "clear",
  plume: { observed: false, colour: "", intensity: "", height_m: null, drift: "" },
  activity: [],
  incandescence: "none",
  sounds: [],
  notes: "",
  frames: [],
});

export function EntryPage() {
  const t = useOT();
  const { id = "" } = useParams();
  const editing = useEntry(id || null);
  const assistant = useAssistantDraft("obslog_entry");
  const fromAssistant = !id && assistant.id ? assistant : null;
  if ((id && editing.isPending) || fromAssistant?.loading) return <Loading label={t("loading")} />;
  if (id && editing.isError) return <ErrorState error={editing.error} onRetry={() => editing.refetch()} />;
  return <EntryForm key={id || "new"} id={id || null} initial={editing.data ?? null} assistant={fromAssistant} />;
}

const inputOf = (e: Entry): EntryInput => ({
  post_id: e.post_id,
  observed_at: e.observed_at,
  weather: e.weather,
  visibility: e.visibility,
  visibility_km: e.visibility_km,
  summit: e.summit,
  plume: e.plume,
  activity: e.activity,
  incandescence: e.incandescence,
  sounds: e.sounds,
  notes: e.notes,
  frames: e.frames,
});

function EntryForm({ id, initial, assistant }: { id: string | null; initial: Entry | null; assistant: AssistantDraftState | null }) {
  const t = useOT();
  const notify = useNotify();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const posts = usePosts();
  const save = useSaveEntry();
  const del = useDeleteEntry();
  const [v, setV] = useState<EntryInput>(() => (initial ? inputOf(initial) : blank(params.get("post") ?? "")));
  const filled = useRef(false);
  // The assistant's draft fills the new form once the posts are known; saving stays the person's.
  useEffect(() => {
    if (!assistant?.draft || !posts.data || filled.current) return;
    filled.current = true;
    const ids = posts.data.filter((p) => p.active).map((p) => p.id);
    setV((x) => entryFromDraft(assistant.draft!.fields, x, ids));
  }, [assistant?.draft, posts.data]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const active = useMemo(() => (posts.data ?? []).filter((p) => p.active || p.id === v.post_id), [posts.data, v.post_id]);
  const post = active.find((p) => p.id === v.post_id) ?? null;
  const volcanoes = useVolcanoes();
  const zone = inputZone(useDisplayZone(volcanoes.data?.find((x) => x.id === post?.volcano)?.timezone));
  useEffect(() => {
    if (!v.post_id && active[0]) setV((x) => (x.post_id ? x : { ...x, post_id: active[0]!.id }));
  }, [active, v.post_id]);

  const set = (patch: Partial<EntryInput>) => setV((x) => ({ ...x, ...patch }));
  const setPlume = (patch: Partial<EntryInput["plume"]>) => setV((x) => ({ ...x, plume: { ...x.plume, ...patch } }));
  const setActivity = (i: number, patch: Partial<Activity>) => setV((x) => ({ ...x, activity: x.activity.map((a, k) => (k === i ? { ...a, ...patch } : a)) }));
  const back = () => navigate(post ? op(`?volcano=${encodeURIComponent(post.volcano)}`) : op());
  const locked = !!initial?.signed;
  const missingColour = v.plume.observed && !v.plume.colour;

  const submit = () => {
    const input = id ? (({ post_id: _p, ...rest }) => rest)(v) : v;
    save.mutate(
      { id, input },
      {
        onSuccess: () => {
          notify({ type: "success", header: t(id ? "entrySaved" : "entryAdded") });
          back();
        },
      },
    );
  };

  if (posts.isPending) return <Loading label={t("loading")} />;
  if (posts.isError) return <ErrorState error={posts.error} onRetry={() => posts.refetch()} />;

  return (
    <>
      <PageHeader title={t(id ? "editEntryTitle" : "newEntryTitle")} description={t("entryDescription")} />
      {locked && <Alert type="info">{t("entryLocked")}</Alert>}
      {assistant && (
        <div className="mb-4">
          <AssistantDraftNotice state={assistant} />
        </div>
      )}
      <form
        className="grid gap-4 pb-24 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="order-2 flex flex-col gap-4 lg:order-1">
          <Card className="flex flex-col gap-4 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label={t("fPost")}>
                <Select value={v.post_id} disabled={!!id} onChange={(e) => set({ post_id: e.target.value })} options={active.map((p) => ({ value: p.id, label: p.display_name }))} />
              </FormField>
              <FormField label={zone.label(t("fObservedAt"))}>
                <Input type="datetime-local" value={zone.show(v.observed_at)} onChange={(e) => zone.iso(e.target.value) && set({ observed_at: zone.iso(e.target.value) })} />
              </FormField>
            </div>
            <RadioChips legend={t("fWeather")} value={v.weather} onChange={(weather) => set({ weather })} options={WEATHERS.map((w) => ({ value: w, label: t(`weather_${w}`) }))} />
            <RadioChips legend={t("fVisibility")} value={v.visibility} onChange={(visibility) => set({ visibility })} options={VISIBILITIES.map((w) => ({ value: w, label: t(`visibility_${w}`) }))} />
            <RadioChips legend={t("fSummit")} value={v.summit} onChange={(summit) => set({ summit })} columns={3} options={SUMMITS.map((w) => ({ value: w, label: t(`summit_${w}`) }))} />
          </Card>

          <Card className="flex flex-col gap-4 p-4">
            <RadioChips
              legend={t("fPlume")}
              value={v.plume.observed ? "yes" : "no"}
              columns={2}
              onChange={(x) => setPlume(x === "yes" ? { observed: true, colour: v.plume.colour || "white", intensity: v.plume.intensity || "thin" } : { observed: false })}
              options={[
                { value: "no", label: t("plumeNo") },
                { value: "yes", label: t("plumeYes") },
              ]}
            />
            {v.plume.observed && (
              <>
                <RadioChips legend={t("fPlumeColour")} value={v.plume.colour} onChange={(colour) => setPlume({ colour })} options={PLUME_COLOURS.map((c) => ({ value: c, label: t(`colour_${c}`) }))} />
                <RadioChips legend={t("fIntensity")} value={v.plume.intensity} columns={3} onChange={(intensity) => setPlume({ intensity })} options={INTENSITIES.map((c) => ({ value: c, label: t(`intensity_${c}`) }))} />
                <div className="flex flex-wrap items-start gap-6">
                  <Stepper label={t("fPlumeHeight")} hint={t("fPlumeHeightHint")} value={v.plume.height_m} step={50} max={20000} onChange={(height_m) => setPlume({ height_m })} unit={t("unitM")} />
                  <DirectionPicker legend={t("fDrift")} value={v.plume.drift} allowVertical onChange={(drift) => setPlume({ drift })} />
                </div>
              </>
            )}
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-fg">{t("fActivity")}</h2>
              <Button size="sm" onClick={() => set({ activity: [...v.activity, { kind: "avalanche", direction: "SW", runout_m: 1000, count: 1, place: "" }] })} disabled={v.activity.length >= 30}>
                <Plus aria-hidden className="size-4" />
                {t("addActivity")}
              </Button>
            </div>
            {v.activity.length === 0 && <p className="text-sm text-fg-muted">{t("noActivity")}</p>}
            {v.activity.map((a, i) => (
              <fieldset key={i} className="rounded-lg border border-line p-3">
                <legend className="px-1 text-sm font-semibold text-fg">{t("activityN", { n: i + 1 })}</legend>
                <div className="flex flex-col gap-3">
                  <RadioChips legend={t("fKind")} value={a.kind} columns={3} onChange={(kind) => setActivity(i, { kind })} options={ACTIVITY_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} />
                  <div className="flex flex-wrap items-start gap-6">
                    <DirectionPicker legend={t("fDirection")} value={a.direction} onChange={(direction) => setActivity(i, { direction })} />
                    <div className="flex flex-col gap-3">
                      <Stepper label={t("fRunout")} value={a.runout_m} step={100} max={20000} onChange={(runout_m) => setActivity(i, { runout_m })} unit={t("unitM")} />
                      <Stepper label={t("fCount")} value={a.count} step={1} min={1} max={500} onChange={(count) => setActivity(i, { count: count ?? 1 })} />
                    </div>
                  </div>
                  <FormField label={t("fPlace")} description={t("fPlaceHint")}>
                    <Input value={a.place} maxLength={80} onChange={(e) => setActivity(i, { place: e.target.value })} />
                  </FormField>
                  <div>
                    <Button size="sm" variant="ghost" onClick={() => set({ activity: v.activity.filter((_, k) => k !== i) })}>
                      <Trash2 aria-hidden className="size-4" />
                      {t("removeActivity")}
                    </Button>
                  </div>
                </div>
              </fieldset>
            ))}
          </Card>

          <Card className="flex flex-col gap-4 p-4">
            <RadioChips legend={t("fGlow")} value={v.incandescence} onChange={(incandescence) => set({ incandescence })} options={GLOWS.map((g) => ({ value: g, label: t(`glowShort_${g}`) }))} />
            <CheckChips legend={t("fSounds")} values={v.sounds} onChange={(sounds) => set({ sounds })} options={SOUNDS.map((s) => ({ value: s, label: t(`sound_${s}`) }))} />
            <FormField label={t("fNotes")}>
              <Textarea rows={3} maxLength={2000} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />
            </FormField>
            <FramePicker at={v.observed_at} frames={v.frames} onChange={(frames) => set({ frames })} preferred={post?.camera_sid || undefined} />
          </Card>
        </div>

        <div className="order-1 lg:order-2">
          <Card className="lg:sticky lg:top-4">
            <div className="px-4 pt-3">
              <h2 className="text-sm font-semibold text-fg">{t("previewTitle")}</h2>
              <p className="text-xs text-fg-muted">{post ? t("previewHint", { post: post.display_name, time: fmt.dateTime(v.observed_at) }) : t("choosePost")}</p>
            </div>
            <div className="px-2 pb-2">{post && <VolcanoView postName={post.display_name} azimuth={post.view_azimuth_deg} view={v} height={240} />}</div>
          </Card>
        </div>

        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-surface/95 px-4 py-3 backdrop-blur lg:static lg:order-3 lg:col-span-2 lg:border-0 lg:bg-transparent lg:p-0">
          {save.isError && (
            <div className="mb-2">
              <ErrorState error={save.error} />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" size="lg" loading={save.isPending} disabled={locked || !v.post_id || missingColour} disabledReason={missingColour ? t("needColour") : locked ? t("entryLocked") : undefined}>
              {t(id ? "saveEntry" : "addEntry")}
            </Button>
            <Button size="lg" onClick={back}>
              {t("cancel")}
            </Button>
            {id && !locked && (
              <IconButton label={t("deleteEntry")} icon={Trash2} variant="danger" size="lg" onClick={() => setConfirmDelete(true)} className="ms-auto" />
            )}
          </div>
        </div>
      </form>
      <ConfirmDialog
        open={confirmDelete}
        title={t("deleteEntryTitle")}
        description={t("deleteEntryBody")}
        confirmLabel={t("deleteEntry")}
        cancelLabel={t("cancel")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() =>
          del.mutate(id!, {
            onSuccess: () => {
              notify({ type: "success", header: t("entryDeleted") });
              back();
            },
          })
        }
      />
    </>
  );
}

function Stepper({ label, hint, value, step, min = 0, max, unit, onChange }: { label: string; hint?: string; value: number | null; step: number; min?: number; max: number; unit?: string; onChange: (v: number | null) => void }) {
  const t = useOT();
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return (
    <FormField label={label} description={hint}>
      <div className="flex items-center gap-1.5">
        <IconButton label={t("less", { what: label })} icon={Minus} variant="secondary" size="lg" onClick={() => onChange(clamp((value ?? step) - step))} />
        <Input type="number" inputMode="numeric" aria-label={label} className="w-24 text-center" min={min} max={max} step={step} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : clamp(Number(e.target.value)))} />
        <IconButton label={t("more", { what: label })} icon={Plus} variant="secondary" size="lg" onClick={() => onChange(clamp((value ?? 0) + step))} />
        {unit && <span className="text-sm text-fg-muted">{unit}</span>}
      </div>
    </FormField>
  );
}
