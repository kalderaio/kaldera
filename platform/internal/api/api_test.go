package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

func testServer(t *testing.T) Server {
	t.Helper()
	file := filepath.Join(t.TempDir(), "tokens.json")
	if err := os.WriteFile(file, []byte(`[{"token":"tok-ana-000000000000001","principal":"user:ana@example.org"},{"token":"tok-out-000000000000001","principal":"user:out@example.org"}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	tokens, err := auth.LoadTokens(file)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t, authz.Tuple{User: "user:ana@example.org", Relation: "viewer", Object: authz.Platform})
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	return Server{Name: "test", Title: "the test service", Auth: tokens, Authz: az, Now: func() time.Time { return now }, MaxBody: 64}
}

const readPermission = "planner.maintenance.list"

func do(s Server, tok, body string, fn func(*Call)) *httptest.ResponseRecorder {
	mux := http.NewServeMux()
	s.Handle(mux, "POST /v1/things/{id}", readPermission, fn)
	r := httptest.NewRequest("POST", "/v1/things/x?q=+a+", strings.NewReader(body))
	if tok != "" {
		r.Header.Set("Authorization", "Bearer "+tok)
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	return w
}

func TestHandleChecksTheCallerFirst(t *testing.T) {
	s := testServer(t)
	for tok, want := range map[string]int{"": 401, "tok-wrong-000000000000001": 401, "tok-out-000000000000001": 403, "tok-ana-000000000000001": 200} {
		ran := false
		w := do(s, tok, "", func(c *Call) {
			ran = true
			if c.Actor != "ana@example.org" || c.Path("id") != "x" || c.Query("q") != "a" || c.Now.Year() != 2026 {
				t.Errorf("call: %q %q %q %v", c.Actor, c.Path("id"), c.Query("q"), c.Now)
			}
			c.Reply(200, nil)
		})
		if w.Code != want || ran != (want == 200) {
			t.Errorf("token %q: status %d, ran %v, want %d", tok, w.Code, ran, want)
		}
	}
}

func TestHandleAnswersPanics(t *testing.T) {
	s := testServer(t)
	for name, c := range map[string]struct {
		fn   func(*Call)
		code int
		body string
	}{
		"field":     {func(*Call) { Object{}.Text("name", 5, true) }, 400, `{"error":"name is required","code":"field_required","request_id":"","field":"name"}`},
		"bad":       {func(*Call) { Bad("%d is too many", 9) }, 400, `{"error":"9 is too many","code":"invalid_request","request_id":""}`},
		"not found": {func(*Call) { NotFound("alarm", "100%d") }, 404, `{"error":"alarm 100%d not found","code":"not_found","request_id":""}`},
		"storage": {func(*Call) { docstore.Fail(errors.New("password=secret")) }, 503,
			`{"error":"the test service's storage is unavailable","code":"storage_unavailable","request_id":""}`},
		"details": {func(*Call) { RefuseWith(apierr.AlreadyExists, map[string]any{"existing_id": "a"}, "taken") }, 409,
			`{"error":"taken","code":"already_exists","request_id":"","details":{"existing_id":"a"}}`},
	} {
		after := false
		w := do(s, "tok-ana-000000000000001", "", func(x *Call) { x.After(func() { after = true }); c.fn(x) })
		if w.Code != c.code || strings.TrimSpace(w.Body.String()) != c.body || after {
			t.Errorf("%s: %d %s, after ran: %v", name, w.Code, w.Body, after)
		}
	}
	defer func() {
		if recover() != "a bug" {
			t.Error("a bug's panic must reach the server")
		}
	}()
	do(s, "tok-ana-000000000000001", "", func(*Call) { panic("a bug") })
}

func TestObjectBoundsTheBody(t *testing.T) {
	s := testServer(t)
	read := func(optional bool) func(*Call) { return func(c *Call) { c.Reply(200, c.Object(optional)) } }
	for _, c := range []struct {
		body     string
		optional bool
		code     int
	}{{`{"a":1}`, false, 200}, {``, true, 200}, {``, false, 400}, {`[1]`, false, 400}, {`{"a":1} x`, false, 400}, {`{"a":"` + strings.Repeat("x", 80) + `"}`, false, 413}} {
		if w := do(s, "tok-ana-000000000000001", c.body, read(c.optional)); w.Code != c.code {
			t.Errorf("%q: %d, want %d", c.body, w.Code, c.code)
		}
	}
}

func refusal(fn func()) (msg string) {
	defer func() {
		if e, ok := recover().(*Error); ok {
			msg = e.Message
		}
	}()
	fn()
	return ""
}

func TestObjectReaders(t *testing.T) {
	cur := "old"
	b := Object{"text": " hi ", "blank": " ", "n": 5.0, "null": nil, "flag": "yes", "ids": []any{"a", "a", "b"}, "js": "javascript:alert(1)", "web": "https://example.org/x"}
	if *b.Text("text", 5, true) != "hi" || b.Text("none", 5, false) != nil || b.OptText("none", 5, &cur) != &cur || b.OptText("null", 5, &cur) != nil {
		t.Error("text")
	}
	if *b.Number("n", 0, 5, true) != 5 || b.OptNumber("null", 0, 1, new(float64)) != nil || len(b.IDs("ids", 3)) != 2 || *b.OptURL("web", nil) != "https://example.org/x" {
		t.Error("values")
	}
	for want, fn := range map[string]func(){
		"blank is required":                   func() { b.Text("blank", 5, true) },
		"text must be at most 1 characters":   func() { b.Text("text", 1, false) },
		"n must be between 0 and 1.5":         func() { b.Number("n", 0, 1.5, false) },
		"flag must be true or false":          func() { b.Bool("flag", false) },
		"text must be one of a, b":            func() { b.OneOf("text", []string{"a", "b"}, true) },
		"ids must be a list of at most 1 ids": func() { b.IDs("ids", 1) },
		"js must be an http or https address": func() { b.OptURL("js", nil) },
		"none is required":                    func() { b.Sub("none") },
		"text must be a JSON object":          func() { b.Sub("text") },
	} {
		if got := refusal(fn); got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
	c := &Call{Now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	at := Object{"now": "2026-01-01T07:04:00+07:00", "later": "2026-01-01T00:06:00Z"}
	if got := c.PastTime(at, "now", true); got.Location() != time.UTC || got.Minute() != 4 {
		t.Error(got)
	}
	if got := refusal(func() { c.PastTime(at, "later", true) }); got != "later cannot be in the future" {
		t.Error(got)
	}
}

func TestNewID(t *testing.T) {
	seen := map[string]bool{}
	for range 1000 {
		id := NewID("al")
		if !regexp.MustCompile(`^al-[a-km-np-z2-9]{10}$`).MatchString(id) || seen[id] {
			t.Fatal(id)
		}
		seen[id] = true
	}
}
