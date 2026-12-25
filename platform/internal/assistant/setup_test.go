package assistant

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

const (
	analyst = "ana.analyst@example.org"
	owner   = "olga.owner@example.org"
	viewer  = "vera.viewer@example.org"

	serviceToken = "svc-assistant-token"
)

type fixture struct {
	t      *testing.T
	svc    *Service
	srv    *httptest.Server
	store  Store
	auth   *auth.Store
	replay *Replay
	iam    *fakeIAM
	tools  *fakeExecutor
	clock  time.Time
}

// newFixture serves the service over the memory store, or Postgres when TEST_POSTGRES_URL is set, with the real
// authorization model, a recorded model, a fake IAM and a fake tool layer.
func newFixture(t *testing.T, turns ...[]Response) *fixture {
	t.Helper()
	a := &auth.Store{}
	az := authztest.New(t,
		authz.Tuple{User: "user:" + analyst, Relation: "analyst", Object: authz.Platform},
		authz.Tuple{User: "user:" + owner, Relation: "owner", Object: authz.Platform},
		authz.Tuple{User: "user:" + viewer, Relation: "viewer", Object: authz.Platform},
	)
	cat, err := LoadCatalogue()
	if err != nil {
		t.Fatal(err)
	}
	fx := &fixture{t: t, auth: a, replay: &Replay{Turns: turns}, iam: newFakeIAM(t), tools: &fakeExecutor{},
		clock: time.Now().UTC()}
	fx.store = testStore(t)
	fx.svc = &Service{Store: fx.store, Settings: settingsdoc.New(&settingsdoc.File{}), Auth: a, Authz: az, Catalogue: cat,
		Delegator: &IAMDelegator{URL: fx.iam.srv.URL, Token: serviceToken}, Executor: fx.tools, CancelPoll: 20 * time.Millisecond,
		Provider: func(Settings) Provider { return fx.replay }}
	mux := http.NewServeMux()
	fx.svc.Routes(mux)
	fx.srv = httptest.NewServer(mux)
	t.Cleanup(fx.srv.Close)
	return fx
}

var pgOnce sync.Mutex

func testStore(t *testing.T) Store {
	u := os.Getenv("TEST_POSTGRES_URL")
	if u == "" {
		return NewMemory()
	}
	pgOnce.Lock()
	t.Cleanup(pgOnce.Unlock)
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, u)
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"assistant_usage", "assistant_drafts", "assistant_tool_calls", "assistant_turns", "assistant_conversations",
		"assistant_settings", "assistant_schema_migrations"} {
		if _, err := pool.Exec(ctx, "DROP TABLE IF EXISTS "+table+" CASCADE"); err != nil {
			t.Fatal(err)
		}
	}
	pool.Close()
	pool, err = Schema().Open(ctx, u, "auto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return &PG{DB: pool}
}

// token is the person's token exchanged for the assistant app.
func (fx *fixture) token(email string) string {
	return authztest.AppToken(fx.t, fx.auth, email, AppID)
}

// settings writes the default document with change applied over the defaults.
func (fx *fixture) settings(change func(*Settings)) {
	fx.t.Helper()
	s := DefaultSettings()
	change(&s)
	doc, _ := json.Marshal(s)
	doc, err := ValidateSettings(DefaultScope, doc)
	if err != nil {
		fx.t.Fatal(err)
	}
	prev := 0
	if e, ok := fx.svc.Settings.Get(DefaultScope); ok {
		prev = e.Version
	}
	if _, err := fx.svc.Settings.Apply(context.Background(), []settingsdoc.Change{{Scope: DefaultScope, Prev: prev, Doc: doc}}, "test", ""); err != nil {
		fx.t.Fatal(err)
	}
}

func (fx *fixture) do(method, path, tok string, body any) (int, []byte) {
	fx.t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, fx.srv.URL+path, r)
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		fx.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b
}

func (fx *fixture) json(method, path, tok string, body any, want int, out any) {
	fx.t.Helper()
	code, b := fx.do(method, path, tok, body)
	if code != want {
		fx.t.Fatalf("%s %s: %d %s, want %d", method, path, code, b, want)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			fx.t.Fatalf("%s %s: %v: %s", method, path, err, b)
		}
	}
}

func (fx *fixture) conversation(tok string) string {
	fx.t.Helper()
	var c struct{ ID string }
	fx.json("POST", "/v1/conversations", tok, map[string]string{"app": "picker"}, 201, &c)
	return c.ID
}

type event struct {
	Name string
	Data map[string]any
	Raw  string
}

// ask posts a turn and reads its whole stream.
func (fx *fixture) ask(tok, conversation string, body any) (int, []event, []byte) {
	fx.t.Helper()
	res := fx.post("/v1/conversations/"+conversation+"/turns", tok, body)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, nil, b
	}
	if ct := res.Header.Get("Content-Type"); ct != "text/event-stream" {
		fx.t.Fatalf("content type %q", ct)
	}
	evs := readEvents(fx.t, bufio.NewReader(res.Body), "")
	return res.StatusCode, evs, nil
}

func (fx *fixture) post(path, tok string, body any) *http.Response {
	fx.t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", fx.srv.URL+path, bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+tok)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		fx.t.Fatal(err)
	}
	return res
}

// readEvents reads events until the stream ends, or until one named until has been read.
func readEvents(t *testing.T, r *bufio.Reader, until string) []event {
	t.Helper()
	var out []event
	var cur event
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return out
		}
		line = strings.TrimRight(line, "\n")
		switch {
		case strings.HasPrefix(line, "event: "):
			cur.Name = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			cur.Raw = strings.TrimPrefix(line, "data: ")
			if err := json.Unmarshal([]byte(cur.Raw), &cur.Data); err != nil {
				t.Fatalf("data is not JSON: %q", cur.Raw)
			}
		case line == "" && cur.Name != "":
			if cur.Data["type"] != cur.Name {
				t.Errorf("event %s carries type %v", cur.Name, cur.Data["type"])
			}
			out = append(out, cur)
			if cur.Name == until {
				return out
			}
			cur = event{}
		}
	}
}

func names(evs []event) []string {
	out := make([]string, len(evs))
	for i, e := range evs {
		out[i] = e.Name
	}
	return out
}

func last(evs []event, name string) event {
	for i := len(evs) - 1; i >= 0; i-- {
		if evs[i].Name == name {
			return evs[i]
		}
	}
	return event{}
}

type fakeIAM struct {
	srv *httptest.Server

	mu       sync.Mutex
	subjects []string
	refuse   string
}

func newFakeIAM(t *testing.T) *fakeIAM {
	f := &fakeIAM{}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1/tokens:delegate" || r.Header.Get("Authorization") != "Bearer "+serviceToken {
			http.Error(w, "unexpected", http.StatusBadRequest)
			return
		}
		var b struct {
			SubjectToken string `json:"subject_token"`
			TTLSeconds   int    `json:"ttl_seconds"`
		}
		_ = json.NewDecoder(r.Body).Decode(&b)
		f.mu.Lock()
		f.subjects = append(f.subjects, b.SubjectToken)
		refuse := f.refuse
		f.mu.Unlock()
		if refuse != "" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "no", "code": refuse})
			return
		}
		if b.TTLSeconds < 60 || b.TTLSeconds > 900 {
			http.Error(w, "ttl", http.StatusBadRequest)
			return
		}
		writeJSON(w, 200, map[string]any{"token": "delegated-for-the-turn", "expires_at": time.Now().Add(time.Duration(b.TTLSeconds) * time.Second)})
	}))
	t.Cleanup(f.srv.Close)
	return f
}

type fakeExecutor struct {
	mu    sync.Mutex
	calls []Call
	toks  []string
	sleep time.Duration
}

func (f *fakeExecutor) Execute(ctx context.Context, token string, c Call) Result {
	f.mu.Lock()
	f.calls = append(f.calls, c)
	f.toks = append(f.toks, token)
	f.mu.Unlock()
	if f.sleep > 0 {
		select {
		case <-ctx.Done():
			return Result{}
		case <-time.After(f.sleep):
		}
	}
	return Result{OK: true, Content: `{"total":3}`, Data: json.RawMessage(`{"events":[{"id":"e1"},{"id":"e2"},{"id":"e3"}]}`), Route: "GET /v1/events", Status: 200}
}

func (f *fakeExecutor) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

// Recorded responses.

func say(text string, u Usage) Response {
	return Response{Events: []Event{{Text: text}, {Usage: &u}, {Stop: "end_turn"}}}
}

func useTools(u Usage, uses ...ToolUse) Response {
	evs := []Event{{Text: "Let me look. "}}
	for i := range uses {
		evs = append(evs, Event{ToolUse: &uses[i]})
	}
	return Response{Events: append(evs, Event{Usage: &u}, Event{Stop: "tool_use"})}
}

var small = Usage{Input: 100, Output: 20, CacheRead: 1000, CacheWrite: 10}
