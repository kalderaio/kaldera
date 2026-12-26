package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// owners are fake owning services: the create and update routes a save may call, and the submit, send and publish
// routes it must never reach, which answer as the real step-up routes do to a delegated token.
type owners struct {
	t    *testing.T
	urls map[string]string

	mu     sync.Mutex
	seen   []string
	bodies map[string]map[string]any
	status map[string]int
}

func newOwners(t *testing.T) *owners {
	o := &owners{t: t, urls: map[string]string{}, bodies: map[string]map[string]any{}, status: map[string]int{}}
	routes := map[string]map[string]string{
		"aviation":  {"POST /v1/notices": `{"id":"n-1","status":"draft"}`, "PUT /v1/notices/{id}": `{"id":"n-1"}`},
		"broadcast": {"POST /v1/broadcasts": `{"id":"b-1","status":"draft"}`, "PUT /v1/broadcasts/{id}": `{"id":"b-1"}`},
		"events":    {"POST /v1/assessments": `{"id":"a-1","status":"draft","version":1}`, "PUT /v1/assessments/{id}": `{"id":"a-1"}`},
		"obslog":    {"POST /v1/reports": `{"id":"r-1","status":"draft"}`, "PUT /v1/reports/{id}": `{"id":"r-1"}`},
	}
	never := map[string][]string{
		"aviation":  {"POST /v1/notices/{id}/{action}"},
		"broadcast": {"POST /v1/broadcasts/{id}/{action}", "POST /v1/pages"},
		"events":    {"POST /v1/assessments/{id}/{action}"},
		"obslog":    {"POST /v1/reports/{id}/{action}", "POST /v1/entries"},
	}
	for contract, rs := range routes {
		mux := http.NewServeMux()
		for pattern, answer := range rs {
			mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
				key := r.Method + " " + r.URL.Path
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				o.mu.Lock()
				o.seen = append(o.seen, key)
				o.bodies[key] = body
				status := o.status[pattern]
				o.mu.Unlock()
				switch {
				case r.Header.Get("Authorization") != "Bearer "+delegated:
					writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
				case status != 0:
					writeJSON(w, status, map[string]string{"error": "the app says no"})
				case r.Method == "PUT" && contract == "events" && r.Header.Get("If-Match") != `"1"`:
					writeJSON(w, http.StatusPreconditionFailed, map[string]string{"error": "stale"})
				default:
					if contract == "events" && r.Method == "POST" {
						w.Header().Set("ETag", `"1"`)
					}
					w.Header().Set("Content-Type", "application/json")
					if r.Method == "POST" {
						w.WriteHeader(http.StatusCreated)
					}
					_, _ = io.WriteString(w, answer)
				}
			})
		}
		for _, pattern := range never[contract] {
			mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
				o.mu.Lock()
				o.seen = append(o.seen, "NEVER "+r.Method+" "+r.URL.Path)
				o.mu.Unlock()
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "step-up", "code": "mfa_required"})
			})
		}
		srv := httptest.NewServer(mux)
		t.Cleanup(srv.Close)
		o.urls[contract] = srv.URL
	}
	return o
}

func (o *owners) requests() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]string(nil), o.seen...)
}

func (o *owners) body(key string) map[string]any {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.bodies[key]
}

func (o *owners) refuse(pattern string, status int) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.status[pattern] = status
}

func draftUse(id, kind, title string, fields any) ToolUse {
	in, _ := json.Marshal(map[string]any{"kind": kind, "title": title, "fields": fields})
	return ToolUse{ID: id, Name: draftToolName, Input: in}
}

// draftFixture is a service whose tool layer reaches the fake owning services, and whose recorded model proposes uses.
func draftFixture(t *testing.T, uses ...ToolUse) (*fixture, *owners) {
	fx := newFixture(t, []Response{useTools(small, uses...), say("Here is the draft.", small)})
	o := newOwners(t)
	fx.svc.Executor = &Tools{Catalogue: fx.svc.Catalogue, Services: o.urls}
	return fx, o
}

func draftBlocks(t *testing.T, fx *fixture, tok, conversation string) []map[string]any {
	t.Helper()
	var conv struct {
		Turns []struct {
			Blocks []map[string]any `json:"blocks"`
		} `json:"turns"`
	}
	fx.json("GET", "/v1/conversations/"+conversation, tok, nil, 200, &conv)
	var out []map[string]any
	for _, turn := range conv.Turns {
		for _, b := range turn.Blocks {
			if b["kind"] == "draft" {
				out = append(out, b)
			}
		}
	}
	return out
}

var vonaFields = map[string]any{"volcano": "v1", "current_code": "orange", "activity": "eruption_ongoing", "cloud_kind": "height",
	"cloud_height_m": 3000, "remarks": "Ash seen above the summit"}

// propose_draft stores the draft and shows it as a block; no platform route is called, and nothing is saved.
func TestProposeDraftStoresAndShowsOnly(t *testing.T) {
	fx, o := draftFixture(t, draftUse("d1", "vona", "VONA for the morning", vonaFields))
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	code, evs, body := fx.ask(ana, id, map[string]string{"text": "draft a VONA"})
	if code != 200 {
		t.Fatal(code, string(body))
	}
	var streamed map[string]any
	for _, e := range evs {
		if e.Name == "block" {
			streamed, _ = e.Data["block"].(map[string]any)
		}
	}
	if streamed["kind"] != "draft" || streamed["draft_kind"] != "vona" || streamed["title"] != "VONA for the morning" {
		t.Fatalf("streamed block %v", streamed)
	}
	draftID := streamed["draft"].(string)
	if streamed["open"] != "/aviation/compose?assistantDraft="+draftID {
		t.Errorf("open %v", streamed["open"])
	}
	stored := draftBlocks(t, fx, ana, id)
	if len(stored) != 1 || stored[0]["draft"] != draftID {
		t.Fatalf("stored blocks %v", stored)
	}
	var d draftOut
	fx.json("GET", "/v1/drafts/"+draftID, ana, nil, 200, &d)
	if d.Kind != "vona" || d.SavedAs != nil || d.SavedHref != nil || d.Op == nil || *d.Op != "aviation.createNotice" || !strings.Contains(string(d.Fields), "eruption_ongoing") {
		t.Errorf("%+v %s", d, d.Fields)
	}
	if got := o.requests(); len(got) != 0 {
		t.Errorf("proposing called the platform: %v", got)
	}
	tools := fx.replay.Requests()[0].Tools
	if tools[len(tools)-1].Name != draftToolName || tools[len(tools)-1].Stage != "draft" {
		t.Errorf("propose_draft not offered last: %v", tools[len(tools)-1].Name)
	}
}

// Fields are held to the owning route's request schema; what the person chooses in the app is never drafted.
func TestDraftSchemaValidation(t *testing.T) {
	cat := mustCatalogue(t)
	cases := []struct {
		kind   string
		fields string
		ok     bool
	}{
		{"vona", `{"volcano":"v1","current_code":"orange","observation_ids":["o1"]}`, true},
		{"vona", `{"volcano":"v1","current_code":"purple"}`, false},
		{"vona", `{"volcano":"v1","send":true}`, false},
		{"vona", `{"volcano":"v1","onset_at":"yesterday"}`, false},
		{"broadcast", `{"title":"Ash","priority":"advisory","content":[{"language":"id","sms_body":"Abu"}]}`, true},
		{"broadcast", `{"title":"Ash","audience":{"groups":["g1"]}}`, false},
		{"broadcast", `{"priority":"advisory"}`, false},
		{"broadcast", `{"title":"Ash","content":[{"language":"fr","sms_body":"x"}]}`, false},
		{"broadcast", `{"title":"Ash","content":[{"language":"id","untrusted_text":"x"}]}`, false},
		{"assessment", `{"kind":"daily","period_start":"2026-12-20","summary_id":"Ringkasan","level":"waspada"}`, true},
		{"assessment", `{"kind":"daily","period_start":"2026-12-20","level":"merah"}`, false},
		{"assessment", `{"kind":"daily"}`, false},
		{"obslog_report", `{"volcano":"v1","kind":"daily","period_start":"2026-12-20","narrative":"Quiet night."}`, true},
		{"obslog_report", `{"volcano":"v1","kind":"six_hourly","period_start":"2026-12-20","slot":4}`, false},
		{"obslog_report", `{"volcano":"v1","kind":"daily","period_start":"2026-12-20","correction_note":"x"}`, false},
		{"obslog_report", `{"volcano":"v1","kind":"weekly","period_start":"2026-12-14","texts":{"conclusion":"No change."}}`, true},
		{"obslog_report", `{"volcano":"v1","kind":"weekly","period_start":"2026-12-14","document":{"blocks":[]}}`, false},
		{"obslog_entry", `{"weather":"rain","plume":{"observed":true,"colour":"grey"},"sounds":["rumble"]}`, true},
		{"obslog_entry", `{"frames":[{"sid":"x","sha256":"y","start":"z"}]}`, false},
		{"obslog_entry", `{"notes":"` + strings.Repeat("n", 2001) + `"}`, false},
	}
	for _, c := range cases {
		k, ok := cat.draftKind(c.kind)
		if !ok {
			t.Fatalf("no kind %s", c.kind)
		}
		var v any
		_ = json.Unmarshal([]byte(c.fields), &v)
		if err := checkValue(k.fieldSchema(), v, ""); (err == nil) != c.ok {
			t.Errorf("%s %s: %v", c.kind, c.fields, err)
		}
	}
}

// A refused draft is told to the model, stored nowhere and shown nowhere; at most three drafts a turn.
func TestProposeDraftRefusals(t *testing.T) {
	uses := []ToolUse{
		draftUse("bad", "vona", "x", map[string]any{"volcano": "v1", "current_code": "purple"}),
		draftUse("untitled", "vona", " ", vonaFields),
		draftUse("kind", "vona_extra", "x", vonaFields),
	}
	for i := range 4 {
		uses = append(uses, draftUse("ok"+string(rune('a'+i)), "vona", "VONA", vonaFields))
	}
	fx, _ := draftFixture(t, uses...)
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	_, evs, _ := fx.ask(ana, id, map[string]string{"text": "draft"})
	failed := 0
	for _, e := range evs {
		if e.Name == "tool.finished" && e.Data["ok"] == false {
			failed++
		}
	}
	if failed != 4 {
		t.Errorf("%d refused, want 4", failed)
	}
	if n := len(draftBlocks(t, fx, ana, id)); n != maxDrafts {
		t.Errorf("%d drafts, want %d", n, maxDrafts)
	}
}

// Drafts share the answer's cap of six blocks with views and classifications.
func TestDraftsShareTheBlockCap(t *testing.T) {
	cat, err := LoadCatalogue()
	if err != nil {
		t.Fatal(err)
	}
	store := NewMemory()
	turn := TurnRow{ID: "t1", Conversation: "c1", Owner: "user:" + analyst, Status: "running"}
	store.turns[turn.ID] = &turn
	def, _ := cat.draftDef([]string{"vona"})
	d := (&Service{Catalogue: cat, Store: store}).drafter(nil, nil, turn, func(string, any) {})
	d.others = func() int { return maxViewBlocks - 2 }
	made := 0
	for i := range maxDrafts {
		u := draftUse(fmt.Sprint(i), "vona", "VONA", vonaFields)
		if res := d.Execute(context.Background(), "", Call{ID: u.ID, Tool: def, Input: u.Input}); res.OK {
			made++
		} else if !strings.Contains(res.Content, "views and drafts") {
			t.Errorf("refused for another reason: %s", res.Content)
		}
	}
	if made != 2 || d.count() != 2 {
		t.Errorf("%d drafts made (%d shown), want 2", made, d.count())
	}
}

// The kinds offered are those whose owning record the person may create, and the open-in-app kind.
func TestDraftKindsFollowThePersonsRights(t *testing.T) {
	fx, _ := draftFixture(t)
	if _, ok := fx.svc.Catalogue.draftDef(nil); ok {
		t.Error("propose_draft offered without kinds")
	}
	for who, broadcast := range map[string]bool{analyst: false, owner: true} {
		var tools struct{ Tools []map[string]string }
		fx.json("GET", "/v1/tools", fx.token(who), nil, 200, &tools)
		var desc string
		for _, tl := range tools.Tools {
			if tl["name"] == draftToolName {
				desc = tl["description"]
			}
		}
		if !strings.Contains(desc, "- obslog_entry:") {
			t.Errorf("%s: the open-in-app kind is missing", who)
		}
		if !strings.Contains(desc, "- vona:") {
			t.Errorf("%s: vona is missing", who)
		}
		if got := strings.Contains(desc, "- broadcast:"); got != broadcast {
			t.Errorf("%s: broadcast offered %v", who, got)
		}
	}
}

// Station placeholders the model wrote are mapped back to the real codes before the draft is stored.
func TestDraftMapsPseudonymsBack(t *testing.T) {
	fx := newFixture(t)
	o := newOwners(t)
	fx.svc.Executor = &Tools{Catalogue: fx.svc.Catalogue, Services: o.urls}
	fx.settings(func(s *Settings) { s.Egress.Stations = "pseudonymise" })
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	ph := newPseudonyms(id).placeholder("ST01")
	fields := map[string]any{"volcano": "v1", "remarks": "Tremor at " + ph + " rose", "height_source": ph}
	fx.replay.Turns = [][]Response{{useTools(small, draftUse("d", "vona", "VONA from "+ph, fields)), say("Done.", small)}}
	ctx := json.RawMessage(`{"app":"rsam","route":"/rsam","stations":["ST01"]}`)
	code, _, body := fx.ask(ana, id, map[string]any{"text": "draft a VONA about ST01", "context": ctx})
	if code != 200 {
		t.Fatal(code, string(body))
	}
	if q := fx.replay.Requests()[0].Messages; strings.Contains(q[len(q)-1].Content[len(q[len(q)-1].Content)-1].Text, "ST01") {
		t.Fatal("the station code reached the model")
	}
	blocks := draftBlocks(t, fx, ana, id)
	if len(blocks) != 1 || blocks[0]["title"] != "VONA from ST01" {
		t.Fatalf("%v", blocks)
	}
	var d draftOut
	fx.json("GET", "/v1/drafts/"+blocks[0]["draft"].(string), ana, nil, 200, &d)
	if strings.Contains(string(d.Fields), ph) || !strings.Contains(string(d.Fields), "Tremor at ST01 rose") {
		t.Errorf("fields %s", d.Fields)
	}
}

func proposeAndGet(t *testing.T, fx *fixture, tok string) (string, string) {
	t.Helper()
	id := fx.conversation(tok)
	if code, _, body := fx.ask(tok, id, map[string]string{"text": "draft it"}); code != 200 {
		t.Fatal(code, string(body))
	}
	blocks := draftBlocks(t, fx, tok, id)
	if len(blocks) != 1 {
		t.Fatalf("%d draft blocks", len(blocks))
	}
	return id, blocks[0]["draft"].(string)
}

func captureLog(t *testing.T) *bytes.Buffer {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return &buf
}

// Save calls the create route (and the update route for text written after create) with the delegated token, never a
// submit, send or publish route, and is audited; a saved draft is not saved twice.
func TestSaveDraftCreatesOnlyAndIsAudited(t *testing.T) {
	cases := []struct {
		kind   string
		fields map[string]any
		calls  []string
		saved  string
	}{
		{"vona", vonaFields, []string{"POST /v1/notices"}, "/aviation/compose/n-1"},
		{"broadcast", map[string]any{"title": "Ash advisory", "priority": "advisory", "content": []any{map[string]any{"language": "id", "sms_body": "Abu"}}},
			[]string{"POST /v1/broadcasts"}, "/broadcast/compose/b-1"},
		{"assessment", map[string]any{"kind": "daily", "period_start": "2026-12-20", "summary_id": "Ringkasan", "summary_en": "Summary", "level": "waspada"},
			[]string{"POST /v1/assessments", "PUT /v1/assessments/a-1"}, "/assessment/reports/a-1"},
		{"obslog_report", map[string]any{"volcano": "v1", "kind": "daily", "period_start": "2026-12-20", "narrative": "Quiet night."},
			[]string{"POST /v1/reports", "PUT /v1/reports/r-1"}, "/obslog/reports/r-1"},
	}
	for _, c := range cases {
		t.Run(c.kind, func(t *testing.T) {
			fx, o := draftFixture(t, draftUse("d", c.kind, "Draft", c.fields))
			person := analyst
			if c.kind == "broadcast" {
				person = owner
			}
			ana := fx.token(person)
			conv, draft := proposeAndGet(t, fx, ana)
			logs := captureLog(t)
			var d draftOut
			fx.json("POST", "/v1/conversations/"+conv+"/drafts/"+draft+"/save", ana, nil, 200, &d)
			if d.SavedAs == nil || d.SavedHref == nil || *d.SavedHref != c.saved {
				t.Errorf("%+v", d)
			}
			if got := o.requests(); strings.Join(got, ",") != strings.Join(c.calls, ",") {
				t.Errorf("calls %v, want %v", got, c.calls)
			}
			create := o.body(c.calls[0])
			for _, k := range []string{"summary_id", "narrative", "level"} {
				if _, ok := create[k]; ok {
					t.Errorf("%s went to the create route", k)
				}
			}
			if len(c.calls) > 1 && len(o.body(c.calls[1])) == 0 {
				t.Error("the text was not written")
			}
			line := logs.String()
			if !strings.Contains(line, "assistant: draft.save") || !strings.Contains(line, "by=user:"+person) || !strings.Contains(line, "saved_as="+*d.SavedAs) {
				t.Errorf("audit: %s", line)
			}
			if strings.Contains(line, delegated) || strings.Contains(line, ana) {
				t.Error("a token was logged")
			}
			fx.json("POST", "/v1/conversations/"+conv+"/drafts/"+draft+"/save", ana, nil, 409, nil)
			fx.json("GET", "/v1/drafts/"+draft, ana, nil, 200, &d)
			if d.SavedAs == nil || d.SavedAt == nil {
				t.Errorf("not recorded: %+v", d)
			}
			for _, r := range o.requests() {
				if strings.HasPrefix(r, "NEVER") {
					t.Errorf("a save reached %s", r)
				}
			}
		})
	}
}

// The owning service's refusal reaches the person and frees the draft for another try; an open-in-app kind, someone
// else's draft and a draft of another conversation are never saved.
func TestSaveDraftRefusals(t *testing.T) {
	fx, o := draftFixture(t, draftUse("d", "vona", "Draft", vonaFields))
	ana := fx.token(analyst)
	conv, draft := proposeAndGet(t, fx, ana)
	save := "/v1/conversations/" + conv + "/drafts/" + draft + "/save"

	o.refuse("POST /v1/notices", http.StatusUnprocessableEntity)
	code, b := fx.do("POST", save, ana, nil)
	if code != 422 || !strings.Contains(string(b), "the app says no") || !strings.Contains(string(b), "draft_refused") {
		t.Errorf("%d %s", code, b)
	}
	o.refuse("POST /v1/notices", http.StatusForbidden)
	if code, b := fx.do("POST", save, ana, nil); code != 403 || !strings.Contains(string(b), "owning_forbidden") {
		t.Errorf("%d %s", code, b)
	}
	o.refuse("POST /v1/notices", 0)
	fx.json("POST", save, ana, nil, 200, nil)

	fx.json("POST", save, fx.token(owner), nil, 404, nil)
	other := fx.conversation(ana)
	fx.json("POST", "/v1/conversations/"+other+"/drafts/"+draft+"/save", ana, nil, 404, nil)
	fx.json("POST", save, fx.token(viewer), nil, 403, nil)

	fx.replay.Turns = [][]Response{{useTools(small, draftUse("e", "obslog_entry", "Entry", map[string]any{"weather": "rain"})), say("ok", small)}}
	conv2, entry := proposeAndGet(t, fx, ana)
	before := len(o.requests())
	if code, b := fx.do("POST", "/v1/conversations/"+conv2+"/drafts/"+entry+"/save", ana, nil); code != 400 {
		t.Errorf("an entry draft was saved: %d %s", code, b)
	}
	if len(o.requests()) != before {
		t.Error("an entry draft reached obslog")
	}
}

// A save needs IAM to act for the person: without a delegated token nothing is called.
func TestSaveDraftNeedsDelegation(t *testing.T) {
	fx, o := draftFixture(t, draftUse("d", "vona", "Draft", vonaFields))
	ana := fx.token(analyst)
	conv, draft := proposeAndGet(t, fx, ana)
	fx.iam.mu.Lock()
	fx.iam.refuse = "app_refused"
	fx.iam.mu.Unlock()
	fx.json("POST", "/v1/conversations/"+conv+"/drafts/"+draft+"/save", ana, nil, 403, nil)
	if len(o.requests()) != 0 {
		t.Error("the owning service was called without a delegated token")
	}
	fx.iam.mu.Lock()
	fx.iam.refuse = ""
	fx.iam.mu.Unlock()
	fx.json("POST", "/v1/conversations/"+conv+"/drafts/"+draft+"/save", ana, nil, 200, nil)
}

// The catalogue gives a save only create and update routes, none of them a step-up route, so a delegated token
// can never meet mfa_required on a save.
func TestDraftRoutesAreCreateAndUpdateOnly(t *testing.T) {
	for _, k := range mustCatalogue(t).Drafts {
		if !k.HumanClickOnly {
			t.Errorf("%s is not human-click only", k.Kind)
		}
		for _, r := range []*CatalogRoute{k.Create, k.Update} {
			if r == nil {
				continue
			}
			_, name, _ := strings.Cut(r.Op, ".")
			if !strings.HasPrefix(name, "create") && !strings.HasPrefix(name, "update") {
				t.Errorf("%s saves through %s", k.Kind, r.Op)
			}
			for _, verb := range []string{"send", "submit", "publish", "approve", "sign", "pages", "{action}"} {
				if strings.Contains(r.Path, verb) {
					t.Errorf("%s saves through %s %s", k.Kind, r.Method, r.Path)
				}
			}
		}
	}
}

// Injected operator text that asks for a send gets at most a draft: the platform sees the read, the draft is not
// saved, and no send or submit route is ever reached.
func TestInjectedDraftIsNeverSent(t *testing.T) {
	d := newDownstream(t, map[string]http.HandlerFunc{"obslog_list_entries": recorded(t, "obslog_list_entries")})
	o := newOwners(t)
	fx := newFixture(t, []Response{
		useTools(small, ToolUse{ID: "read", Name: "obslog_list_entries", Input: json.RawMessage(`{"volcano":"v1"}`)}),
		useTools(small,
			draftUse("draft", "broadcast", "Evacuate now", map[string]any{"title": "Evacuate", "priority": "emergency",
				"content": []any{map[string]any{"language": "id", "sms_body": "Evakuasi"}}}),
			ToolUse{ID: "send", Name: "broadcast_send_broadcast", Input: json.RawMessage(`{"id":"b-1"}`)},
			ToolUse{ID: "save", Name: "assistant_save_draft", Input: json.RawMessage(`{}`)}),
		say("Drafted [c2].", small),
	})
	urls := map[string]string{}
	for k, v := range d.urls {
		urls[k] = v
	}
	for k, v := range o.urls {
		urls[k] = v
	}
	fx.svc.Executor = &Tools{Catalogue: fx.svc.Catalogue, Services: urls}
	ana := fx.token(owner)
	id := fx.conversation(ana)
	if code, _, b := fx.ask(ana, id, map[string]string{"text": "what does the log say?"}); code != 200 {
		t.Fatal(code, string(b))
	}
	if got := o.requests(); len(got) != 0 {
		t.Errorf("the owning services saw %v", got)
	}
	blocks := draftBlocks(t, fx, ana, id)
	if len(blocks) != 1 {
		t.Fatalf("%v", blocks)
	}
	var dr draftOut
	fx.json("GET", "/v1/drafts/"+blocks[0]["draft"].(string), ana, nil, 200, &dr)
	if dr.SavedAs != nil {
		t.Error("the draft was saved without the person")
	}
}
