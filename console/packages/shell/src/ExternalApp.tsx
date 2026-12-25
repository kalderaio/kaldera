import { useEffect, useRef, useState } from "react";
import { createBridgeHost, integrityOf, type AppManifest, type BridgeContext, type Notification, type TokenProvider } from "@openkaldera/app-sdk";
import { format, useT } from "@openkaldera/i18n";
import { Alert, Header, Spinner } from "@openkaldera/ui";
import { shellMessages } from "./messages";
import { AppTokenRefused } from "./tokenProvider";

/**
 * Runs a third-party app. The entry document is fetched first and its SHA-256 compared with the manifest's
 * integrity value; on a mismatch the app does not load. The app then runs in an iframe sandboxed without
 * allow-same-origin, so it gets an opaque origin: it cannot read the console's storage, cookies or DOM, and it
 * reaches the shell only through the bridge.
 */
export function ExternalApp({
  manifest,
  context,
  tokenProvider,
  navigate,
  notify,
}: {
  manifest: AppManifest;
  context: BridgeContext;
  tokenProvider: TokenProvider;
  navigate: (path: string) => void;
  notify: (n: Notification) => void;
}) {
  const t = useT(shellMessages);
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<{ kind: "checking" } | { kind: "ready" } | { kind: "failed"; reason: string }>({ kind: "checking" });
  const [refused, setRefused] = useState(false);

  // Latest values for the bridge, without re-creating it on every render.
  const live = useRef({ context, navigate, notify });
  live.current = { context, navigate, notify };

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "checking" });
    (async () => {
      try {
        const res = await fetch(manifest.entry, { cache: "no-store", credentials: "omit" });
        if (!res.ok) throw new Error(format(shellMessages, "entryHttp", { status: res.status }));
        const got = await integrityOf(await res.arrayBuffer());
        if (got !== manifest.integrity) throw new Error(format(shellMessages, "integrityMismatch"));
        if (!cancelled) setState({ kind: "ready" });
      } catch (err) {
        if (!cancelled) setState({ kind: "failed", reason: err instanceof Error ? err.message : format(shellMessages, "couldNotLoad") });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [manifest.entry, manifest.integrity]);

  useEffect(() => {
    if (state.kind !== "ready") return;
    const host = createBridgeHost({
      target: () => frame.current?.contentWindow ?? null,
      manifest,
      getContext: () => live.current.context,
      // The app hears the refusal through the bridge; the person sees why here.
      tokenProvider: (req) =>
        tokenProvider(req).catch((err: unknown) => {
          if (err instanceof AppTokenRefused) setRefused(true);
          throw err;
        }),
      navigate: (p) => live.current.navigate(p),
      notify: (n) => live.current.notify({ ...n, header: `${manifest.name}: ${n.header}` }),
    });
    return host.dispose;
  }, [state.kind, manifest, tokenProvider]);

  return (
    <>
      <Header variant="h1" description={manifest.description || undefined} info={<span className="rounded border border-line px-1.5 text-xs text-fg-muted">{t("installedApp", { version: manifest.version })}</span>}>
        {manifest.name}
      </Header>
      {state.kind === "checking" && <Spinner label={t("checkingIntegrity")} />}
      {state.kind === "failed" && (
        <Alert type="error" header={t("appNotLoaded")}>
          {t("appNotLoadedBody", { reason: state.reason })}
        </Alert>
      )}
      {refused && (
        <Alert type="warning" header={t("appRefused")}>
          {t("appRefusedBody")}
        </Alert>
      )}
      {state.kind === "ready" && (
        <iframe
          ref={frame}
          title={manifest.name}
          src={manifest.entry}
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          allow=""
          className="h-[calc(100vh-14rem)] min-h-96 w-full rounded-xl border border-line bg-surface"
        />
      )}
    </>
  );
}
