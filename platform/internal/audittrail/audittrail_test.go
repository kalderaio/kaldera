package audittrail

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

type list struct{ got []Entry }

func (l *list) Add(e Entry) { l.got = append(l.got, e) }

func call(t *testing.T, service, method, pattern, path string, status int, h func(ctx context.Context)) []Entry {
	t.Helper()
	var l list
	mux := http.NewServeMux()
	mux.HandleFunc(method+" "+pattern, func(w http.ResponseWriter, r *http.Request) {
		h(r.Context())
		w.WriteHeader(status)
	})
	r, done := Watch(service, &l, httptest.NewRequest(method, path, nil))
	mux.ServeHTTP(httptest.NewRecorder(), r)
	done(status, r.Pattern)
	return l.got
}

func by(who, via string) func(context.Context) {
	return func(ctx context.Context) { Identify(ctx, who, via) }
}

func TestAChangeIsRecordedByItself(t *testing.T) {
	got := call(t, "events", "POST", "/v1/catalogues/{id}/archive", "/v1/catalogues/swarm/archive", 200, by("user:ana@x.test", "service:assistant"))
	if len(got) != 1 {
		t.Fatalf("%d entries", len(got))
	}
	e := got[0]
	if e.Service != "events" || e.Actor != "user:ana@x.test" || e.Via != "service:assistant" || e.Action != "catalogue.archive" || e.Target != "/v1/catalogues/swarm/archive" || len(e.ID) != 32 {
		t.Errorf("%+v", e)
	}
	got = call(t, "obslog", "PUT", "/v1/new/{x}", "/v1/new/1", 204, func(ctx context.Context) {
		Identify(ctx, "user:ana@x.test", "")
		Describe(ctx, "reports/r1", "version", 3, "note", "")
	})
	if len(got) != 1 || got[0].Action != Unlisted || got[0].Target != "reports/r1" || got[0].Detail != "PUT /v1/new/{x} version=3" {
		t.Errorf("a route not in the contracts yet: %+v", got)
	}
}

func TestWhatIsNotRecorded(t *testing.T) {
	ana := by("user:ana@x.test", "")
	for name, n := range map[string][]Entry{
		"a read":                  call(t, "events", "GET", "/v1/events", "/v1/events", 200, ana),
		"a refusal":               call(t, "events", "POST", "/v1/events", "/v1/events", 403, ana),
		"nobody":                  call(t, "broadcast", "POST", "/v1/webhooks/sms", "/v1/webhooks/sms", 200, func(context.Context) {}),
		"a device":                call(t, "ingest", "POST", "/v1/batches", "/v1/batches", 200, by("device:ST01", "")),
		"a preview":               call(t, "obslog", "POST", "/v1/report-templates/{volcano}/preview", "/v1/report-templates/v1/preview", 200, ana),
		"a service's own routine": call(t, "events", "POST", "/v1/picks", "/v1/picks", 200, by("service:detector", "")),
		"a dry run": call(t, "events", "POST", "/v1/settings/import", "/v1/settings/import", 200, func(ctx context.Context) {
			ana(ctx)
			Unchanged(ctx)
		}),
	} {
		if len(n) != 0 {
			t.Errorf("%s was recorded: %+v", name, n)
		}
	}
	if n := call(t, "events", "PUT", "/v1/settings/{scope}", "/v1/settings/x", 200, by("service:setup", "")); len(n) != 1 {
		t.Errorf("a service changing settings must be recorded: %+v", n)
	}
	if n := call(t, "events", "POST", "/v1/picks", "/v1/picks", 200, ana); len(n) != 1 {
		t.Errorf("a person's picks must be recorded: %+v", n)
	}
}

func TestSenderKeepsEntriesUntilIAMTakesThem(t *testing.T) {
	var mu sync.Mutex
	up := false
	var ids []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer tok" || !up {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		var in struct{ Entries []Entry }
		_ = json.NewDecoder(r.Body).Decode(&in)
		for _, e := range in.Entries {
			ids = append(ids, e.ID)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	file := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(file, []byte("tok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := &Sender{URL: srv.URL, TokenFile: file, HTTP: srv.Client(), Every: 5 * time.Millisecond, wake: make(chan struct{}, 1)}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	s.Add(Entry{ID: "a"})
	time.Sleep(30 * time.Millisecond)
	mu.Lock()
	up = true
	mu.Unlock()
	for range MaxBatch + 1 {
		s.Add(Entry{ID: "b"})
	}
	cancel()
	<-done
	if len(ids) != MaxBatch+2 || ids[0] != "a" {
		t.Errorf("%d entries arrived, first %v", len(ids), ids[:min(1, len(ids))])
	}
}
