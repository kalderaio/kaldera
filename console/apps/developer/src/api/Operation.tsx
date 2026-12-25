import { Link } from "react-router";
import { clsx } from "clsx";
import { ChevronRight, KeyRound } from "lucide-react";
import { PERMISSION_INFO, useT } from "@openkaldera/app-sdk";
import { Badge, CopyButton } from "@openkaldera/ui";
import { useBase } from "../content/useContent";
import { Code, Markdown } from "../markdown/Markdown";
import { parseMarkdown } from "../markdown/parse";
import { messages } from "../messages";
import { MethodBadge } from "../shared/parts";
import { exampleOf, typeLabel, unitOf, type Media, type Operation, type Service } from "./openapi";
import { Enum, enumOf, SchemaTree } from "./SchemaView";
import { TryIt } from "./TryIt";

/** The permission an operation checks, with the relation and object type it needs. */
export function PermissionChip({ name }: { name: string }) {
  const base = useBase();
  const info = PERMISSION_INFO[name];
  return (
    <Link
      to={`${base}/authorization?tab=permissions&q=${encodeURIComponent(name)}`}
      className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg-muted hover:bg-accent-soft hover:text-accent"
      title={info?.relation ? `${info.relation} · ${info.type}` : undefined}
    >
      <KeyRound aria-hidden className="size-3 shrink-0" />
      {name}
    </Link>
  );
}

function PermissionPanel({ op }: { op: Operation }) {
  const t = useT(messages);
  const base = useBase();
  if (!op.permission) return <p className="text-sm text-fg-muted">{t("noPermission")}</p>;
  return (
    <div className="space-y-2">
      {op.permissions.map((name) => {
        const info = PERMISSION_INFO[name];
        return (
          <div key={name} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-surface px-3 py-2">
            <Link to={`${base}/authorization?tab=permissions&q=${encodeURIComponent(name)}`} className="font-mono text-sm font-semibold text-link hover:underline">
              {name}
            </Link>
            <span className="text-sm text-fg-muted">
              {info?.authenticated
                ? t("needsSignIn")
                : info?.type === "*"
                  ? t("needsRelationAny", { relation: info.relation ?? "" })
                  : t("needsRelation", { relation: info?.relation ?? "", type: info?.type ?? "" })}
            </span>
            {info && !info.delegable && <Badge tone="warn">{t("firstPartyOnly")}</Badge>}
          </div>
        );
      })}
      {(op.permissions.length === 0 || op.permission.trim() !== op.permissions.join(", ")) && <p className="text-sm text-fg-muted">{op.permission}</p>}
    </div>
  );
}

function MediaBlock({ service, m }: { service: Service; m: Media }) {
  const t = useT(messages);
  const example = m.examples[0]?.value ?? (m.schema && /json/.test(m.type) ? exampleOf(service.doc, m.schema) : undefined);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <code className="font-mono text-fg-muted">{m.type}</code>
        {m.schema && <span className="font-mono text-fg-subtle">{typeLabel(service.doc, m.schema)}</span>}
      </div>
      <div className="grid gap-3 2xl:grid-cols-2">
        {m.schema && (
          <div className="min-w-0 rounded-lg border border-line bg-surface px-3 py-1">
            <SchemaTree doc={service.doc} schema={m.schema} />
          </div>
        )}
        {example !== undefined && example !== null && (
          <div className="min-w-0">
            <Code
              text={typeof example === "string" ? example : JSON.stringify(example, null, 2)}
              lang={typeof example === "string" ? "" : "json"}
              label={m.examples[0]?.name || (m.examples[0] ? t("example") : t("exampleGenerated"))}
            />
          </div>
        )}
      </div>
    </div>
  );
}

const statusTone = (s: string) => (s.startsWith("2") ? "ok" : s.startsWith("3") ? "info" : s.startsWith("4") ? "warn" : s.startsWith("5") ? "bad" : "neutral");

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="type-eyebrow">{title}</h4>
      {children}
    </section>
  );
}

export function OperationDetail({ service, op }: { service: Service; op: Operation }) {
  const t = useT(messages);
  const base = useBase();
  const link = `${typeof window === "undefined" ? "" : window.location.origin}${base}/api/${service.id}?op=${encodeURIComponent(op.key)}`;
  const params = op.params.filter((p) => p.in !== "cookie");
  return (
    <div className="space-y-5 border-t border-line px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-[46rem] flex-1">
          {op.description ? <Markdown blocks={parseMarkdown(op.description)} base={base} top={5} /> : op.summary && <p className="text-sm text-fg-muted">{op.summary}</p>}
        </div>
        <div className="flex items-center gap-2">
          {op.operationId && <code className="font-mono text-xs text-fg-subtle">{op.operationId}</code>}
          <CopyButton text={link} label={t("copyLink")} variant="ghost" />
        </div>
      </div>
      <Section title={t("permission")}>
        <PermissionPanel op={op} />
      </Section>
      {params.length > 0 && (
        <Section title={t("parameters")}>
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface px-3">
            {params.map((p) => {
              const unit = unitOf(p.description);
              return (
                <li key={`${p.in}-${p.name}`} className="grid gap-1 py-2 sm:grid-cols-[14rem_minmax(0,1fr)]">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <code translate="no" className="font-mono text-[0.8125rem] font-semibold text-fg">{p.name}</code>
                    <span className="text-xs text-fg-subtle">{p.in}</span>
                    {p.required && <span className="text-xs font-medium text-bad">{t("required")}</span>}
                  </div>
                  <div className="min-w-0">
                    <span className="font-mono text-xs text-fg-muted">{typeLabel(service.doc, p.schema ?? undefined)}</span>
                    {unit && <span className="ms-2 rounded bg-teal-soft px-1.5 text-xs text-teal">{unit}</span>}
                    {p.description && <p className="whitespace-pre-line text-[0.8125rem] text-fg-muted">{p.description}</p>}
                    {p.schema && enumOf(service.doc, p.schema) && <Enum values={enumOf(service.doc, p.schema)!} />}
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {op.body && (
        <Section title={op.body.required ? t("requestBodyRequired") : t("requestBody")}>
          {op.body.description && <p className="text-sm text-fg-muted">{op.body.description}</p>}
          {op.body.content.map((m) => (
            <MediaBlock key={m.type} service={service} m={m} />
          ))}
        </Section>
      )}
      {op.responses.length > 0 && (
        <Section title={t("responses")}>
          <ul className="space-y-2">
            {op.responses.map((r) => (
              <li key={r.status}>
                <details className="group rounded-lg border border-line bg-surface" open={r.status.startsWith("2") && r.content.length > 0}>
                  <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2 [&::-webkit-details-marker]:hidden">
                    <ChevronRight aria-hidden className={clsx("size-4 shrink-0 text-fg-subtle transition-transform group-open:rotate-90", !r.content.length && "invisible")} />
                    <Badge tone={statusTone(r.status)}>{r.status}</Badge>
                    <span className="min-w-0 text-sm text-fg-muted">{r.description}</span>
                  </summary>
                  {r.content.length > 0 && (
                    <div className="space-y-3 border-t border-line p-3">
                      {r.content.map((m) => (
                        <MediaBlock key={m.type} service={service} m={m} />
                      ))}
                    </div>
                  )}
                </details>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <TryIt service={service} op={op} />
    </div>
  );
}

/** One operation as a row that opens to its detail. */
export function OperationRow({ service, op, open, onToggle }: { service: Service; op: Operation; open: boolean; onToggle: () => void }) {
  const t = useT(messages);
  const panel = `op-${service.id}-${op.key}`;
  return (
    <li id={`sec-${op.key}`} className={clsx("scroll-mt-24", open && "bg-surface-2/40")}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panel : undefined}
          onClick={onToggle}
          className="grid w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-4 py-2.5 text-start hover:bg-surface-2 sm:px-5 md:grid-cols-[auto_minmax(0,22rem)_minmax(0,1fr)_auto]"
        >
          <MethodBadge method={op.method} />
          <code translate="no" className={clsx("min-w-0 break-all font-mono text-[0.8125rem] font-medium text-fg", op.deprecated && "line-through")}>
            {op.path}
          </code>
          <span className="col-span-2 min-w-0 truncate text-sm text-fg-muted md:col-span-1">{op.summary}</span>
          <span className="hidden items-center gap-1.5 md:flex">
            {op.permissions[0] && (
              <span className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg-muted">
                <KeyRound aria-hidden className="size-3" />
                {op.permissions[0]}
              </span>
            )}
            {op.deprecated && <Badge tone="warn">{t("deprecated")}</Badge>}
          </span>
        </button>
      </h3>
      {open && (
        <div id={panel}>
          <OperationDetail service={service} op={op} />
        </div>
      )}
    </li>
  );
}
