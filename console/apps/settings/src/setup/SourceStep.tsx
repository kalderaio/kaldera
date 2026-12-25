import { useState } from "react";
import { Link } from "react-router";
import { CircleCheck, CircleX, LoaderCircle } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { apiErrorText, resourceName, useChangeBindings, useGateways, useIssueServiceToken } from "@openkaldera/sdk";
import { createGateway, deleteGatewaySource, putGatewaySource, useRegistrySteps, type GatewayStreamInput } from "@openkaldera/registry";
import { Alert, Button, CopyButton, Field, Input, OneTimeSecret, Select } from "@openkaldera/ui";
import { settingsMessages } from "../messages";
import { carrierOf, connectionChecks, deviceUrls, gatewayFile, gatewayInstall, isGatewayId, mergedSource, serverAddress, usesCertificate, withoutStreams, type Check, type SourceKind } from "./model";
import type { Setup, StationState } from "./useSetup";

export function SourceStep({ setup, station, onStation }: { setup: Setup; station: StationState; onStation: (code: string) => void }) {
  const t = useT(settingsMessages);
  const [editing, setEditing] = useState(false);
  const [addr, setAddr] = useState("");
  const carrier = carrierOf(setup.network, station.sids);
  const which = setup.stations.length > 1 && (
    <div className="mb-4 max-w-sm">
      <Field label={t("setupWhichStation")}>
        <Select value={station.code} onChange={(e) => onStation(e.target.value)} options={setup.stations.map((s) => ({ value: s.code, label: `${s.network}.${s.code}${s.arrived ? ` (${t("setupSending")})` : ""}` }))} />
      </Field>
    </div>
  );
  if (!carrier || editing) return <>{which}<SourceForm setup={setup} station={station} addr={addr} setAddr={setAddr} onSaved={() => setEditing(false)} onCancel={carrier ? () => setEditing(false) : undefined} /></>;
  return (
    <>
    {which}
    <div className="flex flex-col gap-6">
      <Connection station={station} gatewayId={carrier.gateway.id} sourceId={carrier.source.id} />
      <Install station={station} carrier={carrier} addr={addr} />
      <div>
        <Button size="sm" onClick={() => setEditing(true)}>{t("setupSourceChange")}</Button>
      </div>
    </div>
    </>
  );
}

function SourceForm({ setup, station, addr, setAddr, onSaved, onCancel }: { setup: Setup; station: StationState; addr: string; setAddr: (s: string) => void; onSaved: () => void; onCancel?: () => void }) {
  const t = useT(settingsMessages);
  const parts = station.sids.map((sid) => {
    const [, sta = "", loc = "", ...cha] = sid.replace("FDSN:", "").split("_");
    return { sid, sta, loc, channel: cha.join("") };
  });
  const gateways = setup.network?.gateways ?? [];
  const [kind, setKind] = useState<SourceKind>("seedlink");
  const [id, setId] = useState(gateways[0]?.id ?? "gateway-1");
  const [net, setNet] = useState(station.network);
  const [sta, setSta] = useState(station.code);
  const [loc, setLoc] = useState(parts[0]?.loc ?? "");
  const [system, setSystem] = useState("");
  const [ids, setIds] = useState<Record<string, string>>({});
  const bind = useChangeBindings();

  const address = serverAddress(addr, kind);
  const missing = !address
    ? "setupNeedAddress"
    : !isGatewayId(id)
      ? "setupNeedGatewayId"
      : kind === "seedlink"
        ? /^[A-Z0-9]{1,2}$/.test(net) && /^[A-Z0-9]{1,5}$/.test(sta) ? null : "setupNeedServerStation"
        : system.trim() && parts.some((p) => ids[p.sid]?.trim()) ? null : "setupNeedScreamIds";

  const save = useRegistrySteps(async () => {
    const streams: GatewayStreamInput[] =
      kind === "seedlink"
        ? parts.map((p) => ({ network: net, station: sta, location: loc, channel: p.channel, sid: p.sid }))
        : parts.filter((p) => ids[p.sid]?.trim()).map((p) => ({ system_id: system.trim(), stream_id: ids[p.sid]!.trim(), sid: p.sid }));
    const gateway = gateways.find((g) => g.id === id);
    if (!gateway) await createGateway({ id, display_name: id });
    // One source of a gateway writes a stream: moving the station to another kind of server takes it off the first.
    for (const other of gateway?.sources.filter((s) => s.id !== kind && s.streams.some((x) => station.sids.includes(x.sid))) ?? []) {
      const rest = withoutStreams(other, station.sids);
      await (rest ? putGatewaySource(id, other.id, rest) : deleteGatewaySource(id, other.id));
    }
    await putGatewaySource(id, kind, mergedSource(gateway?.sources.find((s) => s.id === kind), kind, streams, station.sids));
    const resource = resourceName("station", setup.volcano?.id, station.code);
    if (resource) await bind.mutateAsync({ grant: [{ resource, role: "writer", principal: `device:${id}` }] });
  });

  return (
    <form
      className="flex max-w-4xl flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing) save.mutate(undefined, { onSuccess: onSaved });
      }}
    >
      <p className="text-sm text-fg-muted">{t("setupSourceIntro")}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("setupKind")}>
          <Select value={kind} onChange={(e) => setKind(e.target.value as SourceKind)} options={[{ value: "seedlink", label: t("setupKindSeedlink") }, { value: "scream", label: t("setupKindScream") }]} />
        </Field>
        <Field label={t("setupAddress")} hint={t(kind === "seedlink" ? "setupAddressHintSeedlink" : "setupAddressHintScream")} error={addr && !address ? t("setupNeedAddress") : null}>
          <Input value={addr} invalid={!!addr && !address} onChange={(e) => setAddr(e.target.value)} />
        </Field>
        {kind === "seedlink" ? (
          <>
            <Field label={t("setupServerNetwork")} hint={t("setupServerCodesHint")}>
              <Input value={net} maxLength={2} onChange={(e) => setNet(e.target.value.toUpperCase())} />
            </Field>
            <Field label={t("setupServerStation")} hint={t("setupServerCodesHint")}>
              <Input value={sta} maxLength={5} onChange={(e) => setSta(e.target.value.toUpperCase())} />
            </Field>
            <Field label={t("setupServerLocation")} hint={t("setupServerLocationHint")}>
              <Input value={loc} maxLength={2} onChange={(e) => setLoc(e.target.value.toUpperCase())} />
            </Field>
          </>
        ) : (
          <>
            <Field label={t("setupSystemId")} hint={t("setupSystemIdHint")}>
              <Input value={system} maxLength={16} onChange={(e) => setSystem(e.target.value.toUpperCase())} />
            </Field>
            {parts.map((p) => (
              <Field key={p.sid} label={t("setupStreamId", { channel: p.channel })} hint={t("setupStreamIdHint")}>
                <Input value={ids[p.sid] ?? ""} maxLength={16} onChange={(e) => setIds((v) => ({ ...v, [p.sid]: e.target.value.toUpperCase() }))} />
              </Field>
            ))}
          </>
        )}
        <Field label={t("setupGatewayId")} hint={t("setupGatewayIdHint")} error={id && !isGatewayId(id) ? t("setupNeedGatewayId") : null}>
          <Input value={id} invalid={!!id && !isGatewayId(id)} onChange={(e) => setId(e.target.value.toLowerCase().trim())} />
        </Field>
      </div>
      <p className="text-xs text-fg-muted">
        {t("setupOwnComputer")}{" "}
        <Link to="/stations" className="text-link hover:underline">{t("setupOwnComputerLink")}</Link>
      </p>
      {save.isError && <Alert type="error" header={t("setupFailed")}>{apiErrorText(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!!missing} disabledReason={missing ? t(missing) : undefined} loading={save.isPending}>
          {t("setupSourceSave")}
        </Button>
        {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>{t("cancel")}</Button>}
      </div>
    </form>
  );
}

function Snippet({ title, text }: { title: string; text: string }) {
  const t = useT(settingsMessages);
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className="font-mono text-xs text-fg-muted">{title}</span>
        <CopyButton text={text} label={t("setupCopy", { what: title })} />
      </div>
      <pre tabIndex={0} aria-label={title} translate="no" className="overflow-x-auto rounded-md bg-surface-2 p-3 font-mono text-xs text-fg">{text}</pre>
    </div>
  );
}

function Install({ station, carrier, addr }: { station: StationState; carrier: NonNullable<ReturnType<typeof carrierOf>>; addr: string }) {
  const t = useT(settingsMessages);
  const issue = useIssueServiceToken();
  const reports = useGateways();
  const { gateway } = carrier;
  const reported = reports.data?.find((r) => r.id === gateway.id)?.status.sources ?? [];
  const urls = deviceUrls(window.location.hostname);
  const certificate = usesCertificate(gateway.id);
  const placeholder = (k: "setupAddressPlaceholder" | "setupIngestPlaceholder" | "setupDevicePlaceholder" | "setupTokenPlaceholder" | "setupHostPlaceholder") => `<${t(k)}>`;
  const install = gatewayInstall(gateway.id, placeholder("setupHostPlaceholder"));
  const file = gatewayFile({
    id: gateway.id,
    sources: gateway.sources.map((s) => ({
      id: s.id,
      kind: s.kind,
      addr: (s.id === carrier.source.id && serverAddress(addr, s.kind as SourceKind)) || reported.find((r) => r.id === s.id)?.addr || placeholder("setupAddressPlaceholder"),
    })),
    // The certificate listener has an address of its own, which the console cannot know.
    ingest: (!certificate && urls?.ingest) || placeholder("setupIngestPlaceholder"),
    device: (!certificate && urls?.device) || placeholder("setupDevicePlaceholder"),
  });
  const env = certificate
    ? [`GATEWAY_TLS_CERT=/etc/kaldera/pki/${gateway.id}.crt`, `GATEWAY_TLS_KEY=/etc/kaldera/pki/${gateway.id}.key`, "GATEWAY_TLS_CA=/etc/kaldera/pki/region-ca.pem"].join("\n")
    : `GATEWAY_TOKEN=${placeholder("setupTokenPlaceholder")}`;
  return (
    <details open={!station.arrived} className="rounded-lg border border-line p-4">
      <summary className="type-subheading cursor-pointer text-fg">{t("setupInstall")}</summary>
      <ol className="mt-3 flex list-decimal flex-col gap-4 ps-5 text-sm text-fg">
        <li>
          <p className="mb-2">{t("setupInstallProgram")}</p>
        </li>
        <li>
          <p className="mb-2">{t("setupInstallFile")}</p>
          <Snippet title={install.config} text={file} />
        </li>
        <li>
          <p className="mb-2">{t(certificate ? "setupInstallCertificate" : "setupInstallToken")}</p>
          <div className="flex flex-col gap-3">
            {certificate ? (
              <Snippet title={t("setupInstallAdmin")} text={install.exportCertificate} />
            ) : issue.data ? (
              <OneTimeSecret title={t("setupTokenOnce")} secret={issue.data.token} />
            ) : (
              <div>
                <Button size="sm" loading={issue.isPending} onClick={() => issue.mutate({ kind: "device", subject: gateway.id, never_expires: true })}>{t("setupTokenMake")}</Button>
              </div>
            )}
            {issue.isError && <Alert type="error" header={t("setupTokenFailed")}>{apiErrorText(issue.error)}</Alert>}
            <Snippet title={install.env} text={env} />
          </div>
        </li>
        <li>
          <p className="mb-2">{t("setupInstallStart")}</p>
          <Snippet title={t("setupInstallMachine")} text={install.start} />
        </li>
      </ol>
    </details>
  );
}

const ICON = { ok: CircleCheck, bad: CircleX, wait: LoaderCircle };
const TONE = { ok: "text-ok", bad: "text-bad", wait: "text-fg-muted" };

function Connection({ station, gatewayId, sourceId }: { station: StationState; gatewayId: string; sourceId: string }) {
  const t = useT(settingsMessages);
  const reports = useGateways();
  const report = reports.data?.find((r) => r.id === gatewayId);
  if (reports.isError) return <Alert type="error" header={t("setupCheckFailed")}>{apiErrorText(reports.error)}</Alert>;
  const checks = connectionChecks(report, sourceId, station.sids, station.arrived);
  const addr = report?.status.sources.find((s) => s.id === sourceId)?.addr ?? "";
  return (
    <section aria-labelledby="setup-check">
      <h3 id="setup-check" className="type-subheading text-fg">{t("setupCheck")}</h3>
      <p className="mb-3 text-xs text-fg-muted">{t("setupCheckHint")}</p>
      <ul aria-live="polite" className="flex flex-col gap-2">
        {checks.map((c) => (
          <CheckRow key={c.name} check={c} vars={{ gateway: gatewayId, addr }} />
        ))}
      </ul>
    </section>
  );
}

function CheckRow({ check, vars }: { check: Check; vars: { gateway: string; addr: string } }) {
  const t = useT(settingsMessages);
  const Icon = ICON[check.state];
  return (
    <li className="flex gap-2 text-sm">
      <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${TONE[check.state]} ${check.state === "wait" ? "motion-safe:animate-spin" : ""}`} />
      <div className="min-w-0">
        <p className="text-fg">
          <span className="font-medium">{t(`setupState_${check.state}`)}:</span> {t(`setupCheck_${check.reason}`, vars)}
        </p>
        {check.detail && <p className="break-words font-mono text-xs text-fg-muted">{check.detail}</p>}
      </div>
    </li>
  );
}
