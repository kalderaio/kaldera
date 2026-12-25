package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeClaude is the Messages API as far as the provider uses it: it records each request and answers with the next
// claudeReply response (an SSE body, or a status and JSON body).
type fakeClaude struct {
	t    *testing.T
	srv  *httptest.Server
	mu   sync.Mutex
	reqs []claudeCall
	resp []claudeReply
}

type claudeCall struct {
	Path   string
	Header http.Header
	Body   map[string]any
}

type claudeReply struct {
	status int
	body   string
}

func newFakeClaude(t *testing.T, resp ...claudeReply) *fakeClaude {
	f := &fakeClaude{t: t, resp: resp}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var body map[string]any
		if err := json.Unmarshal(b, &body); err != nil {
			t.Errorf("request body: %v", err)
		}
		f.mu.Lock()
		f.reqs = append(f.reqs, claudeCall{Path: r.URL.Path, Header: r.Header.Clone(), Body: body})
		var s claudeReply
		if len(f.resp) > 0 {
			s, f.resp = f.resp[0], f.resp[1:]
		}
		f.mu.Unlock()
		if s.status != 0 && s.status != http.StatusOK {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("request-id", "req_test")
			w.WriteHeader(s.status)
			io.WriteString(w, s.body)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, s.body)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeClaude) last() claudeCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.reqs) == 0 {
		f.t.Fatal("no request reached the fake API")
	}
	return f.reqs[len(f.reqs)-1]
}

func (f *fakeClaude) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.reqs)
}

// sse writes events as the API streams them: each argument is a JSON object with a "type".
func claudeSSE(events ...string) claudeReply {
	var b strings.Builder
	for _, e := range events {
		var head struct{ Type string }
		_ = json.Unmarshal([]byte(e), &head)
		fmt.Fprintf(&b, "event: %s\ndata: %s\n\n", head.Type, e)
	}
	return claudeReply{body: b.String()}
}

func cMsgStart(model string) string {
	return `{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"` + model + `","content":[],` +
		`"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":120,"output_tokens":1,"cache_read_input_tokens":3000,"cache_creation_input_tokens":400}}}`
}

func cBlockStart(i int, block string) string {
	return fmt.Sprintf(`{"type":"content_block_start","index":%d,"content_block":%s}`, i, block)
}

func cDelta(i int, d string) string {
	return fmt.Sprintf(`{"type":"content_block_delta","index":%d,"delta":%s}`, i, d)
}

func cBlockStop(i int) string { return fmt.Sprintf(`{"type":"content_block_stop","index":%d}`, i) }

func cMsgDelta(stop, usage string) string {
	return `{"type":"message_delta","delta":{"stop_reason":"` + stop + `","stop_sequence":null},"usage":` + usage + `}`
}

const cMsgStop = `{"type":"message_stop"}`

// thinkTextTool is a response that thinks, says a sentence and calls a tool.
func thinkTextTool(model string) claudeReply {
	return claudeSSE(cMsgStart(model),
		cBlockStart(0, `{"type":"thinking","thinking":"","signature":""}`), cDelta(0, `{"type":"signature_delta","signature":"sig-abc"}`), cBlockStop(0),
		cBlockStart(1, `{"type":"text","text":""}`), cDelta(1, `{"type":"text_delta","text":"Let me "}`), cDelta(1, `{"type":"text_delta","text":"look."}`), cBlockStop(1),
		cBlockStart(2, `{"type":"tool_use","id":"toolu_1","name":"events_list_events","input":{}}`),
		cDelta(2, `{"type":"input_json_delta","partial_json":"{\"volcano\":"}`), cDelta(2, `{"type":"input_json_delta","partial_json":"\"volcano1\"}"}`), cBlockStop(2),
		cMsgDelta("tool_use", `{"output_tokens":42}`), cMsgStop)
}

func sayClaude(model, text string) claudeReply {
	return claudeSSE(cMsgStart(model), cBlockStart(0, `{"type":"text","text":""}`), cDelta(0, `{"type":"text_delta","text":"`+text+`"}`), cBlockStop(0),
		cMsgDelta("end_turn", `{"output_tokens":5}`), cMsgStop)
}

func writeKeyFile(t *testing.T, key string) string {
	p := filepath.Join(t.TempDir(), "key")
	if err := os.WriteFile(p, []byte(key+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func claudeFor(t *testing.T, f *fakeClaude, key string) Provider {
	p := &Providers{KeyFile: writeKeyFile(t, key), HTTP: f.srv.Client()}
	set := DefaultSettings()
	set.Provider = ProviderSettings{Kind: "claude", BaseURL: f.srv.URL}
	pr := p.For(set)
	if pr == nil || pr.Name() != "claude" {
		t.Fatalf("provider %v", pr)
	}
	return pr
}

func drainStream(t *testing.T, s Stream) []Event {
	t.Helper()
	var out []Event
	for {
		e, err := s.Next()
		if errors.Is(err, io.EOF) {
			return out
		}
		if err != nil {
			t.Fatalf("stream: %v", err)
		}
		out = append(out, e)
	}
}

func claudeRequest() Request {
	cat, _ := LoadCatalogue()
	tools := cat.Offered(func(string) bool { return true })
	return Request{Model: "chat-model", Effort: "low", MaxTokens: 16000, Tools: tools,
		System: []SystemBlock{{Text: systemPrompt, Cache: true}, {Text: "Answer in the language tagged en."}},
		Messages: []Message{
			{Role: "user", Content: []Content{{Type: "text", Text: "earlier question"}}},
			{Role: "assistant", Content: []Content{{Type: "text", Text: "earlier answer", Cache: true}}},
			{Role: "user", Content: []Content{{Type: "text", Text: `{"page_context":{"app":"picker","route":"/picker"}}`},
				{Type: "image", MediaType: "image/png", Data: "iVBORw0KGgo="}, {Type: "text", Text: "how many events?"}}},
		}}
}

func TestClaudeRequestShape(t *testing.T) {
	f := newFakeClaude(t, thinkTextTool("chat-model"))
	p := claudeFor(t, f, "sk-test-1")
	s, err := p.Stream(context.Background(), claudeRequest())
	if err != nil {
		t.Fatal(err)
	}
	evs := drainStream(t, s)
	s.Close()

	r := f.last()
	if r.Path != "/v1/messages" {
		t.Errorf("path %s", r.Path)
	}
	if got := r.Header.Get("Authorization") + r.Header.Get("X-Api-Key"); !strings.Contains(got, "sk-test-1") {
		t.Errorf("the key from the file is not sent: %q", got)
	}
	if !strings.Contains(r.Header.Get("Anthropic-Beta"), "server-side-fallback-2026-07-01") {
		t.Errorf("anthropic-beta %q", r.Header.Get("Anthropic-Beta"))
	}
	b := r.Body
	if b["model"] != "chat-model" || b["max_tokens"] != float64(16000) || b["stream"] != true || b["fallbacks"] != "default" {
		t.Errorf("model, max_tokens, stream, fallbacks: %v %v %v %v", b["model"], b["max_tokens"], b["stream"], b["fallbacks"])
	}
	if th, _ := b["thinking"].(map[string]any); th["type"] != "adaptive" {
		t.Errorf("thinking %v", b["thinking"])
	}
	if oc, _ := b["output_config"].(map[string]any); oc["effort"] != "low" {
		t.Errorf("output_config %v", b["output_config"])
	}
	for _, k := range []string{"temperature", "top_p", "top_k", "tool_choice", "inference_geo"} {
		if _, ok := b[k]; ok {
			t.Errorf("%s must not be sent", k)
		}
	}

	// Tools: every offered tool in catalogue order, strict ones within the API's per-request budget.
	tools, _ := b["tools"].([]any)
	if len(tools) != len(claudeRequest().Tools) {
		t.Fatalf("%d tools sent, %d offered", len(tools), len(claudeRequest().Tools))
	}
	used := schemaCost{}
	strict := 0
	for i, x := range tools {
		tool := x.(map[string]any)
		if tool["name"] != claudeRequest().Tools[i].Name {
			t.Errorf("tool %d is %v, want %s", i, tool["name"], claudeRequest().Tools[i].Name)
		}
		schema := tool["input_schema"].(map[string]any)
		if schema["type"] != "object" || schema["additionalProperties"] != false {
			t.Errorf("%v: schema %v", tool["name"], schema)
		}
		if _, ok := tool["eager_input_streaming"]; ok {
			t.Errorf("%v: eager input streaming would skip the API's input validation", tool["name"])
		}
		if tool["strict"] == true {
			strict++
			c, ok := strictCost(schema)
			if !ok {
				t.Errorf("%v is strict but outside the strict subset", tool["name"])
			}
			used = used.add(c)
		}
	}
	t.Logf("%d of %d tools strict, budget used %+v", strict, len(tools), used)
	if strict == 0 || !used.fits() {
		t.Errorf("strict tools: %d, budget used %+v", strict, used)
	}

	// Cache breakpoints: the system prompt (tools and system), the history's last answer, the request's last block.
	sys := b["system"].([]any)
	if _, ok := sys[0].(map[string]any)["cache_control"]; !ok {
		t.Error("the system prompt is not a cache breakpoint")
	}
	if _, ok := sys[1].(map[string]any)["cache_control"]; ok {
		t.Error("the language line is not cached on its own")
	}
	msgs := b["messages"].([]any)
	var marked []string
	for i, m := range msgs {
		for j, c := range m.(map[string]any)["content"].([]any) {
			if _, ok := c.(map[string]any)["cache_control"]; ok {
				marked = append(marked, fmt.Sprintf("%d.%d", i, j))
			}
		}
	}
	if strings.Join(marked, " ") != "1.0 2.2" {
		t.Errorf("message breakpoints at %v, want 1.0 2.2", marked)
	}
	img := msgs[2].(map[string]any)["content"].([]any)[1].(map[string]any)
	if src, _ := img["source"].(map[string]any); img["type"] != "image" || src["type"] != "base64" || src["media_type"] != "image/png" {
		t.Errorf("image %v", img)
	}

	// Events: text as it streams, then the call, the usage, the reply to send back and the stop.
	var text strings.Builder
	var uses []ToolUse
	var u *Usage
	var reply []Content
	stop := ""
	for _, e := range evs {
		text.WriteString(e.Text)
		if e.ToolUse != nil {
			uses = append(uses, *e.ToolUse)
		}
		if e.Usage != nil {
			u = e.Usage
		}
		if e.Reply != nil {
			reply = e.Reply
		}
		if e.Stop != "" {
			stop = e.Stop
		}
	}
	if text.String() != "Let me look." || stop != "tool_use" {
		t.Errorf("text %q stop %q", text.String(), stop)
	}
	if len(uses) != 1 || uses[0].ID != "toolu_1" || string(uses[0].Input) != `{"volcano":"volcano1"}` {
		t.Errorf("uses %+v", uses)
	}
	if u == nil || *u != (Usage{Input: 120, Output: 42, CacheRead: 3000, CacheWrite: 400}) {
		t.Errorf("usage %+v", u)
	}
	if len(reply) != 3 {
		t.Fatalf("reply %+v", reply)
	}
	var think map[string]any
	_ = json.Unmarshal(reply[0].Raw, &think)
	if think["type"] != "thinking" || think["signature"] != "sig-abc" {
		t.Errorf("the thinking block must go back unchanged: %s", reply[0].Raw)
	}
}

// Within a turn, the next call sends the reply back as it came, thinking block and signature included, followed by
// the tool results.
func TestClaudeSendsTheTurnBack(t *testing.T) {
	f := newFakeClaude(t, thinkTextTool("chat-model"), sayClaude("chat-model", "Three."))
	p := claudeFor(t, f, "k")
	ex := &fakeExecutor{}
	req := Request{Model: "chat-model", Tools: []ToolDef{{Name: "events_list_events", Stage: "read",
		InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"volcano":{"type":"string"}}}`)}},
		Messages: []Message{{Role: "user", Content: []Content{{Type: "text", Text: "how many?"}}}}}
	l := &loop{provider: p, executor: ex, token: "tok", now: time.Now}
	out := l.run(context.Background(), req, limits(), (&recorder{}).emit)
	if out.Stop != stopEndTurn || out.Text != "Let me look.Three." || ex.count() != 1 {
		t.Fatalf("outcome %+v, %d calls", out, ex.count())
	}
	msgs := f.last().Body["messages"].([]any)
	if len(msgs) != 3 {
		t.Fatalf("messages %v", msgs)
	}
	var types []string
	for _, c := range msgs[1].(map[string]any)["content"].([]any) {
		types = append(types, c.(map[string]any)["type"].(string))
	}
	if strings.Join(types, ",") != "thinking,text,tool_use" {
		t.Errorf("assistant turn sent back as %v", types)
	}
	if sig := msgs[1].(map[string]any)["content"].([]any)[0].(map[string]any)["signature"]; sig != "sig-abc" {
		t.Errorf("signature %v", sig)
	}
	res := msgs[2].(map[string]any)["content"].([]any)[0].(map[string]any)
	if res["type"] != "tool_result" || res["tool_use_id"] != "toolu_1" {
		t.Errorf("tool result %v", res)
	}
	if _, ok := res["cache_control"]; !ok {
		t.Error("the turn's last block is a cache breakpoint")
	}
	if out.Usage.Output != 47 {
		t.Errorf("usage %+v", out.Usage)
	}
}

// The key is read on every request: a rotated key is used at once, and a missing one stops the call before it is
// made.
func TestClaudeKeyIsReadPerRequest(t *testing.T) {
	f := newFakeClaude(t, sayClaude("m", "a"), sayClaude("m", "b"))
	file := writeKeyFile(t, "old-key")
	p := &Providers{KeyFile: file, HTTP: f.srv.Client()}
	set := DefaultSettings()
	set.Provider = ProviderSettings{Kind: "claude", BaseURL: f.srv.URL}
	pr := p.For(set)
	req := Request{Model: "m", MaxTokens: 100, Messages: []Message{{Role: "user", Content: []Content{{Type: "text", Text: "q"}}}}}
	for _, key := range []string{"old-key", "new-key"} {
		if err := os.WriteFile(file, []byte(key), 0o600); err != nil {
			t.Fatal(err)
		}
		s, err := pr.Stream(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		drainStream(t, s)
		if h := f.last().Header.Get("Authorization") + f.last().Header.Get("X-Api-Key"); !strings.Contains(h, key) {
			t.Errorf("sent %q, want %s", h, key)
		}
	}
	os.Remove(file)
	if _, err := pr.Stream(context.Background(), req); err == nil || strings.Contains(err.Error(), "key-") {
		t.Errorf("a missing key file: %v", err)
	}
	if f.count() != 2 {
		t.Errorf("%d requests", f.count())
	}
}

// A refusal stops the turn: no tool of that response runs, even one it had started.
func TestClaudeRefusal(t *testing.T) {
	f := newFakeClaude(t, claudeSSE(cMsgStart("m"),
		cBlockStart(0, `{"type":"text","text":""}`), cDelta(0, `{"type":"text_delta","text":"I"}`), cBlockStop(0),
		cBlockStart(1, `{"type":"tool_use","id":"toolu_9","name":"t","input":{}}`), cDelta(1, `{"type":"input_json_delta","partial_json":"{\"n\":"}`),
		`{"type":"message_delta","delta":{"stop_reason":"refusal","stop_sequence":null,"stop_details":{"type":"refusal","category":"cyber","explanation":"x"}},"usage":{"output_tokens":3}}`,
		cMsgStop))
	ex := &fakeExecutor{}
	out, _ := runLoop(context.Background(), claudeFor(t, f, "k"), ex, limits())
	if out.Stop != stopRefusal || ex.count() != 0 || out.Usage.Output != 3 {
		t.Errorf("outcome %+v, %d calls", out, ex.count())
	}
}

// max_tokens can cut a tool call's input short: the call is not run and the turn says why it stopped.
func TestClaudeMaxTokens(t *testing.T) {
	f := newFakeClaude(t, claudeSSE(cMsgStart("m"),
		cBlockStart(0, `{"type":"tool_use","id":"toolu_2","name":"t","input":{}}`), cDelta(0, `{"type":"input_json_delta","partial_json":"{\"n\":1"}`), cBlockStop(0),
		cMsgDelta("max_tokens", `{"output_tokens":16000}`), cMsgStop))
	ex := &fakeExecutor{}
	out, _ := runLoop(context.Background(), claudeFor(t, f, "k"), ex, limits())
	if out.Stop != stopMaxTokens || ex.count() != 0 {
		t.Errorf("outcome %+v, %d calls", out, ex.count())
	}
}

// After a fallback, only the serving model's tool calls run and go back; the declined model's text stays. Usage counts
// every attempt.
func TestClaudeFallback(t *testing.T) {
	f := newFakeClaude(t, claudeSSE(cMsgStart("chat-model"),
		cBlockStart(0, `{"type":"text","text":""}`), cDelta(0, `{"type":"text_delta","text":"Partial. "}`), cBlockStop(0),
		cBlockStart(1, `{"type":"tool_use","id":"toolu_old","name":"t","input":{}}`), cBlockStop(1),
		cBlockStart(2, `{"type":"fallback","from":{"model":"chat-model"},"to":{"model":"other-model"},"trigger":{"type":"refusal","category":null}}`), cBlockStop(2),
		cBlockStart(3, `{"type":"tool_use","id":"toolu_new","name":"t","input":{}}`), cDelta(3, `{"type":"input_json_delta","partial_json":"{\"n\":2}"}`), cBlockStop(3),
		cMsgDelta("tool_use", `{"output_tokens":30,"iterations":[`+
			`{"type":"message","model":"chat-model","input_tokens":100,"output_tokens":10,"cache_read_input_tokens":0,"cache_creation_input_tokens":0},`+
			`{"type":"fallback_message","model":"other-model","input_tokens":90,"output_tokens":30,"cache_read_input_tokens":5,"cache_creation_input_tokens":7}]}`),
		cMsgStop))
	s, err := claudeFor(t, f, "k").Stream(context.Background(), Request{Model: "chat-model", MaxTokens: 100,
		Messages: []Message{{Role: "user", Content: []Content{{Type: "text", Text: "q"}}}}})
	if err != nil {
		t.Fatal(err)
	}
	var uses []string
	var reply []Content
	var u Usage
	for _, e := range drainStream(t, s) {
		if e.ToolUse != nil {
			uses = append(uses, e.ToolUse.ID)
		}
		if e.Reply != nil {
			reply = e.Reply
		}
		if e.Usage != nil {
			u = *e.Usage
		}
	}
	if strings.Join(uses, ",") != "toolu_new" {
		t.Errorf("calls %v", uses)
	}
	var types []string
	for _, c := range reply {
		var b map[string]any
		_ = json.Unmarshal(c.Raw, &b)
		types = append(types, b["type"].(string))
	}
	if strings.Join(types, ",") != "text,fallback,tool_use" {
		t.Errorf("reply %v", types)
	}
	if u != (Usage{Input: 190, Output: 40, CacheRead: 5, CacheWrite: 7}) {
		t.Errorf("usage %+v", u)
	}
}

// Errors keep the status, type and request id, never the API's message (which may quote the request) or the key.
func TestClaudeErrors(t *testing.T) {
	f := newFakeClaude(t, claudeReply{status: 400, body: `{"type":"error","error":{"type":"invalid_request_error","message":"the station VOLCANO1 note says X"}}`})
	s, err := claudeFor(t, f, "sk-secret").Stream(context.Background(), Request{Model: "m", MaxTokens: 10,
		Messages: []Message{{Role: "user", Content: []Content{{Type: "text", Text: "q"}}}}})
	if err == nil {
		_, err = s.Next()
	}
	if err == nil || !strings.Contains(err.Error(), "400") || !strings.Contains(err.Error(), "invalid_request_error") ||
		strings.Contains(err.Error(), "VOLCANO1") || strings.Contains(err.Error(), "sk-secret") {
		t.Errorf("error %v", err)
	}

	mid := newFakeClaude(t, claudeSSE(cMsgStart("m"), cBlockStart(0, `{"type":"text","text":""}`), cDelta(0, `{"type":"text_delta","text":"Hal"}`),
		`{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`))
	out, _ := runLoop(context.Background(), claudeFor(t, mid, "k"), &fakeExecutor{}, limits())
	if out.Stop != stopError || out.Err == nil || out.Text != "Hal" {
		t.Errorf("a stream that breaks: %+v", out)
	}
	if want := (Usage{Input: 120, Output: 1, CacheRead: 3000, CacheWrite: 400}); out.Usage != want {
		t.Errorf("a broken stream's usage %+v, want what message_start reported %+v", out.Usage, want)
	}

	cut := newFakeClaude(t, claudeSSE(cMsgStart("m"), cBlockStart(0, `{"type":"text","text":""}`), cDelta(0, `{"type":"text_delta","text":"Hal"}`)))
	out, _ = runLoop(context.Background(), claudeFor(t, cut, "k"), &fakeExecutor{}, limits())
	if out.Stop != stopError || out.Err == nil || out.Usage.Input != 120 {
		t.Errorf("a stream that ends early: %+v", out)
	}

	done := newFakeClaude(t, thinkTextTool("m"), claudeSSE(cMsgStart("m"), cBlockStart(0, `{"type":"text","text":""}`),
		`{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`))
	out, _ = runLoop(context.Background(), claudeFor(t, done, "k"), &fakeExecutor{}, limits())
	if want := (Usage{Input: 240, Output: 43, CacheRead: 6000, CacheWrite: 800}); out.Stop != stopError || out.Usage != want {
		t.Errorf("a finished response and a broken one: %+v, want usage %+v", out, want)
	}
}

func TestStrictSubset(t *testing.T) {
	var s map[string]any
	for schema, want := range map[string]bool{
		`{"type":"object","additionalProperties":false,"properties":{"a":{"type":"string"}}}`:                                       true,
		`{"type":"object","properties":{"a":{"type":"string"}}}`:                                                                    false,
		`{"type":"object","additionalProperties":false,"properties":{"a":{"oneOf":[{"type":"string"}]}}}`:                           false,
		`{"type":"object","additionalProperties":false,"properties":{"a":{"type":"integer","minimum":1}}}`:                          false,
		`{"type":"object","additionalProperties":false,"properties":{"a":{"type":"string","anyOf":[{"type":"string"}]}}}`:           false,
		`{"type":"object","additionalProperties":false,"properties":{"a":{"type":["string","null"]}},"required":["a"]}`:             true,
		`{"type":"object","additionalProperties":false,"properties":{"a":{"type":"array","items":{"type":"string"},"minItems":2}}}`: false,
	} {
		s = nil
		_ = json.Unmarshal([]byte(schema), &s)
		if _, ok := strictCost(s); ok != want {
			t.Errorf("%s: strict %v, want %v", schema, ok, want)
		}
	}
	s = nil
	_ = json.Unmarshal([]byte(`{"type":"object","additionalProperties":false,"required":["a"],"properties":{"a":{"type":["string","null"]},`+
		`"b":{"type":"object","additionalProperties":false,"properties":{"c":{"anyOf":[{"type":"string"},{"type":"null"}]}}}}}`), &s)
	if c, _ := strictCost(s); c != (schemaCost{tools: 1, optional: 2, unions: 2}) {
		t.Errorf("cost %+v", c)
	}
}

// Claude on Bedrock or Vertex is not in this build: the assistant is off rather than misrouted.
func TestProvidersFollowTheSettings(t *testing.T) {
	p := &Providers{}
	for kind, want := range map[string]string{"off": "", "claude": "claude", "local": "local"} {
		set := DefaultSettings()
		set.Provider = ProviderSettings{Kind: kind, BaseURL: "http://llm:8000/v1"}
		got := p.For(set)
		if (got == nil && want != "") || (got != nil && got.Name() != want) {
			t.Errorf("%s: %v", kind, got)
		}
	}
	set := DefaultSettings()
	set.Provider = ProviderSettings{Kind: "claude", Platform: "bedrock"}
	if got := p.For(set); got != nil {
		t.Errorf("bedrock: %v", got)
	}
	set.Provider = ProviderSettings{Kind: "local", BaseURL: "http://llm:8000/v1", Images: true}
	if !p.For(set).Caps().Images {
		t.Error("a local model's images come from the settings")
	}
}
