import { Link, useParams } from "react-router";
import { AppWindow, Cpu, Package, type LucideIcon } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { PageHeader } from "@openkaldera/ui";
import { useBase } from "../content/useContent";
import { parseMarkdown, summarise } from "../markdown/parse";
import { messages, type MessageKey } from "../messages";
import { BackLink, NotFound, WithContent } from "../shared/parts";
import { Reader } from "../shared/Reader";

const ICONS: Record<string, LucideIcon> = { python: Package, edge: Cpu, app: AppWindow };
const LANGS: Record<string, string[]> = { python: ["Python"], edge: ["Go", "Rust", "Python"], app: ["TypeScript", "React"] };

/** The SDK's name and summary from the catalog, or from its own text for an SDK the catalog does not know. */
function useSdkText(id: string, source: string) {
  const t = useT(messages);
  const known = ["python", "edge", "app"].includes(id);
  const { title, summary } = summarise(source);
  return { title: known ? t(`sdk_${id}` as MessageKey) : title || id, body: known ? t(`sdkBody_${id}` as MessageKey) : summary };
}

function SdkCard({ id, source }: { id: string; source: string }) {
  const { title, body } = useSdkText(id, source);
  const Icon = ICONS[id] ?? Package;
  return (
    <Link to={id} className="group flex min-w-0 flex-col rounded-xl border border-line bg-surface p-5 shadow-card transition-colors hover:border-accent/60">
      <span aria-hidden className="mb-3 flex size-10 items-center justify-center rounded-lg bg-accent-soft text-accent">
        <Icon className="size-5" />
      </span>
      <h2 className="type-subheading text-fg group-hover:text-accent">{title}</h2>
      <p className="mt-1.5 flex-1 text-sm text-fg-muted">{body}</p>
      <div className="mt-4 flex flex-wrap gap-1.5">
        {(LANGS[id] ?? []).map((l) => (
          <span key={l} className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-xs text-fg-muted">
            {l}
          </span>
        ))}
      </div>
    </Link>
  );
}

export function SdksPage() {
  const t = useT(messages);
  return (
    <WithContent>
      {(dev) => (
        <>
          <PageHeader title={t("sdksTitle")} description={t("sdksDescription")} />
          <div className="grid gap-4 md:grid-cols-3">
            {dev.sdks.map((s) => (
              <SdkCard key={s.id} id={s.id} source={s.source} />
            ))}
          </div>
        </>
      )}
    </WithContent>
  );
}

function SdkReader({ id, source }: { id: string; source: string }) {
  const t = useT(messages);
  const base = useBase();
  const { title, body } = useSdkText(id, source);
  return (
    <Reader
      blocks={parseMarkdown(source)}
      header={
        <>
          <BackLink to={`${base}/sdks`} label={t("sdksTitle")} />
          <PageHeader title={title} description={body} />
        </>
      }
    />
  );
}

export function SdkPage() {
  const t = useT(messages);
  const base = useBase();
  const { id = "" } = useParams();
  return (
    <WithContent>
      {(dev) => {
        const s = dev.sdks.find((x) => x.id === id);
        if (!s) return <NotFound what={id} back={`${base}/sdks`} backLabel={t("sdksTitle")} />;
        return <SdkReader id={s.id} source={s.source} />;
      }}
    </WithContent>
  );
}
