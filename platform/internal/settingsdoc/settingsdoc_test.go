package settingsdoc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func backends(t *testing.T) map[string]func() Backend {
	t.Helper()
	dir := t.TempDir()
	n := 0
	out := map[string]func() Backend{
		"memory": func() Backend { return &File{} },
		"file": func() Backend {
			n++
			return &File{Path: filepath.Join(dir, fmt.Sprintf("s%d.json", n))}
		},
	}
	if dsn := os.Getenv("TEST_POSTGRES_URL"); dsn != "" {
		out["postgres"] = func() Backend {
			ctx := context.Background()
			pool, err := pgxpool.New(ctx, dsn)
			if err != nil {
				t.Fatal(err)
			}
			table := fmt.Sprintf("settingsdoc_test_%d", time.Now().UnixNano())
			if _, err := pool.Exec(ctx, `CREATE TABLE `+table+` (seq BIGSERIAL PRIMARY KEY, scope TEXT NOT NULL,
				version INTEGER NOT NULL, doc JSONB, updated_by TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				note TEXT NOT NULL DEFAULT '', UNIQUE (scope, version))`); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				_, _ = pool.Exec(context.Background(), `DROP TABLE `+table)
				pool.Close()
			})
			p, err := NewPG(pool, table)
			if err != nil {
				t.Fatal(err)
			}
			return p
		}
	}
	return out
}

func TestVersionsConflictsAndSeed(t *testing.T) {
	ctx := context.Background()
	for name, mk := range backends(t) {
		t.Run(name, func(t *testing.T) {
			s := New(mk())
			seeded, err := s.Seed(ctx, map[string]json.RawMessage{"a": json.RawMessage(`{"x":1}`)}, "seed")
			if err != nil || !seeded {
				t.Fatalf("seed: %v %v", seeded, err)
			}
			if again, _ := s.Seed(ctx, map[string]json.RawMessage{"b": json.RawMessage(`{}`)}, "seed"); again {
				t.Fatal("seeded twice")
			}
			if _, err := s.Apply(ctx, []Change{{Scope: "a", Prev: 0, Doc: json.RawMessage(`{"x":2}`)}}, "u", ""); !errors.Is(err, ErrConflict) {
				t.Fatalf("stale write: %v", err)
			}
			if _, err := s.Apply(ctx, []Change{{Scope: "a", Prev: 1, Doc: json.RawMessage(`{"x":2}`)},
				{Scope: "b", Prev: 1, Doc: json.RawMessage(`{}`)}}, "u", ""); !errors.Is(err, ErrConflict) {
				t.Fatalf("partly stale batch: %v", err)
			}
			if e, _ := s.Get("a"); !bytes.Equal(e.Doc, []byte(`{"x":1}`)) || e.Version != 1 {
				t.Fatalf("a batch with a stale change wrote something: %+v", e)
			}
			if _, err := s.Apply(ctx, []Change{{Scope: "a", Prev: 1, Doc: json.RawMessage(`{"x":2}`)}}, "u", "why"); err != nil {
				t.Fatal(err)
			}
			if _, err := s.Apply(ctx, []Change{{Scope: "a", Prev: 2}}, "u", ""); err != nil {
				t.Fatal(err)
			}
			if _, ok := s.Get("a"); ok {
				t.Fatal("removed scope still current")
			}
			h, _ := s.History(ctx, "a")
			if len(h) != 3 || h[0].Version != 3 || !h[0].Removed() || h[1].Note != "why" || h[1].UpdatedBy != "u" {
				t.Fatalf("history: %+v", h)
			}
			// A removed scope is recreated from nothing, as a caller that cannot see it starts; only once.
			if e, err := s.Apply(ctx, []Change{{Scope: "a", Prev: 0, Doc: json.RawMessage(`{"x":3}`)}}, "u", ""); err != nil || e[0].Version != 4 {
				t.Fatalf("recreate: %v %+v", err, e)
			}
			if _, err := s.Apply(ctx, []Change{{Scope: "a", Prev: 0, Doc: json.RawMessage(`{"x":4}`)}}, "u", ""); !errors.Is(err, ErrConflict) {
				t.Fatalf("recreate twice: %v", err)
			}
		})
	}
}

func TestWatchSeesOtherReplica(t *testing.T) {
	b := &File{}
	writer, reader := New(b), New(b)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	got := make(chan map[string]Entry, 4)
	go reader.Watch(ctx, 10*time.Millisecond, func(m map[string]Entry) { got <- m })
	<-got
	if _, err := writer.Apply(ctx, []Change{{Scope: "v", Doc: json.RawMessage(`{"k":true}`)}}, "u", ""); err != nil {
		t.Fatal(err)
	}
	select {
	case m := <-got:
		if _, ok := m["v"]; !ok {
			t.Fatalf("watch: %v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the change was not seen")
	}
}

func TestWatchSeesItsOwnWrite(t *testing.T) {
	s := New(&File{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	got := make(chan map[string]Entry, 4)
	go s.Watch(ctx, 10*time.Millisecond, func(m map[string]Entry) { got <- m })
	<-got
	if _, err := s.Apply(ctx, []Change{{Scope: "v", Doc: json.RawMessage(`{"k":true}`)}}, "u", ""); err != nil {
		t.Fatal(err)
	}
	select {
	case m := <-got:
		if _, ok := m["v"]; !ok {
			t.Fatalf("watch: %v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("a change written through the same store was not delivered")
	}
}

func TestHandlers(t *testing.T) {
	var audited []string
	h := &Handlers{Store: New(&File{}), Kind: "test.rules",
		Validate: func(scope string, doc json.RawMessage) (json.RawMessage, error) {
			var v struct {
				Limit int `json:"limit"`
			}
			if err := Decode(doc, &v); err != nil {
				return nil, err
			}
			if v.Limit < 1 {
				return nil, Invalid("limit must be at least 1")
			}
			return doc, nil
		},
		Audit: func(_ *http.Request, actor, action, scope string, v int) {
			audited = append(audited, fmt.Sprintf("%s %s %s v%d", actor, action, scope, v))
		}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /s", h.List)
	mux.HandleFunc("GET /s/export", h.Export)
	mux.HandleFunc("POST /s/import", func(w http.ResponseWriter, r *http.Request) { h.Import(w, r, "ana") })
	mux.HandleFunc("GET /s/{scope}", func(w http.ResponseWriter, r *http.Request) { h.Get(w, r, r.PathValue("scope")) })
	mux.HandleFunc("PUT /s/{scope}", func(w http.ResponseWriter, r *http.Request) { h.Put(w, r, "ana", r.PathValue("scope")) })
	mux.HandleFunc("GET /s/{scope}/history", func(w http.ResponseWriter, r *http.Request) { h.History(w, r, r.PathValue("scope")) })
	mux.HandleFunc("POST /s/{scope}/rollback", func(w http.ResponseWriter, r *http.Request) { h.Rollback(w, r, "ana", r.PathValue("scope")) })
	srv := httptest.NewServer(mux)
	defer srv.Close()
	call := func(method, path, body string) (int, map[string]any) {
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var m map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&m)
		return resp.StatusCode, m
	}
	if c, m := call("PUT", "/s/v1", `{"version":0,"doc":{"limit":0}}`); c != 400 || !strings.Contains(m["error"].(string), "at least 1") {
		t.Fatalf("invalid: %d %v", c, m)
	}
	if c, m := call("PUT", "/s/v1", `{"version":0,"doc":{"limit":3,"typo":1}}`); c != 400 {
		t.Fatalf("unknown field: %d %v", c, m)
	}
	if c, _ := call("PUT", "/s/v1", `{"version":0,"doc":{"limit":3}}`); c != 200 {
		t.Fatal(c)
	}
	if c, _ := call("PUT", "/s/v1", `{"version":0,"doc":{"limit":4}}`); c != 409 {
		t.Fatalf("stale: %d", c)
	}
	call("PUT", "/s/v1", `{"version":1,"doc":{"limit":5},"note":"more"}`)
	if c, m := call("POST", "/s/v1/rollback", `{"to":1,"version":2}`); c != 200 || m["version"].(float64) != 3 {
		t.Fatalf("rollback: %d %v", c, m)
	}
	if _, m := call("GET", "/s/v1", ""); m["doc"].(map[string]any)["limit"].(float64) != 3 {
		t.Fatalf("after rollback: %v", m)
	}
	if _, m := call("GET", "/s/v1/history", ""); len(m["versions"].([]any)) != 3 {
		t.Fatalf("history: %v", m)
	}
	resp, _ := http.Get(srv.URL + "/s/export")
	var ex Export
	_ = json.NewDecoder(resp.Body).Decode(&ex)
	resp.Body.Close()
	if ex.Kind != "test.rules" || !bytes.Contains(ex.Scopes["v1"], []byte("3")) {
		t.Fatalf("export: %+v", ex)
	}
	if c, _ := call("POST", "/s/import", `{"kind":"other","scopes":{}}`); c != 400 {
		t.Fatalf("wrong kind: %d", c)
	}
	imp := `{"kind":"test.rules","scopes":{"v1":{"limit":7},"v2":{"limit":1}}}`
	if c, m := call("POST", "/s/import?dry_run=true", imp); c != 200 || m["applied"] != false {
		t.Fatalf("dry run: %d %v", c, m)
	}
	if _, m := call("GET", "/s/v1", ""); m["version"].(float64) != 3 {
		t.Fatal("dry run wrote")
	}
	c, m := call("POST", "/s/import", imp)
	scopes := m["scopes"].([]any)
	if c != 200 || m["applied"] != true || scopes[0].(map[string]any)["status"] != "changed" || scopes[1].(map[string]any)["status"] != "added" {
		t.Fatalf("import: %d %v", c, m)
	}
	ch := scopes[0].(map[string]any)["changes"].([]any)[0].(map[string]any)
	if ch["path"] != "limit" || ch["old"].(float64) != 3 || ch["new"].(float64) != 7 {
		t.Fatalf("diff: %v", ch)
	}
	if len(audited) != 5 || audited[2] != "ana roll back settings to version 1 v1 v3" {
		t.Fatalf("audit: %v", audited)
	}
}
