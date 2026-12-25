/** OpenAPI documents as the reference shows them: services, their operations grouped, and schemas with $ref resolved. */
import type { ApiBase, Content } from "../content/types";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };
export type Schema = JsonObject;

export const METHODS = ["get", "post", "put", "patch", "delete"] as const;
export type Method = (typeof METHODS)[number];

export type Param = { name: string; in: string; required: boolean; description: string; schema: Schema | null; example: Json | undefined; deprecated: boolean };
export type Media = { type: string; schema: Schema | null; examples: { name: string; value: Json }[] };
export type Body = { required: boolean; description: string; content: Media[] };
export type Response = { status: string; description: string; content: Media[] };

export type Operation = {
  /** The deep-link key: the operationId, or the method and path. */
  key: string;
  operationId: string | null;
  method: Method;
  path: string;
  summary: string;
  description: string;
  /** The x-permission text as written. */
  permission: string | null;
  /** The permission names it mentions. */
  permissions: string[];
  params: Param[];
  body: Body | null;
  responses: Response[];
  group: string;
  deprecated: boolean;
};

export type Service = {
  id: string;
  title: string;
  version: string;
  description: string;
  api: ApiBase;
  operations: Operation[];
  groups: { name: string; operations: Operation[] }[];
  doc: JsonObject;
  error: string | null;
};

const isObj = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The node a local `$ref` ("#/components/schemas/Task") points at; undefined when it points nowhere. */
export function pointer(doc: JsonObject, ref: string): Json | undefined {
  if (!ref.startsWith("#/")) return undefined;
  let node: Json | undefined = doc;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    node = isObj(node) ? node[key] : undefined;
    if (node === undefined) return undefined;
  }
  return node;
}

/** Follows `$ref`s until a node without one (at most 32, so a loop of references ends). Sibling keys win. */
export function deref(doc: JsonObject, node: Json | undefined): { node: JsonObject | null; ref: string | null } {
  let cur = node;
  let first: string | null = null;
  const extra: JsonObject = {};
  for (let n = 0; n < 32 && isObj(cur) && typeof cur.$ref === "string"; n++) {
    first ??= cur.$ref;
    for (const [k, v] of Object.entries(cur)) if (k !== "$ref" && !(k in extra)) extra[k] = v;
    cur = pointer(doc, cur.$ref);
  }
  if (!isObj(cur)) return { node: null, ref: first };
  if (typeof cur.$ref === "string") return { node: null, ref: first };
  return { node: Object.keys(extra).length ? { ...cur, ...extra } : cur, ref: first };
}

/** The name of a reference: the last part of its pointer. */
export const refName = (ref: string) => ref.slice(ref.lastIndexOf("/") + 1);

/** The type to show: "string", "integer | null", "array of Task", "Task". */
export function typeLabel(doc: JsonObject, schema: Json | undefined): string {
  if (isObj(schema) && typeof schema.$ref === "string") return refName(schema.$ref);
  const { node } = deref(doc, schema);
  if (!node) return "";
  const t = node.type;
  const types = Array.isArray(t) ? t.map(String) : typeof t === "string" ? [t] : [];
  const nonNull = types.filter((x) => x !== "null");
  let base = nonNull.join(" | ");
  if (nonNull.includes("array") || (!base && node.items)) base = `array of ${typeLabel(doc, node.items) || "any"}`;
  for (const k of ["oneOf", "anyOf"] as const) if (!base && Array.isArray(node[k])) base = (node[k] as Json[]).map((s) => typeLabel(doc, s)).filter(Boolean).join(" | ");
  if (!base && Array.isArray(node.allOf)) base = (node.allOf as Json[]).map((s) => typeLabel(doc, s)).filter(Boolean).join(" & ");
  if (!base && (node.properties || node.additionalProperties)) base = "object";
  if (!base && node.enum) base = "enum";
  if (node.nullable === true || types.includes("null")) base = base ? `${base} | null` : "null";
  return base;
}

/** allOf merged into one object schema (properties and required lists joined). */
export function flatten(doc: JsonObject, schema: Json | undefined, depth = 0): JsonObject | null {
  const { node } = deref(doc, schema);
  if (!node) return null;
  if (!Array.isArray(node.allOf) || depth > 8) return node;
  const merged: JsonObject = { ...node, allOf: null };
  delete merged.allOf;
  const props: JsonObject = {};
  const required: string[] = [];
  for (const part of [...(node.allOf as Json[]), { ...node, allOf: null }]) {
    const p = flatten(doc, part, depth + 1);
    if (!p) continue;
    if (isObj(p.properties)) Object.assign(props, p.properties);
    if (Array.isArray(p.required)) required.push(...p.required.map(String));
    for (const k of ["type", "description", "additionalProperties"]) if (p[k] !== undefined && merged[k] === undefined) merged[k] = p[k]!;
  }
  if (Object.keys(props).length) merged.properties = props;
  if (required.length) merged.required = [...new Set(required)];
  return merged;
}

const UNIT = /(?:\bin\s+|\bunits?:?\s+|\()(milliseconds|seconds|minutes|hours|days|metres|meters|millimetres|millimeters|kilometres|km|mm|ms|nm\/s|µm\/s|µrad|microradians|degrees|°C|hPa|Hz|dB|bytes|kbps|Wh\/day|percent|%|UTC)(?=[\s).,;]|$)/i;

/** A unit named in a description ("in metres", "(ms)"), to show beside the type. */
export function unitOf(description: string): string | null {
  return UNIT.exec(description)?.[1] ?? null;
}

const fmtExample: Record<string, Json> = {
  "date-time": "2026-12-01T06:00:00Z",
  date: "2026-12-01",
  uuid: "3f6c1e0a-5b2d-4c1e-9a7f-2d8e6b4c1a90",
  email: "someone@example.org",
  uri: "https://example.org/",
};

/** An example value for a schema: its own example, else one built from its type (refs followed, loops cut). */
export function exampleOf(doc: JsonObject, schema: Json | undefined, seen: string[] = []): Json {
  if (isObj(schema) && typeof schema.$ref === "string") {
    if (seen.includes(schema.$ref) || seen.length > 6) return null;
    seen = [...seen, schema.$ref];
  }
  const node = flatten(doc, schema);
  if (!node) return null;
  if (node.example !== undefined) return node.example;
  if (Array.isArray(node.examples) && node.examples.length) return node.examples[0]!;
  if (node.default !== undefined) return node.default;
  if (Array.isArray(node.enum) && node.enum.length) return node.enum[0]!;
  if (node.const !== undefined) return node.const;
  for (const k of ["oneOf", "anyOf"] as const) if (Array.isArray(node[k]) && (node[k] as Json[]).length) return exampleOf(doc, (node[k] as Json[])[0], seen);
  const types = Array.isArray(node.type) ? node.type.map(String) : [str(node.type)];
  const t = types.find((x) => x && x !== "null") ?? (node.properties ? "object" : node.items ? "array" : "");
  switch (t) {
    case "string":
      return fmtExample[str(node.format)] ?? "string";
    case "integer":
      return typeof node.minimum === "number" ? node.minimum : 0;
    case "number":
      return typeof node.minimum === "number" ? node.minimum : 0.0;
    case "boolean":
      return true;
    case "array":
      return [exampleOf(doc, node.items, seen)];
    case "object": {
      const out: JsonObject = {};
      if (isObj(node.properties)) for (const [k, v] of Object.entries(node.properties)) out[k] = exampleOf(doc, v, seen);
      return out;
    }
    default:
      return null;
  }
}

function media(doc: JsonObject, content: Json | undefined): Media[] {
  if (!isObj(content)) return [];
  return Object.entries(content).map(([type, raw]) => {
    const m = isObj(raw) ? raw : {};
    const examples: Media["examples"] = [];
    if (m.example !== undefined) examples.push({ name: "", value: m.example });
    if (isObj(m.examples)) {
      for (const [name, ex] of Object.entries(m.examples)) {
        const e = deref(doc, ex).node;
        if (e && e.value !== undefined) examples.push({ name: str(e.summary) || name, value: e.value });
      }
    }
    return { type, schema: isObj(m.schema) ? m.schema : null, examples };
  });
}

function params(doc: JsonObject, list: Json | undefined): Param[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw) => {
    const p = deref(doc, raw).node;
    if (!p || !p.name) return [];
    return [{
      name: str(p.name),
      in: str(p.in),
      required: p.required === true || p.in === "path",
      description: str(p.description),
      schema: isObj(p.schema) ? p.schema : null,
      example: p.example !== undefined ? p.example : isObj(p.schema) ? deref(doc, p.schema).node?.example : undefined,
      deprecated: p.deprecated === true,
    }];
  });
}

const PERMISSION = /\b[a-z][a-zA-Z]*\.[a-z][a-zA-Z]*\.[a-z][a-zA-Z]*\b/g;

/** The group an operation is listed under: its first tag, else the first path segment after the version. */
export function groupOf(serviceId: string, path: string, tags?: Json): string {
  if (Array.isArray(tags) && typeof tags[0] === "string") return tags[0];
  const segs = path
    .split("/")
    .filter(Boolean)
    .map((s) => s.replace(/:.*$/, ""))
    .filter((s) => !/^v\d+$/.test(s));
  // A service's own name in front of its collections (/v1/qc/streams) is not a group; its own collection is.
  if (segs[0] === serviceId && segs[1] && !segs[1].startsWith("{")) segs.shift();
  return segs.find((s) => !s.startsWith("{") && !/^\d+$/.test(s)) ?? "/";
}

export const opKey = (method: string, path: string, operationId?: string | null) =>
  operationId || `${method}-${path}`.toLowerCase().replace(/[{}]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A spec as the reference shows it. `known` is the set of permission names, to pick them out of x-permission prose. */
export function toService(spec: Content["specs"][number], known: ReadonlySet<string>): Service {
  const doc = isObj(spec.doc) ? spec.doc : {};
  const info = isObj(doc.info) ? doc.info : {};
  const operations: Operation[] = [];
  if (isObj(doc.paths)) {
    for (const [path, rawItem] of Object.entries(doc.paths)) {
      const item = deref(doc, rawItem).node;
      if (!item) continue;
      const shared = params(doc, item.parameters);
      for (const method of METHODS) {
        const op = item[method];
        if (!isObj(op)) continue;
        const own = params(doc, op.parameters);
        const all = [...shared.filter((p) => !own.some((o) => o.name === p.name && o.in === p.in)), ...own];
        const permission = typeof op["x-permission"] === "string" ? op["x-permission"] : Array.isArray(op["x-permission"]) ? op["x-permission"].join(", ") : null;
        const mentioned = permission ? [...new Set(permission.match(PERMISSION) ?? [])].filter((p) => known.has(p)) : [];
        const body = deref(doc, op.requestBody).node;
        const responses = isObj(op.responses)
          ? Object.entries(op.responses).map(([status, raw]) => {
              const r = deref(doc, raw).node ?? {};
              return { status, description: str(r.description), content: media(doc, r.content) };
            })
          : [];
        const operationId = str(op.operationId) || null;
        operations.push({
          key: opKey(method, path, operationId),
          operationId,
          method,
          path,
          summary: str(op.summary),
          description: str(op.description),
          permission,
          permissions: mentioned,
          params: all,
          body: body ? { required: body.required === true, description: str(body.description), content: media(doc, body.content) } : null,
          responses,
          group: groupOf(spec.id, path, op.tags),
          deprecated: op.deprecated === true,
        });
      }
    }
  }
  const groups: Service["groups"] = [];
  for (const op of operations) {
    let g = groups.find((x) => x.name === op.group);
    if (!g) groups.push((g = { name: op.group, operations: [] }));
    g.operations.push(op);
  }
  return {
    id: spec.id,
    title: str(info.title) || spec.id,
    version: str(info.version),
    description: str(info.description),
    api: spec.api,
    operations,
    groups,
    doc,
    error: spec.error ?? null,
  };
}

/** The console path prefix that reaches `path` of a service, or null when the console cannot reach it. */
export function baseFor(api: ApiBase, path: string): string | null {
  const route = api.routes.filter((r) => path === r.prefix || path.startsWith(r.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  return route?.base ?? api.base;
}

/** A service's title without the platform's name ("planner API"); `short` also drops the word API ("planner"). */
export function shortTitle(title: string, short = true): string {
  const t = title.replace(/^kaldera\s+/i, "");
  return (short ? t.replace(/\s+API$/i, "") : t).trim() || title;
}
