import { afterEach, describe, expect, it, vi } from "vitest";
import { MockApi, registerMockApi, setToken, clearToken } from "@openkaldera/sdk";
import { resolveHref, rewriteLinks, slug } from "./content/links";
import { guideBlurbs, toLibrary } from "./content/library";
import { orderGuides, readTranslation } from "./build/contentPlugin";
import { headings, parseMarkdown } from "./markdown/parse";
import { tokenize } from "./markdown/highlight";
import { baseFor, deref, exampleOf, flatten, groupOf, toService, typeLabel, unitOf, type JsonObject } from "./api/openapi";
import { buildUrl, canSend, curl, missing, RefusedError, send } from "./api/request";
import { impliedBy, relationsOf, roleRows, sampleName } from "./authz/model";
import { buildIndex, search } from "./search/search";

describe("links", () => {
  const targets = {
    "manual/console/overview.md": "dev:guide/console/overview",
    "manual/console": "dev:guides#console",
    "contracts/openapi/fleet.yaml": "dev:api/fleet",
  };

  it("makes anchors the way Markdown hosts do", () => {
    expect(slug("Build an app")).toBe("build-an-app");
    expect(slug("A program on the station (the edge SDK)")).toBe("a-program-on-the-station-the-edge-sdk");
    expect(slug("`defineApp` and **routes**")).toBe("defineapp-and-routes");
    expect(slug("Data — and ingest")).toBe("data--and-ingest");
  });

  it("rewrites relative links against the file they are in, leaving code and the web alone", () => {
    const md = [
      "See [the console](console/overview.md#build-an-app) and [all of it](console/).",
      "The [fleet API](../contracts/openapi/fleet.yaml) and [a script](../scripts/dev.sh). `[not](a-link.md)`",
      "[web](https://example.org/x.md) [here](#top)",
      "```",
      "[inside](console.md)",
      "```",
    ].join("\n");
    const out = rewriteLinks(md, "manual/development.md", targets);
    expect(out).toContain("[the console](dev:guide/console/overview#build-an-app)");
    expect(out).toContain("[all of it](dev:guides#console)");
    expect(out).toContain("[fleet API](dev:api/fleet)");
    expect(out).toContain("[a script](dev:file/scripts/dev.sh)");
    expect(out).toContain("`[not](a-link.md)`");
    expect(out).toContain("[web](https://example.org/x.md) [here](#top)");
    expect(out).toContain("[inside](console.md)");
    expect(rewriteLinks("[up](../console/overview.md)", "manual/edge/agent.md", targets)).toBe("[up](dev:guide/console/overview)");
  });

  it("resolves dev: hrefs to routes of the app", () => {
    expect(resolveHref("dev:guide/console/overview#build-an-app", "/developer")).toEqual({ kind: "route", to: "/developer/guides/console/overview#build-an-app", page: "guides/console/overview", anchor: "build-an-app" });
    expect(resolveHref("dev:guides#console", "/developer")).toMatchObject({ to: "/developer/guides#console" });
    expect(resolveHref("dev:decision/0042-cameras", "/developer").kind).toBe("file");
    expect(resolveHref("dev:api/fleet", "/d")).toMatchObject({ to: "/d/api/fleet" });
    expect(resolveHref("dev:authorization", "/d")).toMatchObject({ to: "/d/authorization" });
    expect(resolveHref("dev:file/scripts/dev.sh", "/d")).toEqual({ kind: "file", path: "scripts/dev.sh" });
    expect(resolveHref("#top", "/d")).toEqual({ kind: "anchor", id: "top" });
    expect(resolveHref("https://example.org", "/d")).toEqual({ kind: "external", href: "https://example.org" });
    expect(resolveHref("javascript:alert(1)", "/d").kind).toBe("file");
  });
});

describe("markdown", () => {
  it("parses nested lists, continuation lines and code inside items", () => {
    const b = parseMarkdown(["- **API:**", "  - `useT` translates and", "    re-renders.", "  - `format()` too.", "- Two", "", "  ```ts", "  const x = 1;", "  ```", "- [x] done"].join("\n"));
    expect(b).toHaveLength(1);
    const list = b[0]!;
    if (list.kind !== "list") throw new Error("not a list");
    expect(list.items).toHaveLength(3);
    const nested = list.items[0]!.children[0]!;
    expect(nested.kind === "list" && nested.items.map((i) => i.text)).toEqual(["`useT` translates and\nre-renders.", "`format()` too."]);
    expect(list.items[1]!.children[0]).toEqual({ kind: "code", lang: "ts", text: "const x = 1;" });
    expect(list.items[2]).toMatchObject({ text: "done", task: true });
  });

  it("gives headings unique anchors, aligns tables and recognises callouts", () => {
    const b = parseMarkdown(["# T", "## Run it", "## Run it", "| a | b |", "|:--|--:|", "| 1 | 2 \\| 3 |", "", "> **Note:** careful", "> still"].join("\n"));
    expect(headings(b).map((h) => h.id)).toEqual(["t", "run-it", "run-it-1"]);
    expect(b[3]).toMatchObject({ kind: "table", n: 1, align: ["left", "right"], rows: [["1", "2 | 3"]] });
    expect(b[4]).toMatchObject({ kind: "quote", callout: "note", blocks: [{ kind: "paragraph", text: "careful\nstill" }] });
  });

  it("never turns HTML into markup: it stays text", () => {
    const b = parseMarkdown("<script>alert(1)</script> and <b>x</b>");
    expect(b).toEqual([{ kind: "paragraph", text: "<script>alert(1)</script> and <b>x</b>" }]);
  });

  it("highlights comments, strings, numbers and keywords", () => {
    const kinds = tokenize('agent := sdk.Dial("") // the socket\nreturn 42', "go").filter((t) => t.kind !== "plain");
    expect(kinds).toEqual([
      { kind: "string", text: '""' },
      { kind: "comment", text: "// the socket" },
      { kind: "keyword", text: "return" },
      { kind: "number", text: "42" },
    ]);
  });
});

describe("guides", () => {
  it("orders sections and guides as the index links them, then the rest by name", () => {
    const index = ["# Docs", "", "## Getting started", "", "| [run](getting-started/run.md) | Run it. |", "", "## Platform", "", "- [b](platform/b.md)", "- [a](platform/a.md)", "- [run again](getting-started/run.md)"].join("\n");
    const files = ["edge/agent.md", "getting-started/layout.md", "getting-started/run.md", "platform/a.md", "platform/b.md", "platform/c.md"];
    const { files: order, sections } = orderGuides(index, files);
    expect(order).toEqual(["getting-started/run.md", "getting-started/layout.md", "platform/b.md", "platform/a.md", "platform/c.md", "edge/agent.md"]);
    expect(sections).toEqual([
      { id: "getting-started", title: "Getting started" },
      { id: "platform", title: "Platform" },
      { id: "edge", title: "Edge" },
    ]);
  });

  it("takes titles from the first heading, blurbs from the index, and groups by section", () => {
    const index = ["| Guide | For |", "|---|---|", "| [a.md](dev:guide/s/a) | First. |"].join("\n");
    expect([...guideBlurbs(index)]).toEqual([["s/a", "First."]]);
    const lib = toLibrary({
      index,
      guides: [{ id: "s/a", section: "s", source: "# Alpha\n\nText." }, { id: "t/b", section: "t", source: "# Beta\n\nMore." }],
      sections: [{ id: "s", title: "S" }, { id: "t", title: "T" }, { id: "empty", title: "Empty" }],
      sdks: [],
    });
    expect(lib.guides.map((g) => [g.id, g.title, g.blurb])).toEqual([["s/a", "Alpha", "First."], ["t/b", "Beta", "More."]]);
    expect(lib.sections.map((s) => [s.id, s.guides.map((g) => g.id)])).toEqual([["s", ["s/a"]], ["t", ["t/b"]]]);
  });

  it("shows a translation where there is one, with the English anchors, and English elsewhere", () => {
    const lib = toLibrary(
      {
        index: "",
        guides: [{ id: "s/a", section: "s", source: "# Alpha\n\nText.\n\n## First part\n\nMore." }, { id: "s/b", section: "s", source: "# Beta" }],
        sections: [{ id: "s", title: "Section" }],
        sdks: [],
        translations: {
          id: {
            index: "| [b.md](dev:guide/s/b) | Kedua. |",
            sections: [{ id: "s", title: "Bagian" }],
            guides: [{ id: "s/a", section: "s", source: "# Alfa\n\n[ke bawah](#bagian-pertama)\n\n## Bagian pertama\n\nLagi.", stale: true }],
          },
        },
      },
      "id",
    );
    const [a, b] = lib.guides;
    expect(lib.sections[0]!.title).toBe("Bagian");
    expect([a!.title, a!.lang, a!.stale, a!.english?.title]).toEqual(["Alfa", "id", true, "Alpha"]);
    expect(headings(a!.blocks).map((h) => h.id)).toEqual(["alpha", "first-part"]);
    expect(a!.source).toContain("[ke bawah](#first-part)");
    expect([b!.title, b!.lang, b!.blurb, b!.english]).toEqual(["Beta", "en", "Kedua.", undefined]);
  });

  it("knows a translation whose English guide has changed since", () => {
    const english = "# Alpha\n";
    const text = "<!-- Translated from ../../s/a.md version 017b70af1737 -->\n\n# Alfa\n";
    expect(readTranslation(text, english).source).toBe("# Alfa\n");
    expect(readTranslation(text, `${english}More.\n`).stale).toBe(true);
    expect(readTranslation("# Alfa\n", english)).toEqual({ source: "# Alfa\n", stale: true });
    expect(readTranslation(text, english).stale).toBe(false);
  });
});

const SPEC: JsonObject = {
  openapi: "3.1.0",
  info: { title: "kaldera demo API", version: "1.2.0", description: "Demo.\n\nMore." },
  paths: {
    "/v1/tasks": {
      get: { operationId: "listTasks", "x-permission": "planner.tasks.list", summary: "Tasks", parameters: [{ $ref: "#/components/parameters/Status" }], responses: { "200": { $ref: "#/components/responses/Tasks" } } },
      post: { operationId: "createTask", "x-permission": "planner.tasks.create on the platform, or planner.nothing.here", requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/TaskInput" } } } }, responses: { "201": { description: "Created" } } },
    },
    "/v1/tasks/{id}": { parameters: [{ name: "id", in: "path", schema: { type: "string" } }], get: { summary: "One task", responses: { "200": { description: "OK" } } } },
  },
  components: {
    parameters: { Status: { name: "status", in: "query", schema: { type: "array", items: { $ref: "#/components/schemas/Status" } } } },
    responses: { Tasks: { description: "The tasks", content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Task" } } } } } },
    schemas: {
      Status: { type: "string", enum: ["open", "done"] },
      Base: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
      Task: { allOf: [{ $ref: "#/components/schemas/Base" }, { type: "object", properties: { title: { type: "string" }, depth_m: { type: ["number", "null"], description: "Depth, in metres." }, parent: { $ref: "#/components/schemas/Task" } } }] },
      TaskInput: { type: "object", properties: { title: { type: "string", example: "Check ST01" } } },
      Loop: { $ref: "#/components/schemas/Loop" },
    },
  },
};

describe("openapi", () => {
  it("resolves $refs, merges allOf and labels types", () => {
    expect(deref(SPEC, { $ref: "#/components/schemas/Status" })).toEqual({ node: { type: "string", enum: ["open", "done"] }, ref: "#/components/schemas/Status" });
    expect(deref(SPEC, { $ref: "#/components/schemas/Loop" }).node).toBeNull();
    expect(deref(SPEC, { $ref: "#/nowhere" }).node).toBeNull();
    const task = flatten(SPEC, { $ref: "#/components/schemas/Task" })!;
    expect(Object.keys(task.properties as object)).toEqual(["id", "title", "depth_m", "parent"]);
    expect(task.required).toEqual(["id"]);
    expect(typeLabel(SPEC, { type: "array", items: { $ref: "#/components/schemas/Task" } })).toBe("array of Task");
    expect(typeLabel(SPEC, { type: ["number", "null"] })).toBe("number | null");
    expect(unitOf("Depth, in metres.")).toBe("metres");
    expect(unitOf("Round-trip time (ms)")).toBe("ms");
    expect(unitOf("The station id")).toBeNull();
  });

  it("builds examples from schemas, cutting reference loops", () => {
    expect(exampleOf(SPEC, { $ref: "#/components/schemas/Task" })).toEqual({ id: "3f6c1e0a-5b2d-4c1e-9a7f-2d8e6b4c1a90", title: "string", depth_m: 0, parent: null });
    expect(exampleOf(SPEC, { $ref: "#/components/schemas/TaskInput" })).toEqual({ title: "Check ST01" });
  });

  it("turns a spec into grouped operations with their parameters, bodies, responses and permissions", () => {
    const s = toService({ id: "planner", doc: SPEC, api: { base: "/api/planner", routes: [] } }, new Set(["planner.tasks.list", "planner.tasks.create"]));
    expect(s.title).toBe("kaldera demo API");
    expect(s.operations.map((o) => o.key)).toEqual(["listTasks", "createTask", "get-v1-tasks-id"]);
    const [list, create, one] = s.operations;
    expect(list!.params[0]).toMatchObject({ name: "status", in: "query", required: false });
    expect(list!.responses[0]).toMatchObject({ status: "200", description: "The tasks" });
    expect(create!.permissions).toEqual(["planner.tasks.create"]);
    expect(create!.body).toMatchObject({ required: true });
    expect(one!.params[0]).toMatchObject({ name: "id", in: "path", required: true });
    expect(s.groups.map((g) => [g.name, g.operations.length])).toEqual([["tasks", 3]]);
  });

  it("groups by tag, else by the first path segment after the version and the service's own name", () => {
    expect(groupOf("qc", "/v1/qc/streams")).toBe("streams");
    expect(groupOf("fdsnws", "/fdsnws/station/1/query")).toBe("station");
    expect(groupOf("platform", "/v1/waveforms:upload")).toBe("waveforms");
    expect(groupOf("x", "/v1/a", ["Things"])).toBe("Things");
    expect(groupOf("events", "/v1/events/{id}/propose")).toBe("events");
    expect(groupOf("events", "/v1/events")).toBe("events");
  });

  it("finds the console path for each route of a spec served by several services", () => {
    const api = { base: null, routes: [{ prefix: "/v1/segments", base: "/api/data" }, { prefix: "/v1/segments:upload", base: "/api/ingest" }] };
    expect(baseFor(api, "/v1/segments/usage")).toBe("/api/data");
    expect(baseFor(api, "/v1/segments:upload")).toBe("/api/ingest");
    expect(baseFor(api, "/v1/other")).toBeNull();
    expect(baseFor({ base: "/api/qc", routes: [] }, "/v1/qc/streams")).toBe("/api/qc");
  });
});

describe("try it", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearToken();
  });

  const params = [
    { name: "id", in: "path", required: true, description: "", schema: { type: "string" }, example: undefined, deprecated: false },
    { name: "kind", in: "query", required: false, description: "", schema: { type: "array" }, example: undefined, deprecated: false },
    { name: "q", in: "query", required: false, description: "", schema: { type: "string" }, example: undefined, deprecated: false },
  ];

  it("fills the path and the query", () => {
    expect(buildUrl("/api/x", "/v1/tasks/{id}", params, { id: "a b", kind: "visit, repair", q: "" })).toBe("/api/x/v1/tasks/a%20b?kind=visit&kind=repair");
    expect(missing("/v1/tasks/{id}", { id: " " })).toEqual(["id"]);
  });

  it("never sends a request that is not a GET", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const m of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
      expect(canSend(m)).toBe(false);
      await expect(send(m, "/api/planner/v1/tasks", fetchSpy)).rejects.toBeInstanceOf(RefusedError);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends a GET with the person's token and reports status, time and the JSON pretty-printed", async () => {
    setToken("tok-123");
    const fetchSpy = vi.fn(async () => new Response('{"a":1}', { status: 200, headers: { "Content-Type": "application/json" } }));
    const r = await send("get", "/api/qc/v1/qc/streams", fetchSpy as unknown as typeof fetch);
    const init = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe("GET");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok-123");
    expect(r).toMatchObject({ status: 200, json: true, body: '{\n  "a": 1\n}', bytes: 7 });
    expect(r.ms).toBeGreaterThanOrEqual(0);
  });

  it("answers from an app's preview model when one owns the path", async () => {
    registerMockApi(new MockApi("/api/devtest").get("/v1/ping", () => ({ pong: true })));
    const fetchSpy = vi.fn();
    const r = await send("GET", "/api/devtest/v1/ping", fetchSpy);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r).toMatchObject({ status: 200, body: '{\n  "pong": true\n}' });
  });

  it("writes curl with a placeholder token, never the real one", () => {
    setToken("secret-token");
    const c = curl("post", "https://console.example.org/api/x/v1/tasks", '{"title":"it\'s"}');
    expect(c).toContain('-H "Authorization: Bearer $KALDERA_TOKEN"');
    expect(c).toContain(`--data '{"title":"it'\\''s"}'`);
    expect(c).not.toContain("secret-token");
  });
});

describe("authorization model", () => {
  const model = [
    "type platform",
    "  relations",
    "    define admin: [user]",
    "    define owner: [user, service, group#member, group#member with valid_until] or admin",
    "    define operator: [user] or owner",
    "    define reviewer: [user] or owner",
    "    define analyst: [user] or reviewer",
    "    define viewer: [user, user:*] or analyst or operator",
    "    # Everyday work",
    "    define contributor: analyst or operator",
    "type station",
    "  relations",
    "    define viewer: [user] or viewer from parent",
  ].join("\n");

  it("reads which roles imply which, and stacks them strongest first", () => {
    const rel = relationsOf(model, "platform");
    expect(rel.get("viewer")).toEqual(["analyst", "operator"]);
    expect(relationsOf(model, "station").get("viewer")).toEqual([]);
    expect(roleRows(rel)).toEqual([["admin"], ["owner"], ["operator", "reviewer"], ["analyst"], ["contributor", "viewer"]]);
    expect(impliedBy(rel, "analyst").sort()).toEqual(["admin", "owner", "reviewer"]);
  });

  it("writes example names from patterns", () => {
    expect(sampleName("registry", "volcanoes/{volcano}/stations/{station}")).toBe("//registry.openkaldera.org/volcanoes/volcano1/stations/ST01");
    expect(sampleName("planner", "tasks/{task}")).toBe("//planner.openkaldera.org/tasks/task-1");
  });
});

describe("search", () => {
  const lib = toLibrary({
    index: "",
    guides: [
      { id: "console/overview", section: "console", source: "# Console\n\nThe web console.\n\n## Build an app\n\nHow." },
      { id: "platform/seismic", section: "platform", source: "# Seismic\n\nOne official catalogue." },
    ],
    sections: [{ id: "console", title: "Console" }, { id: "platform", title: "Platform" }],
    sdks: [],
  });
  const events = toService(
    { id: "events", api: { base: "/api/events", routes: [] }, doc: { info: { title: "kaldera events API" }, paths: { "/v1/events": { get: { operationId: "listEvents", summary: "Events in a catalogue" } }, "/v1/events/{id}": { get: { summary: "One event" } }, "/v1/catalogues": { get: { summary: "Catalogues", "x-permission": "events.catalogues.list" } } } } },
    new Set(["events.catalogues.list"]),
  );
  const perms = [{ name: "planner.tasks.list", service: "planner", type: "platform", relation: "contributor", authenticated: false, delegable: true, routes: ["GET /v1/tasks"] }];
  const index = buildIndex(lib, [events], perms);

  it("finds endpoints by path, best match first", () => {
    const hits = search(index, "/v1/events");
    expect(hits.map((h) => h.title)).toEqual(["/v1/events", "/v1/events/{id}"]);
    expect(hits[0]!.to).toBe("api/events?op=listEvents");
  });

  it("finds a word across kinds, and permissions by name", () => {
    const kinds = search(index, "catalogue").map((h) => h.kind);
    expect(kinds).toEqual(expect.arrayContaining(["guide", "endpoint"]));
    expect(search(index, "planner.tasks")[0]).toMatchObject({ kind: "permission", title: "planner.tasks.list" });
    expect(search(index, "build an app")[0]).toMatchObject({ kind: "section", to: "guides/console/overview#build-an-app", context: "Console" });
    expect(search(index, "  ")).toEqual([]);
  });
});
