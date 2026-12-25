package assistant

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/openkaldera/kaldera/platform/internal/auth/stepuptest"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// The OpenAPI contract and the router agree in both directions, with the permission each operation needs.
func TestOpenAPIContractMatchesRoutes(t *testing.T) {
	raw, err := os.ReadFile("../../../contracts/openapi/assistant.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Paths map[string]map[string]struct {
			OperationID string `yaml:"operationId"`
			XPermission string `yaml:"x-permission"`
		} `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	ops := map[string]string{}
	for path, methods := range spec.Paths {
		for method, op := range methods {
			ops[strings.ToUpper(method)+" "+path] = op.XPermission
		}
	}
	routed := map[string]bool{}
	for _, r := range (&Service{}).Routes(http.NewServeMux()) {
		key := r.Method + " " + r.Path
		routed[key] = true
		perm, ok := ops[key]
		if !ok {
			t.Errorf("route %s is not in the contract", key)
		}
		if perm != r.Permission {
			t.Errorf("route %s checks %s but the contract says %q", key, r.Permission, perm)
		}
		if _, ok := authz.Permissions[r.Permission]; !ok {
			t.Errorf("route %s checks %s, which is not in the permissions table", key, r.Permission)
		}
	}
	for key := range ops {
		if !routed[key] {
			t.Errorf("contract documents %s but no route serves it", key)
		}
	}
}

// Every route takes only the person's token exchanged for the assistant app: never a delegated token, which is the
// assistant itself acting, nor a token exchanged for another app.
func TestRoutesTakeOnlyThePersonsAssistantToken(t *testing.T) {
	fx := newFixture(t)
	delegated := stepuptest.Delegated(t, owner, AppID)
	otherApp := authztest.AppToken(t, fx.auth, owner, "picker")
	for _, r := range fx.svc.Routes(http.NewServeMux()) {
		path := strings.NewReplacer("{id}", "c-x", "{turn}", "t-x", "{block}", "b1", "{draft}", "d-x", "{scope}", DefaultScope).Replace(r.Path)
		if code, _ := fx.do(r.Method, path, "", nil); code != http.StatusUnauthorized {
			t.Errorf("%s %s without a token: %d", r.Method, path, code)
		}
		for name, tok := range map[string]string{"delegated": delegated, "another app's": otherApp} {
			code, b := fx.do(r.Method, path, tok, nil)
			var e struct{ Code string }
			_ = json.Unmarshal(b, &e)
			if code != http.StatusForbidden || e.Code != "assistant_token_required" {
				t.Errorf("%s %s with a %s token: %d %s", r.Method, path, name, code, b)
			}
		}
	}
}

func TestPermissionsPerRoute(t *testing.T) {
	fx := newFixture(t)
	ana, olga, vera := fx.token(analyst), fx.token(owner), fx.token(viewer)
	cases := []struct {
		method, path, tok string
		want              int
	}{
		{"GET", "/v1/status", vera, 403},
		{"GET", "/v1/conversations", vera, 403},
		{"GET", "/v1/status", ana, 200},
		{"GET", "/v1/usage", ana, 403},
		{"GET", "/v1/usage", olga, 200},
		{"GET", "/v1/settings", ana, 403},
		{"GET", "/v1/settings", olga, 200},
		{"PUT", "/v1/settings/default", ana, 403},
		{"POST", "/v1/settings/import", ana, 403},
		{"POST", "/v1/conversations/c-x/drafts/d-x/save", vera, 403},
		{"POST", "/v1/conversations/c-x/drafts/d-x/save", ana, 404},
	}
	for _, c := range cases {
		if code, b := fx.do(c.method, c.path, c.tok, nil); code != c.want {
			t.Errorf("%s %s: %d %s, want %d", c.method, c.path, code, b, c.want)
		}
	}
}

// Conversations are private: another person, even an owner, finds none of them.
func TestConversationsArePrivate(t *testing.T) {
	fx := newFixture(t, []Response{say("Quiet night.", small)})
	ana, olga := fx.token(analyst), fx.token(owner)
	id := fx.conversation(ana)
	if code, _, _ := fx.ask(ana, id, map[string]string{"text": "what happened overnight?"}); code != 200 {
		t.Fatal(code)
	}
	for _, r := range []struct{ method, path string }{
		{"GET", "/v1/conversations/" + id}, {"PATCH", "/v1/conversations/" + id}, {"DELETE", "/v1/conversations/" + id},
		{"POST", "/v1/conversations/" + id + "/turns"}, {"GET", "/v1/conversations/" + id + "/blocks/b1/data"},
	} {
		if code, b := fx.do(r.method, r.path, olga, map[string]string{"title": "mine", "text": "hi"}); code != 404 {
			t.Errorf("%s %s by another person: %d %s", r.method, r.path, code, b)
		}
	}
	var list struct{ Conversations []conversationOut }
	fx.json("GET", "/v1/conversations", olga, nil, 200, &list)
	if len(list.Conversations) != 0 {
		t.Errorf("another person lists %v", list.Conversations)
	}
	fx.json("GET", "/v1/conversations?q=overnight", ana, nil, 200, &list)
	if len(list.Conversations) != 1 || list.Conversations[0].Title != "what happened overnight?" || list.Conversations[0].ExpiresAt == nil ||
		list.Conversations[0].Name != "//assistant.openkaldera.org/conversations/"+id {
		t.Fatalf("own list: %+v", list.Conversations)
	}
	fx.json("PATCH", "/v1/conversations/"+id, ana, map[string]string{"title": "Night shift"}, 200, nil)
	fx.json("DELETE", "/v1/conversations/"+id, ana, nil, 204, nil)
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 404, nil)
}

// A turn streams its events in order, calls tools with the delegated token and stores the answer and its usage.
func TestTurnWithToolsStreamsAndStores(t *testing.T) {
	use := ToolUse{ID: "call-1", Name: "events_list_events", Input: json.RawMessage(`{"volcano":"v1","limit":20}`)}
	fx := newFixture(t, []Response{useTools(small, use), say("Three events [c1].", small)})
	fx.settings(func(s *Settings) {
		s.Prices = map[string]Price{"chat-model": {Input: 2, Output: 10, CacheRead: 0.1}}
		s.Models.Chat = "chat-model"
	})
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	code, evs, body := fx.ask(ana, id, map[string]any{"text": "how many events?", "context": map[string]any{"app": "picker", "route": "/picker", "event": nil}})
	if code != 200 {
		t.Fatal(code, string(body))
	}
	want := []string{"turn.started", "text.delta", "tool.started", "tool.finished", "text.delta", "usage", "turn.finished"}
	if got := names(evs); !slices.Equal(got, want) {
		t.Fatalf("events %v, want %v", got, want)
	}
	if evs[2].Data["tool"] != "events_list_events" || evs[2].Data["call"] != "call-1" || evs[2].Data["label"] == "" {
		t.Errorf("tool.started %v", evs[2].Data)
	}
	if evs[3].Data["ok"] != true {
		t.Errorf("tool.finished %v", evs[3].Data)
	}
	if last(evs, "turn.finished").Data["stop"] != "end_turn" {
		t.Errorf("stop %v", last(evs, "turn.finished").Data)
	}
	u := last(evs, "usage").Data
	if u["input"] != 200.0 || u["output"] != 40.0 || u["cache_read"] != 2000.0 {
		t.Errorf("usage %v", u)
	}
	if subj := fx.iam.subjects; len(subj) != 1 || subj[0] != ana {
		t.Errorf("IAM was asked to delegate %d token(s); the subject must be the person's exchanged token", len(subj))
	}
	if fx.tools.count() != 1 || fx.tools.toks[0] != "delegated-for-the-turn" || string(fx.tools.calls[0].Input) != string(use.Input) {
		t.Errorf("tool calls %+v with %v", fx.tools.calls, fx.tools.toks)
	}
	reqs := fx.replay.Requests()
	if len(reqs) != 2 {
		t.Fatalf("%d model calls", len(reqs))
	}
	if !slices.ContainsFunc(reqs[0].Tools, func(d ToolDef) bool { return d.Name == "events_list_events" }) {
		t.Error("the read tools were not offered")
	}
	first := reqs[0].Messages[len(reqs[0].Messages)-1]
	if len(first.Content) != 2 || !strings.HasPrefix(first.Content[0].Text, `{"page_context":`) || first.Content[1].Text != "how many events?" {
		t.Errorf("question %+v", first)
	}
	res := reqs[1].Messages[len(reqs[1].Messages)-1]
	if res.Role != "user" || res.Content[0].Type != "tool_result" || res.Content[0].ID != "call-1" || res.Content[0].Text != `{"total":3}` {
		t.Errorf("tool results %+v", res)
	}

	var conv struct{ Turns []turnOut }
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 200, &conv)
	if len(conv.Turns) != 1 {
		t.Fatal(conv.Turns)
	}
	tr := conv.Turns[0]
	if tr.Status != "finished" || tr.Stop != "end_turn" || tr.Model != "chat-model" || len(tr.Tools) != 1 || !tr.Tools[0].OK ||
		!strings.Contains(string(tr.Blocks), "Let me look. Three events [c1].") || tr.FinishedAt == nil {
		t.Errorf("stored turn %+v %s", tr, tr.Blocks)
	}

	var usage struct {
		Rows  []usageOut
		Total usageOut
	}
	fx.json("GET", "/v1/usage?by=person", fx.token(owner), nil, 200, &usage)
	if len(usage.Rows) != 1 || usage.Rows[0].Person != "user:"+analyst || usage.Total.Turns != 1 || usage.Total.ToolCalls != 1 ||
		usage.Total.InputTokens != 200 || usage.Total.Cost <= 0 {
		t.Errorf("usage %+v", usage)
	}
	wantCost := (200*2 + 40*10 + 2000*0.1 + 20*2*1.25) / 1e6 // no cache_write price: 1.25 times input
	if d := usage.Total.Cost - wantCost; d > 1e-12 || d < -1e-12 {
		t.Errorf("cost %v, want %v", usage.Total.Cost, wantCost)
	}

	// The next turn carries the conversation so far, without its tool calls.
	fx.replay.Turns = append(fx.replay.Turns, []Response{say("Still three.", small)})
	fx.ask(ana, id, map[string]any{"text": "and now?"})
	reqs = fx.replay.Requests()
	h := reqs[len(reqs)-1].Messages
	if len(h) != 3 || h[0].Content[0].Text != "how many events?" || h[1].Role != "assistant" || h[2].Content[0].Text != "and now?" {
		t.Errorf("history %+v", h)
	}
}

// A call the turn was not offered, or with input its schema refuses, never reaches the tool layer.
func TestToolCallsOutsideTheOfferAreRefused(t *testing.T) {
	fx := newFixture(t, []Response{
		useTools(small, ToolUse{ID: "a", Name: "iam_list_users", Input: json.RawMessage(`{}`)},
			ToolUse{ID: "b", Name: "events_list_events", Input: json.RawMessage(`{"secret":"x"}`)}),
		say("I cannot.", small),
	})
	ana := fx.token(analyst)
	_, evs, _ := fx.ask(ana, fx.conversation(ana), map[string]string{"text": "list users"})
	if fx.tools.count() != 0 {
		t.Errorf("the tool layer ran %+v", fx.tools.calls)
	}
	n := 0
	for _, e := range evs {
		if e.Name == "tool.finished" {
			n++
			if e.Data["ok"] != false {
				t.Errorf("%v", e.Data)
			}
		}
	}
	if n != 2 {
		t.Errorf("%d tool.finished", n)
	}
	r := fx.replay.Requests()[1].Messages
	for _, c := range r[len(r)-1].Content {
		if !c.IsError {
			t.Errorf("result %+v is not an error", c)
		}
	}
}

func TestToolCallCap(t *testing.T) {
	fx := newFixture(t, []Response{useTools(small,
		ToolUse{ID: "a", Name: "events_list_events", Input: json.RawMessage(`{}`)},
		ToolUse{ID: "b", Name: "events_list_events", Input: json.RawMessage(`{}`)})})
	fx.settings(func(s *Settings) { s.Limits.ToolCallsPerTurn = 1 })
	ana := fx.token(analyst)
	_, evs, _ := fx.ask(ana, fx.conversation(ana), map[string]string{"text": "q"})
	if stop := last(evs, "turn.finished").Data["stop"]; stop != stopToolCalls || fx.tools.count() != 0 {
		t.Errorf("stop %v after %d calls", stop, fx.tools.count())
	}
}

// The daily allowance stops a turn that goes past it, and then refuses new turns.
func TestTokenAllowance(t *testing.T) {
	fx := newFixture(t, []Response{say("long answer", Usage{Input: 10, Output: 600})}, []Response{say("x", small)})
	fx.settings(func(s *Settings) { s.Limits.PersonOutputTokensDay = 500 })
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	_, evs, _ := fx.ask(ana, id, map[string]string{"text": "q"})
	if stop := last(evs, "turn.finished").Data["stop"]; stop != stopTokens {
		t.Errorf("stop %v", stop)
	}
	var st struct{ Allowance map[string]any }
	fx.json("GET", "/v1/status", ana, nil, 200, &st)
	if st.Allowance["output_tokens"] != 0.0 {
		t.Errorf("allowance %v", st.Allowance)
	}
	code, _, b := fx.ask(ana, id, map[string]string{"text": "again"})
	if code != 429 || !strings.Contains(string(b), "allowance_reached") {
		t.Errorf("%d %s", code, b)
	}
	// Another person still has theirs.
	olga := fx.token(owner)
	if code, _, b := fx.ask(olga, fx.conversation(olga), map[string]string{"text": "q"}); code != 200 {
		t.Errorf("%d %s", code, b)
	}
}

func TestSiteCostCap(t *testing.T) {
	fx := newFixture(t, []Response{say("x", Usage{Input: 1000, Output: 1000})})
	fx.settings(func(s *Settings) {
		s.Models.Chat = "m"
		s.Prices = map[string]Price{"m": {Input: 1000, Output: 1000}}
		s.Limits.SiteCostDay = 1
	})
	ana, olga := fx.token(analyst), fx.token(owner)
	fx.ask(ana, fx.conversation(ana), map[string]string{"text": "q"})
	code, _, b := fx.ask(olga, fx.conversation(olga), map[string]string{"text": "q"})
	if code != 429 || !strings.Contains(string(b), "site_capped") {
		t.Errorf("%d %s", code, b)
	}
	var st struct{ Allowance map[string]any }
	fx.json("GET", "/v1/status", olga, nil, 200, &st)
	if st.Allowance["site_capped"] != true {
		t.Errorf("%v", st.Allowance)
	}
}

// One turn per person at a time; a cancel stops it and it is stored as cancelled with what it had streamed.
func TestOneRunningTurnAndCancel(t *testing.T) {
	slow := Response{DelayMS: 200, Events: []Event{{Text: "Partial "}, {Text: "answer "}, {Text: "never "}, {Text: "ends"}, {Stop: "end_turn"}}}
	fx := newFixture(t, []Response{slow})
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	res := fx.post("/v1/conversations/"+id+"/turns", ana, map[string]string{"text": "slow question"})
	defer res.Body.Close()
	r := bufio.NewReader(res.Body)
	evs := readEvents(t, r, "text.delta")
	turn, _ := evs[0].Data["turn"].(string)
	if turn == "" {
		t.Fatalf("events %v", evs)
	}
	var st struct {
		RunningTurn *string `json:"running_turn"`
	}
	fx.json("GET", "/v1/status", ana, nil, 200, &st)
	if st.RunningTurn == nil || *st.RunningTurn != turn {
		t.Errorf("running turn %v", st.RunningTurn)
	}
	if code, b := fx.do("POST", "/v1/conversations/"+fx.conversation(ana)+"/turns", ana, map[string]string{"text": "another"}); code != 409 {
		t.Errorf("a second turn: %d %s", code, b)
	}
	fx.json("POST", "/v1/conversations/"+id+"/turns/"+turn+"/cancel", ana, nil, 204, nil)
	rest := readEvents(t, r, "")
	if stop := last(rest, "turn.finished").Data["stop"]; stop != stopCancelled {
		t.Errorf("stop %v (%v)", stop, names(rest))
	}
	var conv struct{ Turns []turnOut }
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 200, &conv)
	if tr := conv.Turns[0]; tr.Status != "cancelled" || !strings.Contains(string(tr.Blocks), "Partial") || strings.Contains(string(tr.Blocks), "ends") {
		t.Errorf("stored %+v %s", tr, tr.Blocks)
	}
	fx.json("POST", "/v1/conversations/"+id+"/turns/"+turn+"/cancel", ana, nil, 204, nil)
}

// A site without a provider runs: it says so, refuses turns, and keeps conversations readable.
func TestOffMode(t *testing.T) {
	fx := newFixture(t)
	fx.svc.Provider = nil
	ana := fx.token(analyst)
	var st struct {
		Mode   string
		Images bool
	}
	fx.json("GET", "/v1/status", ana, nil, 200, &st)
	if st.Mode != "off" || st.Images {
		t.Errorf("%+v", st)
	}
	id := fx.conversation(ana)
	code, _, b := fx.ask(ana, id, map[string]string{"text": "q"})
	if code != 503 || !strings.Contains(string(b), "assistant_off") {
		t.Errorf("%d %s", code, b)
	}
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 200, nil)
}

func TestDelegationRefused(t *testing.T) {
	fx := newFixture(t, []Response{say("x", small)})
	fx.iam.refuse = "app_refused"
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	code, _, b := fx.ask(ana, id, map[string]string{"text": "q"})
	if code != 403 || !strings.Contains(string(b), "app_refused") {
		t.Errorf("%d %s", code, b)
	}
	var conv struct{ Turns []turnOut }
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 200, &conv)
	if len(conv.Turns) != 0 || len(fx.replay.Requests()) != 0 {
		t.Errorf("a refused turn ran: %+v", conv.Turns)
	}
}

// Without IAM a turn is offered no read tools and needs no delegation; views and drafts need none.
func TestNoDelegatorNoReadTools(t *testing.T) {
	fx := newFixture(t, []Response{say("x", small)})
	fx.svc.Delegator = nil
	ana := fx.token(analyst)
	fx.ask(ana, fx.conversation(ana), map[string]string{"text": "q"})
	for _, d := range fx.replay.Requests()[0].Tools {
		if d.Stage == "read" {
			t.Errorf("offered %s", d.Name)
		}
	}
	var tools struct{ Tools []map[string]string }
	fx.json("GET", "/v1/tools", ana, nil, 200, &tools)
	if len(tools.Tools) != 5 || tools.Tools[4]["name"] != draftToolName {
		t.Errorf("%d tools, want the views and propose_draft", len(tools.Tools))
	}
}

func TestToolsFollowThePersonsRights(t *testing.T) {
	fx := newFixture(t)
	var ana, olga struct{ Tools []map[string]string }
	fx.json("GET", "/v1/tools", fx.token(analyst), nil, 200, &ana)
	fx.json("GET", "/v1/tools", fx.token(owner), nil, 200, &olga)
	if len(ana.Tools) == 0 || len(olga.Tools) < len(ana.Tools) {
		t.Errorf("analyst %d tools, owner %d", len(ana.Tools), len(olga.Tools))
	}
	for _, tl := range ana.Tools {
		if _, derived := derivedTool(tl["name"]); tl["stage"] == "read" && tl["op"] == "" && !derived {
			t.Errorf("%v", tl)
		}
	}
}

func TestTurnBodyChecks(t *testing.T) {
	fx := newFixture(t)
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	for _, body := range []any{
		map[string]string{"text": ""},
		map[string]string{"text": strings.Repeat("x", 8001)},
		map[string]any{"text": "q", "context": map[string]any{"app": "picker"}},
		map[string]any{"text": "q", "context": map[string]any{"app": "picker", "route": "/p", "script": "x"}},
		map[string]any{"text": "q", "images": []map[string]string{{"media_type": "image/png", "data": "aGk="}}},
		map[string]any{"text": "q", "extra": true},
	} {
		if code, _, b := fx.ask(ana, id, body); code != 400 {
			t.Errorf("%v: %d %s", body, code, b)
		}
	}
}

func TestFeedbackDraftsAndLaterRounds(t *testing.T) {
	fx := newFixture(t, []Response{say("x", small)})
	ana := fx.token(analyst)
	id := fx.conversation(ana)
	_, evs, _ := fx.ask(ana, id, map[string]string{"text": "q"})
	turn := evs[0].Data["turn"].(string)
	fx.json("POST", "/v1/conversations/"+id+"/turns/"+turn+"/feedback", ana, map[string]string{"rating": "down", "reason": "wrong"}, 204, nil)
	fx.json("POST", "/v1/conversations/"+id+"/turns/"+turn+"/feedback", ana, map[string]string{"rating": "meh"}, 400, nil)
	var conv struct{ Turns []turnOut }
	fx.json("GET", "/v1/conversations/"+id, ana, nil, 200, &conv)
	if f := conv.Turns[0].Feedback; f == nil || *f != "down" {
		t.Errorf("feedback %v", f)
	}
	fx.json("GET", "/v1/conversations/"+id+"/blocks/b1/data", ana, nil, 404, nil)
	fx.json("GET", "/v1/conversations/"+id+"/blocks/b9/export.csv", ana, nil, 404, nil)
	fx.json("GET", "/v1/drafts/d-none", ana, nil, 404, nil)

	if err := fx.store.PutDraft(context.Background(), DraftRow{ID: "d-1", Conversation: id, Turn: turn, Owner: "user:" + analyst, Kind: "vona",
		Op: "aviation.createNotice", Fields: json.RawMessage(`{"volcano":"v1"}`), CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	var d draftOut
	fx.json("GET", "/v1/drafts/d-1", ana, nil, 200, &d)
	if d.Kind != "vona" || d.Op == nil || d.SavedAs != nil {
		t.Errorf("%+v", d)
	}
	fx.json("GET", "/v1/drafts/d-1", fx.token(owner), nil, 404, nil)
}

func TestSettingsThroughHTTP(t *testing.T) {
	fx := newFixture(t)
	olga := fx.token(owner)
	doc := map[string]any{"provider": map[string]any{"kind": "local", "base_url": "http://llm.site.internal:8000/v1"}, "models": map[string]any{"chat": "site-model"}}
	var e struct {
		Version int
		Doc     Settings
	}
	fx.json("PUT", "/v1/settings/default", olga, map[string]any{"version": 0, "doc": doc}, 200, &e)
	if e.Version != 1 || e.Doc.Limits.TurnSeconds != 120 || e.Doc.Retention.ConversationsDays != 365 || e.Doc.Egress.CoordinateDecimals != 2 {
		t.Errorf("%+v", e)
	}
	if got := fx.svc.settings(); got.Provider.Kind != "local" {
		t.Errorf("settings not applied: %+v", got.Provider)
	}
	fx.json("PUT", "/v1/settings/default", olga, map[string]any{"version": 1, "doc": map[string]any{"provider": map[string]any{"kind": "gpt"}}}, 400, nil)
	fx.json("PUT", "/v1/settings/other", olga, map[string]any{"version": 0, "doc": doc}, 400, nil)
	fx.json("PUT", "/v1/settings/default", olga, map[string]any{"version": 0, "doc": doc}, 409, nil)
	fx.json("GET", "/v1/settings/default/history", fx.token(analyst), nil, 403, nil)
}

func TestSettingsValidation(t *testing.T) {
	ok := []string{
		`{}`,
		`{"provider":{"kind":"claude","platform":"bedrock"},"models":{"chat":"a","deep":"b"},"prices":{"a":{"input":1,"output":2},"b":{"input":3,"output":4}}}`,
		`{"provider":{"kind":"local","base_url":"https://llm.internal/v1","images":true},"models":{"chat":"m"},"egress":{"images":"on_request","coordinate_decimals":0}}`,
		`{"retention":{"conversations_days":0,"usage_days":0},"languages":["id"]}`,
	}
	for _, d := range ok {
		if _, err := ValidateSettings(DefaultScope, json.RawMessage(d)); err != nil {
			t.Errorf("%s: %v", d, err)
		}
	}
	bad := []string{
		`{"provider":{"kind":"openai"}}`,
		`{"provider":{"kind":"claude"}}`,
		`{"provider":{"kind":"claude"},"models":{"chat":"a"}}`,
		`{"provider":{"kind":"local","models":{"chat":"m"}}}`,
		`{"provider":{"kind":"local","base_url":"ftp://x"},"models":{"chat":"m"}}`,
		`{"provider":{"kind":"local","base_url":"https://u:p@x"},"models":{"chat":"m"}}`,
		`{"provider":{"kind":"off","images":true}}`,
		`{"provider":{"kind":"local","base_url":"https://x","platform":"vertex"},"models":{"chat":"m"}}`,
		`{"models":{"chat":"has space"}}`,
		`{"effort":{"chat":"extreme"}}`,
		`{"prices":{"m":{"input":-1,"output":1}}}`,
		`{"egress":{"coordinate_decimals":7}}`,
		`{"egress":{"operator_text":"redact"}}`,
		`{"egress":{"images":"always"}}`,
		`{"egress":{"stations":"hide"}}`,
		`{"limits":{"person_input_tokens_day":0}}`,
		`{"limits":{"site_cost_day":-1}}`,
		`{"limits":{"tool_calls_per_turn":101}}`,
		`{"limits":{"turn_seconds":5}}`,
		`{"limits":{"tool_call_seconds":200}}`,
		`{"limits":{"tool_result_tokens":10}}`,
		`{"retention":{"conversations_days":-1}}`,
		`{"languages":[]}`,
		`{"languages":["Bahasa Indonesia"]}`,
		`{"api_key":"sk-..."}`,
		`{"provider":{"kind":"claude","api_key":"sk-..."}}`,
	}
	for _, d := range bad {
		if _, err := ValidateSettings(DefaultScope, json.RawMessage(d)); err == nil {
			t.Errorf("%s was accepted", d)
		}
	}
	if s := SettingsFrom(nil); s.Provider.Kind != "off" || s.Retention.ConversationsDays != 365 || s.Retention.UsageDays != 0 {
		t.Errorf("defaults %+v", s)
	}
}
