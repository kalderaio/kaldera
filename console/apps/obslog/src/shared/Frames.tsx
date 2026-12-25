/** Photos for an entry: the camera frames the platform recorded nearest the observation, picked from the data API. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, ImageOff, X } from "lucide-react";
import { z } from "zod";
import { apiFetch, mediaUrl, useMediaNear, useMediaObjectUrl } from "@openkaldera/sdk";
import { Button, FormField, Select } from "@openkaldera/ui";
import type { Frame } from "../api/schemas";
import { fmt, useOT } from "../text";

const mediaStream = z.object({ sid: z.string(), station: z.string(), sensor: z.string().nullish().transform((v) => v ?? "") });

export function useCameras() {
  return useQuery({
    queryKey: ["segments", "streams", "image", "obslog"],
    queryFn: async () => (await apiFetch(`/api/data/v1/segments/streams?kind=image`, z.object({ streams: z.array(mediaStream).nullish().transform((v) => v ?? []) }))).streams,
    staleTime: 60_000,
    retry: false,
  });
}

export function FramePicker({ at, frames, onChange, preferred }: { at: string; frames: Frame[]; onChange: (f: Frame[]) => void; preferred?: string }) {
  const t = useOT();
  const cams = useCameras();
  const [chosen, setSid] = useState("");
  const sid = chosen || preferred || "";
  const near = useMediaNear(sid ? [sid] : [], sid ? at : null, 1800);
  const seg = sid ? (near.data?.get(sid) ?? null) : null;
  const cam = cams.data?.find((c) => c.sid === sid);
  const attached = !!seg && frames.some((f) => f.sid === seg.sid && f.sha256 === seg.sha256);
  return (
    <fieldset className="rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-fg">{t("framesTitle")}</legend>
      <p className="mb-2 text-xs text-fg-muted">{t("framesHint")}</p>
      {frames.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-2">
          {frames.map((f) => (
            <li key={`${f.sid}-${f.sha256}`} className="relative">
              <Thumb frame={f} />
              <button type="button" onClick={() => onChange(frames.filter((x) => x !== f))} aria-label={t("removeFrame")} className="absolute end-1 top-1 flex size-8 items-center justify-center rounded-full bg-surface text-fg shadow focus-visible:outline-2 focus-visible:outline-accent">
                <X aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <FormField label={t("fCamera")} stretch>
        <Select value={sid} onChange={(e) => setSid(e.target.value)} placeholder={cams.isError ? t("camerasUnavailable") : t("chooseCamera")} options={(cams.data ?? []).map((c) => ({ value: c.sid, label: `${c.station} · ${c.sensor || c.sid}` }))} />
      </FormField>
      {sid && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {near.isPending ? (
            <span className="text-sm text-fg-muted">{t("findingFrame")}</span>
          ) : seg ? (
            <>
              <Thumb frame={{ sid: seg.sid, sha256: seg.sha256, start: seg.start, station: cam?.station ?? "" }} />
              <span className="text-sm text-fg-muted">{t("frameAt", { time: fmt.dateTime(seg.start) })}</span>
              <Button size="sm" disabled={attached || frames.length >= 6} disabledReason={frames.length >= 6 ? t("framesMax") : undefined} onClick={() => onChange([...frames, { sid: seg.sid, sha256: seg.sha256, start: seg.start, station: cam?.station ?? "" }])}>
                <Camera aria-hidden className="size-4" />
                {attached ? t("frameAttached") : t("attachFrame")}
              </Button>
            </>
          ) : (
            <span className="inline-flex items-center gap-2 text-sm text-fg-muted">
              <ImageOff aria-hidden className="size-4" />
              {t("noFrameNear")}
            </span>
          )}
        </div>
      )}
    </fieldset>
  );
}

export function Thumb({ frame, large = false }: { frame: Frame; large?: boolean }) {
  const t = useOT();
  const img = useMediaObjectUrl(mediaUrl(frame.sid, frame.sha256, { thumb: !large }));
  const label = t("frameAlt", { station: frame.station || frame.sid, time: fmt.dateTime(frame.start) });
  const size = large ? "h-40 w-56" : "h-20 w-28";
  return img.src ? (
    <img src={img.src} alt={label} className={`${size} rounded-md border border-line object-cover`} />
  ) : (
    <span role="img" aria-label={label} className={`flex ${size} items-center justify-center rounded-md border border-dashed border-line text-fg-muted`}>
      <ImageOff aria-hidden className="size-4" />
    </span>
  );
}
