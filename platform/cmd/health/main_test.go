package main

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/health"
)

func TestReportsNeedThePlatformViewer(t *testing.T) {
	p := filepath.Join(t.TempDir(), "tokens.json")
	_ = os.WriteFile(p, []byte(`[
		{"token": "viewer-token-0001", "principal": "user:vera@x.test"},
		{"token": "station-token-002", "principal": "user:sam@x.test"},
		{"token": "health-token-0003", "principal": "service:health"}
	]`), 0o600)
	store, err := auth.LoadTokens(p)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "user:vera@x.test", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "service:health", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "volcano:v1"},
		authz.Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST01"},
		authz.Tuple{User: "user:sam@x.test", Relation: "viewer", Object: "station:ST01"},
	)
	report := func() any { return map[string]any{"ok": true} }
	ready := true
	mux := routes(az, store, &health.MemoryHeartbeats{}, nil, views{storage: report, streams: report, history: report, versions: report, health: func() any {
		if !ready {
			return nil
		}
		return map[string]any{"healthy": true}
	}})
	get := func(path, token string) int {
		r := httptest.NewRequest("GET", path, nil)
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code
	}
	for _, path := range []string{"/v1/storage", "/v1/streams", "/v1/health", "/v1/incidents/history", "/v1/health/versions"} {
		for token, want := range map[string]int{"": 401, "viewer-token-0001": 200, "health-token-0003": 200, "station-token-002": 403} {
			if got := get(path, token); got != want {
				t.Errorf("%s with %q: %d, want %d", path, token, got, want)
			}
		}
	}
	ready = false
	if got := get("/v1/health", "viewer-token-0001"); got != 503 {
		t.Errorf("before the first evaluation: %d", got)
	}
}

func TestHeartbeatsAreKeptForRegisteredServices(t *testing.T) {
	p := filepath.Join(t.TempDir(), "tokens.json")
	_ = os.WriteFile(p, []byte(`[
		{"token": "rsam-token-000001", "principal": "service:rsam"},
		{"token": "other-token-00002", "principal": "service:other"},
		{"token": "viewer-token-0003", "principal": "user:vera@x.test"}
	]`), 0o600)
	store, err := auth.LoadTokens(p)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "service:rsam", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "service:other", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "user:vera@x.test", Relation: "viewer", Object: authz.Platform},
	)
	beats := &health.MemoryHeartbeats{}
	mux := routes(az, store, beats, map[string]string{"rsam": "applications"}, views{})
	post := func(token, body string) int {
		r := httptest.NewRequest("POST", "/v1/health/heartbeats", strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code
	}
	good := `{"instance": "rsam-7c9f", "release": "1.4.0", "commit": "abc", "inputs": "def", "started_at": "2026-12-20T10:00:00Z"}`
	for _, c := range []struct {
		token, body string
		want        int
	}{
		{"rsam-token-000001", good, 204},
		{"rsam-token-000001", `{"instance": "rsam-7c9f"}`, 400},
		{"other-token-00002", good, 403},
		{"viewer-token-0003", good, 403},
	} {
		if got := post(c.token, c.body); got != c.want {
			t.Errorf("%s %s: %d, want %d", c.token, c.body, got, c.want)
		}
	}
	hs, _ := beats.List(context.Background())
	if len(hs) != 1 || hs[0].Service != "rsam" || hs[0].Release != "1.4.0" || hs[0].HeardAt.IsZero() {
		t.Errorf("kept %+v", hs)
	}
}
