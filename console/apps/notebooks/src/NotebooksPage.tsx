import { useCallback, useEffect, useRef, useState } from "react";
import { Server } from "lucide-react";
import { z } from "zod";
import { useT } from "@openkaldera/app-sdk";
import { apiFetch } from "@openkaldera/sdk";
import { Button, EmptyState, Flashbar, PageHeader } from "@openkaldera/ui";
import { notebooksMessages } from "./messages";
import { RENEW_EVERY_MS, TOKEN_TTL_SECONDS, connectHub, originOf, type HubEvent } from "./hubSession";

const HUB_URL = ((import.meta.env.VITE_NOTEBOOKS_URL as string | undefined) || (import.meta.env.DEV ? "http://localhost:8000" : "")).replace(/\/$/, "");

const grant = z.object({ token: z.string() });

async function notebookToken(): Promise<string> {
  const res = await apiFetch("/api/iam/v1/tokens:exchange", grant, {
    method: "POST",
    body: JSON.stringify({ audience: "notebooks", ttl_seconds: TOKEN_TTL_SECONDS }),
  });
  return res.token;
}

type State = { kind: "connecting" } | { kind: "ready" } | { kind: "refused"; reason: string };

export function NotebooksPage() {
  const t = useT(notebooksMessages);
  const hubOrigin = originOf(HUB_URL);
  const [state, setState] = useState<State>({ kind: "connecting" });
  const [attempt, setAttempt] = useState(0);
  const renewFrame = useRef<HTMLIFrameElement | null>(null);

  const onEvent = useCallback((e: HubEvent) => {
    if (e.kind === "signed-in") setState({ kind: "ready" });
    else if (e.kind === "renewed") {
      setState({ kind: "ready" });
      renewFrame.current?.remove();
      renewFrame.current = null;
    } else setState({ kind: "refused", reason: e.reason });
  }, []);

  useEffect(() => (hubOrigin ? connectHub(hubOrigin, notebookToken, onEvent) : undefined), [hubOrigin, onEvent]);

  useEffect(() => {
    if (!hubOrigin) return;
    const id = window.setInterval(() => {
      renewFrame.current?.remove();
      const f = document.createElement("iframe");
      f.hidden = true;
      f.title = "renew";
      f.src = `${HUB_URL}/hub/kaldera/login?renew=1`;
      document.body.appendChild(f);
      renewFrame.current = f;
    }, RENEW_EVERY_MS);
    return () => {
      window.clearInterval(id);
      renewFrame.current?.remove();
    };
  }, [hubOrigin]);

  if (!hubOrigin) {
    return (
      <>
        <PageHeader title={t("title")} description={t("description")} />
        <EmptyState icon={Server} title={t("notSetUpTitle")} description={t("notSetUpBody")} />
      </>
    );
  }

  return (
    <div className="flex h-[calc(100dvh-3rem)] flex-col">
      <h1 className="sr-only">{t("title")}</h1>
      {state.kind === "refused" ? (
        <div className="p-4">
          <Flashbar tone="bad" title={t("refusedTitle")}>
            <p>{t("refusedBody", { reason: state.reason })}</p>
            <Button
              variant="secondary"
              onClick={() => {
                setState({ kind: "connecting" });
                setAttempt((a) => a + 1);
              }}
            >
              {t("retry")}
            </Button>
          </Flashbar>
        </div>
      ) : (
        <iframe
          key={attempt}
          title={t("frameTitle")}
          src={`${HUB_URL}/hub/kaldera/login?next=${encodeURIComponent("/hub/spawn")}`}
          className="min-h-0 w-full flex-1 border-0 bg-surface"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
          allow="clipboard-read; clipboard-write"
        />
      )}
    </div>
  );
}
