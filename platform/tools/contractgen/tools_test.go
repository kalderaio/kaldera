package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testAviation = `
paths:
  /v1/notices:
    get:
      operationId: listNotices
      summary: Notices
      x-permission: aviation.notices.list
      parameters: [{ name: volcano, in: query, schema: { type: string } }, { name: limit, in: query, schema: { type: integer, maximum: 500 } }]
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                properties:
                  notices: { type: array, items: { type: object, properties: { id: { type: string }, remarks: { type: string } } } }
    post:
      operationId: createNotice
      summary: Create a draft
      x-permission: aviation.notices.create
      requestBody: { content: { application/json: { schema: { $ref: "#/components/schemas/NoticeIn" } } } }
  /v1/notices/{id}:
    parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
    get:
      operationId: getNotice
      summary: One notice
      x-permission: aviation.notices.list
      responses: { "200": { content: { application/json: { schema: { type: object, properties: { remarks: { type: string } } } } } } }
  /v1/notices/{id}/submit:
    post:
      operationId: submitNotice
      summary: Submit
      x-permission: aviation.notices.create
      requestBody: { content: { application/json: { schema: { type: object } } } }
  /v1/notices/{id}/send:
    post:
      operationId: sendNotice
      summary: Send
      x-permission: aviation.notices.send
      x-step-up: true
    get:
      operationId: peekSend
      summary: A read that is marked step-up in this test only
      x-permission: aviation.notices.list
  /v1/measure:
    post:
      operationId: measure
      summary: Measures of a window; writes nothing
      x-permission: aviation.notices.list
      x-read-only: true
      requestBody: { content: { application/json: { schema: { type: object, required: [start], properties: { start: { type: string }, channels: { type: array, items: { type: string } } } } } } }
      responses: { "200": { content: { application/json: { schema: { type: object } } } } }
  /v1/settings:
    get:
      operationId: getSettings
      summary: Settings
      x-permission: aviation.notices.list
  /v1/secret:
    get:
      operationId: getSecret
      summary: First-party only
      x-permission: aviation.secret.read
components:
  schemas:
    NoticeIn: { type: object, properties: { remarks: { type: string } } }
`

const testAssistant = `
paths: {}
components:
  schemas:
    Block: { oneOf: [{ $ref: "#/components/schemas/TableBlock" }] }
    TableBlock:
      type: object
      required: [kind, id, title, made]
      properties: { kind: { const: table }, id: { type: string }, title: { type: string }, made: { type: string, readOnly: true } }
    DraftKind: { type: string, enum: [vona] }
`

type toolsFixture struct {
	spec      toolsSpec
	perms     map[string]permission
	reg       Registry
	contracts map[string]*contract
	ops       []Operation
}

func newToolsFixture(t *testing.T) *toolsFixture {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "contracts", "openapi")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, src := range map[string]string{"aviation": testAviation, "assistant": testAssistant} {
		if err := os.WriteFile(filepath.Join(dir, name+".yaml"), []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	contracts, err := readContracts(root)
	if err != nil {
		t.Fatal(err)
	}
	ops, err := readOperations(root)
	if err != nil {
		t.Fatal(err)
	}
	for i, o := range ops {
		if o.ID == "peekSend" {
			ops[i].StepUp = true
		}
	}
	no := false
	return &toolsFixture{
		spec: toolsSpec{
			App:      "assistant",
			Profiles: map[string]map[string]int{"list": {"items": 25}, "record": {}},
			Read: []readEntry{
				{Op: "aviation.listNotices", Profile: "list", Items: "/notices", Cite: "/aviation/notices?volcano={volcano}", ItemCite: "/aviation/notices/{@id}", Untrusted: []string{"/notices/*/remarks"}, Clamp: map[string]int{"limit": 50}},
				{Op: "aviation.getNotice", Profile: "record", Cite: "/aviation/notices/{id}"},
			},
			Views:  []viewEntry{{Name: "show_table", Block: "TableBlock", Description: "A table."}},
			Drafts: []draftEntry{{Kind: "vona", By: "person", Create: "aviation.createNotice", Open: "/aviation/compose?assistantDraft={draft}", Saved: "/aviation/compose/{id}"}},
		},
		perms: map[string]permission{
			"assistant.chat.use":      {},
			"assistant.usage.read":    {Delegable: &no},
			"aviation.notices.list":   {},
			"aviation.notices.create": {},
			"aviation.notices.send":   {},
			"aviation.secret.read":    {Delegable: &no},
			"aviation.notices.extra":  {},
		},
		reg: Registry{Apps: map[string]App{"assistant": {Kind: "console", Permissions: []string{
			"assistant.chat.use", "assistant.usage.read", "aviation.notices.create", "aviation.notices.list",
		}}}},
		contracts: contracts,
		ops:       ops,
	}
}

func (f *toolsFixture) build() (*Catalogue, error) {
	return buildCatalogue(f.spec, f.contracts, f.ops, f.perms, f.reg)
}

func (f *toolsFixture) declare(p ...string) {
	a := f.reg.Apps["assistant"]
	a.Permissions = append(append([]string{}, a.Permissions...), p...)
	f.reg.Apps["assistant"] = a
}

func TestToolsCatalogue(t *testing.T) {
	cat, err := newToolsFixture(t).build()
	if err != nil {
		t.Fatal(err)
	}
	if len(cat.Tools) != 2 || cat.Tools[0].Name != "aviation_list_notices" || cat.Tools[1].Name != "aviation_get_notice" {
		t.Fatalf("tools %+v", cat.Tools)
	}
	in, _ := json.Marshal(cat.Tools[1].InputSchema)
	if string(in) != `{"additionalProperties":false,"properties":{"id":{"type":"string"}},"required":["id"],"type":"object"}` {
		t.Errorf("getNotice input %s", in)
	}
	if d := cat.Tools[0].InputSchema["properties"].(map[string]any)["limit"].(map[string]any)["description"]; !strings.Contains(d.(string), "At most 50") {
		t.Errorf("clamp not described: %v", d)
	}
	view, _ := json.Marshal(cat.Views[0].InputSchema)
	if string(view) != `{"additionalProperties":false,"properties":{"title":{"type":"string"}},"required":["title"],"type":"object"}` {
		t.Errorf("view input %s", view)
	}
	d := cat.Drafts[0]
	if !d.HumanClickOnly || d.Create == nil || d.Create.Path != "/v1/notices" || d.Create.RequestSchema["properties"] == nil {
		t.Errorf("draft %+v", d)
	}
	if strings.Join(cat.Egress, ",") != "aviation" {
		t.Errorf("egress %v", cat.Egress)
	}
}

func TestToolsCatalogueReadOnlyPost(t *testing.T) {
	f := newToolsFixture(t)
	f.spec.Read = append(f.spec.Read, readEntry{Op: "aviation.measure", Profile: "record", Cite: "/aviation?start={start}"})
	cat, err := f.build()
	if err != nil {
		t.Fatal(err)
	}
	m := cat.Tools[2]
	in, _ := json.Marshal(m.InputSchema)
	if m.Method != "POST" || !m.Body || string(in) != `{"additionalProperties":false,"properties":{"channels":{"items":{"type":"string"},"type":"array"},"start":{"type":"string"}},"required":["start"],"type":"object"}` {
		t.Errorf("measure %+v %s", m, in)
	}
}

func TestToolsCatalogueRejects(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(f *toolsFixture)
		want   string
	}{
		"a read tool that is not GET": {func(f *toolsFixture) {
			f.spec.Read = append(f.spec.Read, readEntry{Op: "aviation.createNotice", Profile: "record", Cite: "/aviation"})
		}, "GET only"},
		"a step-up operation": {func(f *toolsFixture) {
			f.spec.Read = append(f.spec.Read, readEntry{Op: "aviation.peekSend", Profile: "record", Cite: "/aviation"})
		}, "x-step-up"},
		"a permission the app does not declare": {func(f *toolsFixture) {
			f.reg.Apps["assistant"] = App{Kind: "console", Permissions: []string{"aviation.notices.create"}}
		}, "aviation.notices.list is not declared"},
		"a permission that is not delegable": {func(f *toolsFixture) {
			f.declare("aviation.secret.read")
			f.spec.Read = append(f.spec.Read, readEntry{Op: "aviation.getSecret", Profile: "record", Cite: "/aviation"})
		}, "aviation.secret.read is not delegable"},
		"a permission that does not exist": {func(f *toolsFixture) {
			delete(f.perms, "aviation.notices.list")
		}, "not in permissions.yaml"},
		"an unknown operation": {func(f *toolsFixture) {
			f.spec.Read = append(f.spec.Read, readEntry{Op: "aviation.flyNotice", Profile: "record", Cite: "/aviation"})
		}, "no operationId flyNotice"},
		"a settings route": {func(f *toolsFixture) {
			f.spec.Read = append(f.spec.Read, readEntry{Op: "aviation.getSettings", Profile: "record", Cite: "/aviation"})
		}, "settings routes are never"},
		"a cite with a parameter the route lacks": {func(f *toolsFixture) {
			f.spec.Read[1].Cite = "/aviation/notices/{notice}"
		}, "{notice} is not a parameter"},
		"an item cite with a field the items lack": {func(f *toolsFixture) {
			f.spec.Read[0].ItemCite = "/aviation/notices/{@code}"
		}, "{@code} is not a parameter"},
		"an untrusted pointer outside the response": {func(f *toolsFixture) {
			f.spec.Read[0].Untrusted = []string{"/notices/*/comment"}
		}, "untrusted /notices/*/comment is not in the response"},
		"a clamp on a parameter the route lacks": {func(f *toolsFixture) {
			f.spec.Read[0].Clamp = map[string]int{"max_points": 5}
		}, "clamp names max_points"},
		"an unknown profile":                           {func(f *toolsFixture) { f.spec.Read[1].Profile = "everything" }, "unknown profile"},
		"a draft saved through submit":                 {func(f *toolsFixture) { f.spec.Drafts[0].Create = "aviation.submitNotice" }, "not a route a vona draft may use"},
		"a draft the model saves":                      {func(f *toolsFixture) { f.spec.Drafts[0].By = "model" }, "by must be person"},
		"a saved route without the id":                 {func(f *toolsFixture) { f.spec.Drafts[0].Saved = "/aviation/compose/{draft}" }, "saved"},
		"a draft kind missing":                         {func(f *toolsFixture) { f.spec.Drafts = nil }, "DraftKind vona has no draft entry"},
		"an app that declares a send":                  {func(f *toolsFixture) { f.declare("aviation.notices.send") }, "only a person may use"},
		"an app that declares more than the tools use": {func(f *toolsFixture) { f.declare("aviation.notices.extra") }, "no tool, draft or also_declared uses"},
		"a view of an unknown block":                   {func(f *toolsFixture) { f.spec.Views[0].Block = "HtmlBlock" }, "not one of assistant.yaml's Block schemas"},
		"a listed op twice":                            {func(f *toolsFixture) { f.spec.Read = append(f.spec.Read, f.spec.Read[1]) }, "listed twice"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newToolsFixture(t)
			tc.change(f)
			_, err := f.build()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("got %v, want an error with %q", err, tc.want)
			}
		})
	}
}

// The committed catalogue holds only reads for the model, and drafts only a person's click saves.
func TestAssistantCatalogueIsReadOnly(t *testing.T) {
	b, err := os.ReadFile("../../internal/assistant/tools_gen.json")
	if err != nil {
		t.Fatal(err)
	}
	var cat Catalogue
	if err := json.Unmarshal(b, &cat); err != nil {
		t.Fatal(err)
	}
	if len(cat.Tools) < 40 {
		t.Errorf("only %d tools", len(cat.Tools))
	}
	for _, tool := range cat.Tools {
		if tool.Method != "GET" && (tool.Method != "POST" || !tool.Body) {
			t.Errorf("%s is %s", tool.Name, tool.Method)
		}
	}
	for _, d := range cat.Drafts {
		if !d.HumanClickOnly {
			t.Errorf("draft %s is not human-click only", d.Kind)
		}
		for _, r := range []*CatalogRoute{d.Create, d.Update} {
			if r != nil && draftOps[r.Op] != d.Kind {
				t.Errorf("draft %s saves through %s", d.Kind, r.Op)
			}
		}
	}
}

func TestSnake(t *testing.T) {
	for in, want := range map[string]string{"qc_listQCStreams": "qc_list_qc_streams", "events_getEvent": "events_get_event", "qc_getQCNoisePPSD": "qc_get_qc_noise_ppsd"} {
		if got := snake(in); got != want {
			t.Errorf("snake(%s) = %s, want %s", in, got, want)
		}
	}
}

// The strict subset follows the API's schema rules: every object closed, no oneOf and no type beside anyOf, only the
// formats it knows, and limits and patterns kept as words.
func TestStrictSchema(t *testing.T) {
	var in map[string]any
	_ = json.Unmarshal([]byte(`{"type":"object","properties":{
		"a":{"type":"integer","minimum":1,"maximum":5,"description":"Count."},
		"b":{"type":"string","pattern":"^[A-Z]+$","format":"uuid"},
		"c":{"type":"string","format":"station-code"},
		"d":{"type":"object","oneOf":[{"type":"string"},{"type":"integer"}]},
		"e":{"type":"object"},
		"f":{"type":["string","null"],"const":"x"}}}`), &in)
	got, _ := json.Marshal(strict(in))
	want := `{"additionalProperties":false,"properties":{` +
		`"a":{"description":"Count. (maximum 5, minimum 1)","type":"integer"},` +
		`"b":{"description":"(pattern ^[A-Z]+$)","format":"uuid","type":"string"},` +
		`"c":{"type":"string"},` +
		`"d":{"anyOf":[{"type":"string"},{"type":"integer"}]},` +
		`"e":{"additionalProperties":false,"type":"object"},` +
		`"f":{"enum":["x"],"type":["string","null"]}},"type":"object"}`
	if string(got) != want {
		t.Errorf("strict:\n%s\nwant\n%s", got, want)
	}
}
