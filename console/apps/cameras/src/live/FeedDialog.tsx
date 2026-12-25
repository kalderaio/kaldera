import { useMemo, useState, type FormEvent } from "react";
import { feedIdFrom, useLiveSettings, useSaveLiveFeed, type LiveFeed, type LiveFeedInput, type MediaStream } from "@openkaldera/sdk";
import { FormDialog, isRetired, KIND_LABEL, siteLabel, type NetworkDocument } from "@openkaldera/registry";
import { Checkbox, Field, inputClass, Select } from "@openkaldera/ui";
import { cameraName } from "../model";
import { fmt, useCamerasT } from "../text";
import { useStreamT } from "./streamMessages";

type Transport = LiveFeedInput["transport"];

/** The password is never shown; left empty it stays as it is. */
export function FeedDialog({
  doc,
  feed,
  siteId,
  stills = [],
  onClose,
  onSaved,
}: {
  doc: NetworkDocument;
  feed?: LiveFeed;
  siteId?: string;
  /** Archived still streams a feed may show while it connects. */
  stills?: MediaStream[];
  onClose: () => void;
  onSaved: (relayError: string | null) => void;
}) {
  const t = useCamerasT();
  const ts = useStreamT();
  const settings = useLiveSettings();
  const save = useSaveLiveFeed();
  const editing = !!feed;
  const [site, setSite] = useState(feed?.site_id ?? siteId ?? "");
  const [asset, setAsset] = useState(feed?.asset_id ?? "");
  const [label, setLabel] = useState(feed?.label ?? "");
  const [id, setId] = useState(feed?.id ?? "");
  const [idTouched, setIdTouched] = useState(editing);
  const [url, setUrl] = useState(feed?.source_url ?? "");
  const [user, setUser] = useState(feed?.username ?? "");
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [transport, setTransport] = useState<Transport>((feed?.transport as Transport) ?? "tcp");
  const [subUrl, setSubUrl] = useState(feed?.sub_source_url ?? "");
  const [warm, setWarm] = useState(feed?.warm ?? false);
  const [jitter, setJitter] = useState(feed?.jitter_ms ?? 500);
  const [hls, setHls] = useState(feed?.hls ?? false);
  const [still, setStill] = useState(feed?.still_sid ?? "");

  const places = useMemo(
    () => doc.sites.filter((s) => !isRetired(s) || s.id === feed?.site_id).sort((a, b) => a.kind.localeCompare(b.kind) || siteLabel(a).localeCompare(siteLabel(b))),
    [doc.sites, feed?.site_id],
  );
  const cameras = doc.assets.filter((a) => a.kind === "camera" && a.site_id === site);
  const feedId = idTouched ? id : feedIdFrom(label);
  const withCredentials = (u: string) => /^[a-z]+:\/\/[^/]*@/i.test(u);
  const credentialsInUrl = withCredentials(url);
  const kbps = feed?.state?.kbps ?? null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const input: LiveFeedInput = {
      site_id: site,
      asset_id: asset,
      label: label.trim(),
      source_url: url.trim(),
      username: user.trim(),
      transport,
      sub_source_url: subUrl.trim(),
      warm,
      jitter_ms: jitter,
      hls,
      still_sid: still,
    };
    if (clearPassword) input.password = "";
    else if (password) input.password = password;
    save.mutate({ id: feedId, input }, { onSuccess: (r) => onSaved(r.relay_error) });
  };

  return (
    <FormDialog
      open
      panel
      title={editing ? t("feedEditTitle", { name: feed.label }) : t("feedAddTitle")}
      description={t("feedDialogDescription")}
      onClose={onClose}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
      submitLabel={editing ? t("feedSave") : t("feedAdd")}
    >
      <Field label={t("feedPlace")} hint={t("feedPlaceHint")}>
        <Select
          value={site}
          required
          placeholder={t("feedChoosePlace")}
          onChange={(e) => {
            setSite(e.target.value);
            setAsset("");
          }}
          options={places.map((s) => ({ value: s.id, label: `${siteLabel(s)} · ${KIND_LABEL[s.kind]}` }))}
        />
      </Field>
      <Field label={t("feedCamera")} hint={cameras.length ? t("feedCameraHint") : t("feedNoCameraAsset")}>
        <Select
          value={asset}
          onChange={(e) => setAsset(e.target.value)}
          disabled={!site || cameras.length === 0}
          options={[{ value: "", label: t("feedNoAsset") }, ...cameras.map((a) => ({ value: a.id, label: `${a.asset_tag} · ${a.model}` }))]}
        />
      </Field>
      <Field label={t("feedName")} hint={t("feedNameHint")}>
        <input className={inputClass} value={label} required maxLength={120} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <Field label={t("feedId")} hint={editing ? t("feedIdFixed") : t("feedIdHint")}>
        <input
          className={`${inputClass} font-mono`}
          value={feedId}
          required
          pattern="[a-z0-9][a-z0-9-]{1,62}"
          disabled={editing}
          onChange={(e) => {
            setIdTouched(true);
            setId(e.target.value);
          }}
        />
      </Field>
      <Field label={t("feedUrl")} hint={t("feedUrlHint")} error={credentialsInUrl ? t("feedUrlCredentials") : null}>
        <input className={`${inputClass} font-mono`} value={url} required placeholder={t("feedUrlPlaceholder")} onChange={(e) => setUrl(e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("feedUser")}>
          <input className={inputClass} value={user} autoComplete="off" maxLength={120} onChange={(e) => setUser(e.target.value)} />
        </Field>
        <Field label={t("feedPassword")} hint={editing && feed.has_password ? t("feedPasswordKeep") : t("feedPasswordHint")}>
          <input className={inputClass} type="password" value={password} autoComplete="new-password" disabled={clearPassword} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      </div>
      {editing && feed.has_password && (
        <Checkbox checked={clearPassword} onChange={setClearPassword}>
          {t("feedPasswordClear")}
        </Checkbox>
      )}
      <Field label={ts("feedSubUrl")} hint={ts("feedSubUrlHint")} error={withCredentials(subUrl) ? t("feedUrlCredentials") : null}>
        <input className={`${inputClass} font-mono`} value={subUrl} placeholder={ts("feedSubUrlPlaceholder")} onChange={(e) => setSubUrl(e.target.value)} />
      </Field>
      <Field label={t("feedTransport")} hint={t("feedTransportHint")}>
        <Select
          value={transport}
          onChange={(e) => setTransport(e.target.value as Transport)}
          options={[
            { value: "automatic", label: t("transportAutomatic") },
            { value: "tcp", label: t("transportTcp") },
            { value: "udp", label: t("transportUdp") },
          ]}
        />
      </Field>
      <fieldset className="flex flex-col gap-3 border-t border-line pt-3">
        <legend className="pb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">{ts("feedSectionPlayback")}</legend>
        <div>
          <Checkbox checked={warm} onChange={setWarm}>
            {ts("feedWarm")}
          </Checkbox>
          <p className="ps-6 text-xs text-fg-muted">
            {ts("feedWarmHint")} {kbps !== null ? ts("feedWarmCost", { kbps: fmt.count(kbps) }) : ts("feedWarmCostUnknown")}{" "}
            {settings.data ? ts("feedWarmLimit", { count: settings.data.warm_per_site }) : null}
          </p>
        </div>
        <Field label={`${ts("feedJitter")}: ${ts("feedJitterValue", { ms: fmt.count(jitter) })}`} hint={ts("feedJitterHint")}>
          <input type="range" min={0} max={2000} step={50} value={jitter} onChange={(e) => setJitter(Number(e.target.value))} className="w-full accent-accent" />
        </Field>
        <div>
          <Checkbox checked={hls} onChange={setHls}>
            {ts("feedHls")}
          </Checkbox>
          <p className="ps-6 text-xs text-fg-muted">{ts("feedHlsHint")}</p>
        </div>
        <Field label={ts("feedStill")} hint={ts("feedStillHint")}>
          <Select
            value={still}
            onChange={(e) => setStill(e.target.value)}
            options={[{ value: "", label: ts("feedStillStation") }, ...stills.map((s) => ({ value: s.sid, label: `${s.station} · ${cameraName(s)}` }))]}
          />
        </Field>
      </fieldset>
    </FormDialog>
  );
}
