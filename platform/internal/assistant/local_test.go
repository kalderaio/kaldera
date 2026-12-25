package assistant

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// fakeLocal is an OpenAI-compatible chat completions server: it records each request and streams the next scripted
// list of chunks (each a JSON object, or a raw "data:" payload such as [DONE]).
type fakeLocal struct {
	srv    *httptest.Server
	mu     sync.Mutex
	bodies []map[string]any
	auth   []string
	paths  []string
	resp   [][]string
	status int
}

func newFakeLocal(t *testing.T, resp ...[]string) *fakeLocal {
	f := &fakeLocal{resp: resp}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var body map[string]any
		if err := json.Unmarshal(b, &body); err != nil {
			t.Errorf("request body: %v", err)
		}
		f.mu.Lock()
		f.bodies, f.auth, f.paths = append(f.bodies, body), append(f.auth, r.Header.Get("Authorization")), append(f.paths, r.URL.Path)
		var chunks []string
		if len(f.resp) > 0 {
			chunks, f.resp = f.resp[0], f.resp[1:]
		}
		status := f.status
		f.mu.Unlock()
		if status != 0 {
			http.Error(w, `{"error":{"message":"the prompt said: secret"}}`, status)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, c := range chunks {
			io.WriteString(w, "data: "+c+"\n\n")
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeLocal) provider(t *testing.T, key string) Provider {
	p := &Providers{HTTP: f.srv.Client()}
	if key != "" {
		p.KeyFile = writeKeyFile(t, key)
	}
	set := DefaultSettings()
	set.Provider = ProviderSettings{Kind: "local", BaseURL: f.srv.URL + "/v1/", Images: true}
	return p.For(set)
}

func (f *fakeLocal) last() map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.bodies[len(f.bodies)-1]
}

func TestLocalRequestShape(t *testing.T) {
	f := newFakeLocal(t, []string{
		`{"choices":[{"delta":{"role":"assistant","content":"Three "},"finish_reason":null}]}`,
		`{"choices":[{"delta":{"content":"events."},"finish_reason":"stop"}]}`,
		`{"choices":[],"usage":{"prompt_tokens":500,"completion_tokens":7,"prompt_tokens_details":{"cached_tokens":300}}}`,
		`[DONE]`,
	})
	p := f.provider(t, "site-token")
	req := Request{Model: "site-model", MaxTokens: 2000, Effort: "low",
		System: []SystemBlock{{Text: "You are the assistant.", Cache: true}, {Text: "Answer in en."}},
		Tools:  []ToolDef{{Name: "events_list_events", Description: "Events", InputSchema: json.RawMessage(`{"type":"object","properties":{"volcano":{"type":"string"}}}`)}},
		Messages: []Message{
			{Role: "user", Content: []Content{{Type: "text", Text: "how many?"}, {Type: "image", MediaType: "image/png", Data: "AAAA"}}},
			{Role: "assistant", Content: []Content{{Type: "text", Text: "Let me look."},
				{Type: "tool_use", ID: "call_1", Name: "events_list_events", Input: json.RawMessage(`{"volcano":"volcano1"}`)}}},
			{Role: "user", Content: []Content{{Type: "tool_result", ID: "call_1", Text: `{"total":3}`}}},
		}}
	s, err := p.Stream(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	evs := drainStream(t, s)
	s.Close()

	if f.paths[0] != "/v1/chat/completions" || f.auth[0] != "Bearer site-token" {
		t.Errorf("path %s auth %q", f.paths[0], f.auth[0])
	}
	b := f.last()
	if b["model"] != "site-model" || b["max_tokens"] != float64(2000) || b["stream"] != true || b["tool_choice"] != "auto" {
		t.Errorf("body %v", b)
	}
	if so, _ := b["stream_options"].(map[string]any); so["include_usage"] != true {
		t.Errorf("stream_options %v", b["stream_options"])
	}
	msgs := b["messages"].([]any)
	if len(msgs) != 4 {
		t.Fatalf("messages %v", msgs)
	}
	sys := msgs[0].(map[string]any)
	if sys["role"] != "system" || sys["content"] != "You are the assistant.\n\nAnswer in en." {
		t.Errorf("system %v", sys)
	}
	parts := msgs[1].(map[string]any)["content"].([]any)
	if img := parts[1].(map[string]any); img["type"] != "image_url" || img["image_url"].(map[string]any)["url"] != "data:image/png;base64,AAAA" {
		t.Errorf("image %v", img)
	}
	asst := msgs[2].(map[string]any)
	call := asst["tool_calls"].([]any)[0].(map[string]any)
	if asst["content"] != "Let me look." || call["id"] != "call_1" || call["function"].(map[string]any)["arguments"] != `{"volcano":"volcano1"}` {
		t.Errorf("assistant %v", asst)
	}
	if tool := msgs[3].(map[string]any); tool["role"] != "tool" || tool["tool_call_id"] != "call_1" || tool["content"] != `{"total":3}` {
		t.Errorf("tool result %v", tool)
	}
	fn := b["tools"].([]any)[0].(map[string]any)["function"].(map[string]any)
	if fn["name"] != "events_list_events" || fn["parameters"].(map[string]any)["type"] != "object" {
		t.Errorf("tools %v", b["tools"])
	}

	var text strings.Builder
	var u *Usage
	stop := ""
	for _, e := range evs {
		text.WriteString(e.Text)
		if e.Usage != nil {
			u = e.Usage
		}
		if e.Stop != "" {
			stop = e.Stop
		}
	}
	if text.String() != "Three events." || stop != stopEndTurn || u == nil || *u != (Usage{Input: 200, Output: 7, CacheRead: 300}) {
		t.Errorf("text %q stop %q usage %+v", text.String(), stop, u)
	}
}

// Tool calls stream in pieces by index; they are put together and run, and the next request sends them back.
func TestLocalToolCalls(t *testing.T) {
	f := newFakeLocal(t, []string{
		`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"t","arguments":"{\"n\""}}]}}]}`,
		`{"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"name":"t","arguments":"{\"n\":2}"}}]}}]}`,
		`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":1}"}}]},"finish_reason":"tool_calls"}]}`,
		`[DONE]`,
	}, []string{
		`{"choices":[{"delta":{"content":"Done."},"finish_reason":"stop"}]}`, `[DONE]`,
	})
	ex := &fakeExecutor{}
	out, _ := runLoop(context.Background(), f.provider(t, ""), ex, limits())
	if out.Stop != stopEndTurn || ex.count() != 2 || out.Text != "Done." {
		t.Fatalf("outcome %+v, %d calls", out, ex.count())
	}
	got := map[string]string{}
	for _, c := range ex.calls {
		got[c.ID] = string(c.Input)
	}
	if got["call_a"] != `{"n":1}` || got["call_1"] != `{"n":2}` {
		t.Errorf("inputs %v", got)
	}
	if f.auth[0] != "" {
		t.Errorf("no token file sends no token: %q", f.auth[0])
	}
	msgs := f.last()["messages"].([]any)
	calls := msgs[1].(map[string]any)["tool_calls"].([]any)
	if len(calls) != 2 || calls[1].(map[string]any)["id"] != "call_1" || msgs[2].(map[string]any)["tool_call_id"] != "call_a" {
		t.Errorf("sent back %v", msgs)
	}
}

func TestLocalStops(t *testing.T) {
	cases := map[string]struct {
		chunks []string
		want   string
		calls  int
	}{
		"length":         {[]string{`{"choices":[{"delta":{"content":"lo"},"finish_reason":"length"}]}`, `[DONE]`}, stopMaxTokens, 0},
		"content filter": {[]string{`{"choices":[{"delta":{},"finish_reason":"content_filter"}]}`, `[DONE]`}, stopRefusal, 0},
		"cut short":      {[]string{`{"choices":[{"delta":{"content":"lo"}}]}`}, stopError, 0},
		"server error":   {[]string{`{"error":{"message":"oom"}}`}, stopError, 0},
		"usage then cut": {[]string{`{"choices":[],"usage":{"prompt_tokens":70,"completion_tokens":3}}`}, stopError, 0},
		"not json args":  {[]string{`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"t","arguments":"n=1"}}]},"finish_reason":"tool_calls"}]}`, `[DONE]`}, stopEndTurn, 0},
	}
	for name, c := range cases {
		f := newFakeLocal(t, c.chunks, []string{`{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}`, `[DONE]`})
		ex := &fakeExecutor{}
		out, _ := runLoop(context.Background(), f.provider(t, ""), ex, limits())
		if out.Stop != c.want || ex.count() != c.calls {
			t.Errorf("%s: stop %s (%v), %d calls", name, out.Stop, out.Err, ex.count())
		}
		if name == "usage then cut" && out.Usage != (Usage{Input: 70, Output: 3}) {
			t.Errorf("%s: usage %+v", name, out.Usage)
		}
	}
}

// An HTTP error keeps the status only: the server's body may quote the prompt.
func TestLocalHTTPError(t *testing.T) {
	f := newFakeLocal(t)
	f.status = http.StatusInternalServerError
	_, err := f.provider(t, "").Stream(context.Background(), Request{Model: "m", MaxTokens: 10})
	if err == nil || err.Error() != "local: HTTP 500" {
		t.Errorf("error %v", err)
	}
}
