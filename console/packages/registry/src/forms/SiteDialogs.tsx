import { useState, type FormEvent } from "react";
import { format, useT } from "@openkaldera/i18n";
import { registryMessages } from "../messages";
import { Field, inputClass } from "@openkaldera/ui";
import { SITE_KINDS, SITE_ROLES, type NetworkDocument, type Site, type SiteKind, type SiteRole } from "../schema";
import { KIND_LABEL, ROLE_LABEL, siteLabel } from "../sites";
import { createSite, updateSite, useRegistryWrite } from "../api";
import { FormDialog } from "./FormDialog";

const DEFAULT_ROLES: Record<string, SiteRole[]> = {
  office: ["operations-centre", "data-centre"],
  post: ["staffed-post", "visual-observation", "instrument-host", "telemetry-hub", "edge-compute", "shelter"],
  station: ["instrument-host"],
  repeater: ["telemetry-hub"],
  depot: ["depot"],
  room: [],
};

/** Create or edit a place: office, post, station, repeater or depot. Rooms are added from their building's page. */
export function SiteDialog({
  open,
  onClose,
  doc,
  site,
  initialKind = "station",
  kinds,
}: {
  open: boolean;
  onClose: () => void;
  doc: NetworkDocument;
  site?: Site;
  initialKind?: SiteKind;
  /** The kinds offered when registering; all but rooms by default. */
  kinds?: SiteKind[];
}) {
  const t = useT(registryMessages);
  const editing = Boolean(site);
  const [kind, setKind] = useState<SiteKind>(site?.kind ?? initialKind);
  const [code, setCode] = useState(site?.code ?? "");
  const [name, setName] = useState(site?.display_name ?? "");
  const [roles, setRoles] = useState<SiteRole[]>(site?.roles ?? DEFAULT_ROLES[initialKind] ?? []);
  const [disciplines, setDisciplines] = useState((site?.disciplines ?? ["seismic"]).join(", "));
  const [lat, setLat] = useState(site ? String(site.placement.lat ?? "") : "");
  const [lon, setLon] = useState(site ? String(site.placement.lon ?? "") : "");
  const [elev, setElev] = useState(site ? String(site.placement.elevation_m ?? "") : "");
  const [cls, setCls] = useState<"public" | "internal" | "restricted">((site?.classification as "public") ?? "restricted");
  const [planned, setPlanned] = useState(site?.planned_only ?? false);
  const [localError, setLocalError] = useState<string | null>(null);
  const discList = disciplines.split(",").map((d) => d.trim()).filter(Boolean);
  const write = useRegistryWrite(async () => {
    if (editing && site) {
      return updateSite(site.id, { display_name: name, roles, disciplines: discList, classification: cls, planned_only: planned, lat: Number(lat), lon: Number(lon), elevation_m: Number(elev) || 0 });
    }
    return createSite({
      kind,
      display_name: name,
      roles,
      owner_unit_id: doc.units[0]?.id,
      monitors: doc.volcanoes[0] ? [doc.volcanoes[0].id] : [],
      ...(kind === "station" ? { network_code: doc.networks[0]?.code ?? "XX", code } : {}),
      disciplines: discList,
      lat: Number(lat),
      lon: Number(lon),
      elevation_m: Number(elev) || 0,
      classification: cls,
      planned_only: planned,
    });
  });

  const changeKind = (k: SiteKind) => {
    setKind(k);
    setRoles(DEFAULT_ROLES[k] ?? []);
  };
  const toggleRole = (r: SiteRole) => setRoles((cur) => (cur.includes(r) ? cur.filter((x) => x !== r) : [...cur, r]));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const la = Number(lat);
    const lo = Number(lon);
    if (!editing && kind === "station" && !/^[A-Za-z0-9]{1,5}$/.test(code)) return setLocalError(t("stationCode1To"));
    if (!name.trim()) return setLocalError(t("enterAName"));
    if (!(la >= -90 && la <= 90) || !(lo >= -180 && lo <= 180)) return setLocalError(t("latitudeIs90To"));
    write.mutate(undefined, { onSuccess: onClose });
  };

  const title = editing && site ? t("editSite", { name: siteLabel(site) }) : t("registerKind", { kind: KIND_LABEL[kind].toLowerCase() });
  return (
    <FormDialog
      open={open}
      title={title}
      description={editing ? t("changesAreRecordedIn") : t("whatAPlaceDoes")}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={localError ? new Error(localError) : write.error ? write.error : null}
      submitLabel={editing ? t("saveChanges") : t("register")}
      panel
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("kind")} hint={t("describesThePlaceRooms")}>
          <select className={inputClass} value={kind} disabled={editing} onChange={(e) => changeKind(e.target.value as SiteKind)}>
            {(kinds ?? SITE_KINDS.filter((k) => k !== "room")).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </Field>
        <Field label={t("name")}>
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        {kind === "station" && (
          <Field label={t("stationCode")} hint={t("fdsnCodeUniqueWithin")}>
            <input className={inputClass} value={code} disabled={editing} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={5} required />
          </Field>
        )}
        <Field label={t("disciplines")} hint={t("commaSeparatedSeismicDeformation")}>
          <input className={inputClass} value={disciplines} onChange={(e) => setDisciplines(e.target.value)} />
        </Field>
        <Field label={t("classification")} hint={t("restrictedHidesThePosition")}>
          <select className={inputClass} value={cls} onChange={(e) => setCls(e.target.value as typeof cls)}>
            <option value="restricted">{t("restricted")}</option>
            <option value="internal">{t("internal")}</option>
            <option value="public">{t("public")}</option>
          </select>
        </Field>
        <Field label={t("latitudeWgs84")}>
          <input className={inputClass} inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} required />
        </Field>
        <Field label={t("longitudeWgs84")}>
          <input className={inputClass} inputMode="decimal" value={lon} onChange={(e) => setLon(e.target.value)} required />
        </Field>
        <Field label={t("elevationM")}>
          <input className={inputClass} inputMode="numeric" value={elev} onChange={(e) => setElev(e.target.value)} />
        </Field>
        <fieldset className="md:col-span-2">
          <legend className="mb-2 text-sm font-medium text-fg">{t("roles")}</legend>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
            {SITE_ROLES.map((r) => (
              <label key={r} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={roles.includes(r)} onChange={() => toggleRole(r)} className="size-4 accent-accent" />
                {ROLE_LABEL[r]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center gap-2 self-end text-sm">
          <input type="checkbox" checked={planned} onChange={(e) => setPlanned(e.target.checked)} className="size-4 accent-accent" />
          {t("plannedNotInstalledYet")}
        </label>
      </div>
    </FormDialog>
  );
}

/** Add a room to an office, post or depot, drawn on its floor plan. */
export function RoomDialog({ open, onClose, parent }: { open: boolean; onClose: () => void; parent: Site }) {
  const t = useT(registryMessages);
  const [name, setName] = useState("");
  const [use, setUse] = useState("operations");
  const [floor, setFloor] = useState("1");
  const [width, setWidth] = useState("4");
  const [depth, setDepth] = useState("4");
  const [x, setX] = useState("0");
  const [y, setY] = useState("0");
  const [localError, setLocalError] = useState<string | null>(null);
  const write = useRegistryWrite(() =>
    createSite({
      kind: "room", display_name: name, parent_id: parent.id, classification: "restricted",
      plan: { floor, width_m: Number(width), depth_m: Number(depth), use }, x: Number(x), y: Number(y),
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!name.trim()) return setLocalError(t("enterAName"));
    if (!(Number(width) > 0 && Number(depth) > 0)) return setLocalError(t("widthAndDepthMust"));
    write.mutate(undefined, { onSuccess: onClose });
  };
  return (
    <FormDialog
      open={open}
      title={t("addARoomTo", { name: parent.display_name })}
      description={t("positionsAreMetresFrom")}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={localError ? new Error(localError) : write.error ? write.error : null}
      submitLabel={t("addRoom")}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("name")}><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
        <Field label={t("use")}>
          <select className={inputClass} value={use} onChange={(e) => setUse(e.target.value)}>
            {["operations", "server", "lab", "store", "office", "dormitory"].map((u) => <option key={u} value={u}>{format(registryMessages, `use.${u}` as never)}</option>)}
          </select>
        </Field>
        <Field label={t("floor")}><input className={inputClass} value={floor} onChange={(e) => setFloor(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("widthM")}><input className={inputClass} inputMode="decimal" value={width} onChange={(e) => setWidth(e.target.value)} /></Field>
          <Field label={t("depthM")}><input className={inputClass} inputMode="decimal" value={depth} onChange={(e) => setDepth(e.target.value)} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("xM")}><input className={inputClass} inputMode="decimal" value={x} onChange={(e) => setX(e.target.value)} /></Field>
          <Field label={t("yM")}><input className={inputClass} inputMode="decimal" value={y} onChange={(e) => setY(e.target.value)} /></Field>
        </div>
      </div>
    </FormDialog>
  );
}
