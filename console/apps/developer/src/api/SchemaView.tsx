/** A schema as a readable tree: each property with its type, whether it is required, its unit, enum values and description. */
import { clsx } from "clsx";
import { ChevronRight } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { messages } from "../messages";
import { deref, flatten, refName, typeLabel, unitOf, type Json, type JsonObject } from "./openapi";

const isObj = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a node expands into: its properties, its items' properties, or its alternatives. */
function children(doc: JsonObject, schema: Json | undefined): { kind: "props" | "items" | "map" | "alts"; node: JsonObject } | null {
  const node = flatten(doc, schema);
  if (!node) return null;
  if (isObj(node.properties) && Object.keys(node.properties).length) return { kind: "props", node };
  for (const k of ["oneOf", "anyOf"] as const) if (Array.isArray(node[k])) return { kind: "alts", node };
  if (node.items !== undefined) {
    const inner = children(doc, node.items);
    if (inner) return { kind: "items", node };
  }
  if (isObj(node.additionalProperties) && children(doc, node.additionalProperties)) return { kind: "map", node };
  return null;
}

function Constraints({ node }: { node: JsonObject }) {
  const t = useT(messages);
  const bits: string[] = [];
  if (typeof node.format === "string") bits.push(node.format);
  for (const [k, label] of [["minimum", "≥"], ["maximum", "≤"], ["exclusiveMinimum", ">"], ["exclusiveMaximum", "<"]] as const) if (typeof node[k] === "number") bits.push(`${label} ${node[k]}`);
  if (typeof node.minLength === "number") bits.push(t("minLength", { n: node.minLength }));
  if (typeof node.maxLength === "number") bits.push(t("maxLength", { n: node.maxLength }));
  if (typeof node.maxItems === "number") bits.push(t("maxItems", { n: node.maxItems }));
  if (typeof node.pattern === "string") bits.push(`/${node.pattern}/`);
  if (node.default !== undefined) bits.push(t("defaultValue", { value: JSON.stringify(node.default) }));
  if (!bits.length) return null;
  return <span className="font-mono text-xs text-fg-subtle">{bits.join(" · ")}</span>;
}

export function Enum({ values }: { values: Json[] }) {
  const t = useT(messages);
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1">
      <span className="text-xs text-fg-subtle">{t("oneOfValues")}</span>
      {values.slice(0, 40).map((v, i) => (
        <code key={i} className="rounded bg-surface-2 px-1.5 py-px font-mono text-xs text-fg">
          {typeof v === "string" ? v : JSON.stringify(v)}
        </code>
      ))}
    </span>
  );
}

function Row({ doc, name, schema, required, seen, depth }: { doc: JsonObject; name: string; schema: Json | undefined; required: boolean; seen: string[]; depth: number }) {
  const t = useT(messages);
  const { node, ref } = deref(doc, schema);
  const n = flatten(doc, schema) ?? node ?? {};
  const description = typeof n.description === "string" ? n.description : "";
  const unit = unitOf(description);
  const values = Array.isArray(n.enum) ? n.enum : isObj(n.items) && Array.isArray(deref(doc, n.items).node?.enum) ? (deref(doc, n.items).node!.enum as Json[]) : null;
  const loop = ref !== null && seen.includes(ref);
  const sub = loop || depth > 8 ? null : children(doc, schema);
  const head = (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <code translate="no" className="font-mono text-[0.8125rem] font-semibold text-fg">{name}</code>
      <span className="font-mono text-xs text-fg-muted">{typeLabel(doc, schema)}</span>
      {required && <span className="text-xs font-medium text-bad">{t("required")}</span>}
      {unit && <span className="rounded bg-teal-soft px-1.5 text-xs text-teal">{unit}</span>}
      {n.readOnly === true && <span className="text-xs text-fg-subtle">{t("readOnly")}</span>}
      {n.deprecated === true && <span className="text-xs text-warn">{t("deprecated")}</span>}
      <Constraints node={n} />
    </span>
  );
  const body = (
    <>
      {description && <span className="mt-0.5 block whitespace-pre-line text-[0.8125rem] text-fg-muted">{description}</span>}
      {values && <Enum values={values} />}
      {loop && <span className="mt-0.5 block text-xs text-fg-subtle">{t("recursive", { name: refName(ref!) })}</span>}
    </>
  );
  if (!sub)
    return (
      <li className="py-2">
        {head}
        {body}
      </li>
    );
  return (
    <li className="py-2">
      <details className="group/row">
        <summary className="flex cursor-pointer list-none items-start gap-1 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-subtle transition-transform group-open/row:rotate-90" />
          <span className="block min-w-0 flex-1">
            {head}
            {body}
          </span>
        </summary>
        <div className="ms-2 mt-1 border-s border-line ps-3">
          <SchemaTree doc={doc} schema={schema} seen={ref ? [...seen, ref] : seen} depth={depth + 1} />
        </div>
      </details>
    </li>
  );
}

/** The values a schema (or the items of an array schema) is limited to. */
export function enumOf(doc: JsonObject, schema: Json | undefined): Json[] | null {
  const n = flatten(doc, schema);
  if (!n) return null;
  if (Array.isArray(n.enum)) return n.enum;
  const items = n.items !== undefined ? deref(doc, n.items).node : null;
  return items && Array.isArray(items.enum) ? items.enum : null;
}

/** The properties of a schema (following arrays, maps and alternatives). Nested objects open on demand. */
export function SchemaTree({ doc, schema, seen = [], depth = 0 }: { doc: JsonObject; schema: Json | undefined; seen?: string[]; depth?: number }) {
  const t = useT(messages);
  const c = children(doc, schema);
  const top = deref(doc, schema);
  const here = top.ref && !seen.includes(top.ref) ? [...seen, top.ref] : seen;
  if (!c) {
    const n = flatten(doc, schema);
    return (
      <div className="py-1 text-sm">
        <span className="font-mono text-xs text-fg-muted">{typeLabel(doc, schema) || t("anyValue")}</span>
        {n && typeof n.description === "string" && <p className="mt-0.5 text-[0.8125rem] text-fg-muted">{n.description}</p>}
        {n && Array.isArray(n.enum) && <Enum values={n.enum} />}
      </div>
    );
  }
  if (c.kind === "items")
    return (
      <div>
        <p className="mb-1 text-xs text-fg-subtle">{t("arrayOf", { type: typeLabel(doc, c.node.items) })}</p>
        <SchemaTree doc={doc} schema={c.node.items} seen={here} depth={depth} />
      </div>
    );
  if (c.kind === "map")
    return (
      <div>
        <p className="mb-1 text-xs text-fg-subtle">{t("mapOf", { type: typeLabel(doc, c.node.additionalProperties) })}</p>
        <SchemaTree doc={doc} schema={c.node.additionalProperties} seen={here} depth={depth} />
      </div>
    );
  if (c.kind === "alts") {
    const alts = (c.node.oneOf ?? c.node.anyOf) as Json[];
    return (
      <div>
        <p className="mb-1 text-xs text-fg-subtle">{t("oneOfSchemas")}</p>
        <ul className="space-y-2">
          {alts.map((a, i) => (
            <li key={i} className="rounded-md border border-line p-2">
              <SchemaTree doc={doc} schema={a} seen={here} depth={depth + 1} />
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const props = c.node.properties as JsonObject;
  const required = new Set(Array.isArray(c.node.required) ? c.node.required.map(String) : []);
  return (
    <ul className={clsx("divide-y divide-line")}>
      {Object.entries(props).map(([name, s]) => (
        <Row key={name} doc={doc} name={name} schema={s} required={required.has(name)} seen={here} depth={depth} />
      ))}
    </ul>
  );
}
