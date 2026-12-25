package dataaccess

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

var tuples = []authz.Tuple{
	{User: authz.Platform, Relation: "parent", Object: "volcano:v1"},
	{User: "volcano:v1", Relation: "parent", Object: "station:ST01"},
	{User: "volcano:v1", Relation: "parent", Object: "station:ST02"},
	{User: "station:ST01", Relation: "parent", Object: "stream:XX_ST01_00_H_H_Z"},
	{User: "station:ST02", Relation: "parent", Object: "stream:XX_ST02_00_H_H_Z"},
	{User: "user:v@example.org", Relation: "viewer", Object: "station:ST01"},
	{User: "device:ST01", Relation: "device", Object: "station:ST01"},
	{User: "service:rsam", Relation: "writer", Object: authz.Platform},
}

func TestObjects(t *testing.T) {
	ctx := context.Background()
	l := New(authztest.New(t, tuples...))
	streams, err := l.Objects(ctx, "user:v@example.org", "fdsnws.streams.read")
	if err != nil || len(streams) != 1 || !streams.Has("XX_ST01_00_H_H_Z") {
		t.Fatalf("streams %v %v", streams, err)
	}
	stations, err := l.Objects(ctx, "user:v@example.org", "fdsnws.stations.read")
	if err != nil || len(stations) != 1 || !stations.Has("ST01") {
		t.Fatalf("stations %v %v", stations, err)
	}
	// seedlink.streams.read is the same relation on the same type: the list is shared.
	if _, err := l.Objects(ctx, "user:v@example.org", "seedlink.streams.read"); err != nil || l.Calls() != 2 {
		t.Fatalf("%d calls, %v", l.Calls(), err)
	}
	if _, err := l.Objects(ctx, "user:v@example.org", "no.such.permission"); !errors.Is(err, authz.ErrUnknownPermission) {
		t.Fatal(err)
	}
}

func TestObjectsSharedAndRefreshed(t *testing.T) {
	ctx := context.Background()
	az := authztest.New(t, tuples...)
	now := time.Now()
	l := &Lists{Authz: az, Now: func() time.Time { return now }}
	var wg sync.WaitGroup
	for range 50 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := l.Objects(ctx, "user:v@example.org", "fdsnws.streams.read"); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if l.Calls() != 1 {
		t.Fatalf("%d calls for 50 concurrent requests", l.Calls())
	}
	if err := az.Write(ctx, nil, []authz.Tuple{{User: "user:v@example.org", Relation: "viewer", Object: "station:ST01"}}); err != nil {
		t.Fatal(err)
	}
	if s, _ := l.Objects(ctx, "user:v@example.org", "fdsnws.streams.read"); !s.Has("XX_ST01_00_H_H_Z") {
		t.Fatal("the list changed before the TTL")
	}
	now = now.Add(TTL)
	if s, _ := l.Objects(ctx, "user:v@example.org", "fdsnws.streams.read"); len(s) != 0 {
		t.Fatalf("a revoked grant still reads %v after the TTL", s)
	}
}

func TestLive(t *testing.T) {
	ctx := context.Background()
	az := authztest.New(t, tuples...)
	now := time.Now()
	l := &Lists{Authz: az, Now: func() time.Time { return now }}
	canRead, err := l.Live(ctx, "user:v@example.org", "seedlink.streams.read")
	if err != nil || !canRead("XX_ST01_00_H_H_Z") || canRead("XX_ST02_00_H_H_Z") {
		t.Fatalf("live: %v", err)
	}
	if err := az.Write(ctx, []authz.Tuple{{User: "user:v@example.org", Relation: "viewer", Object: "station:ST02"}},
		[]authz.Tuple{{User: "user:v@example.org", Relation: "viewer", Object: "station:ST01"}}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(TTL + time.Second)
	if canRead("XX_ST01_00_H_H_Z") || !canRead("XX_ST02_00_H_H_Z") {
		t.Fatal("a session kept its old access after a minute")
	}
}

func TestLiveFailsClosed(t *testing.T) {
	fake := authz.NewFake(tuples...)
	now := time.Now()
	l := &Lists{Authz: authz.New(fake), Now: func() time.Time { return now }}
	canRead, err := l.Live(context.Background(), "user:v@example.org", "seedlink.streams.read")
	if err != nil || !canRead("XX_ST01_00_H_H_Z") {
		t.Fatal(err)
	}
	fake.Down = true
	now = now.Add(TTL)
	if canRead("XX_ST01_00_H_H_Z") {
		t.Fatal("read while the authorization service was down")
	}
	fake.Down = false
	if canRead("XX_ST01_00_H_H_Z") {
		t.Fatal("asked again before the retry interval")
	}
	now = now.Add(retryAfter)
	if !canRead("XX_ST01_00_H_H_Z") {
		t.Fatal("not renewed once the service was back")
	}
	if _, err := l.Live(context.Background(), "user:other", "seedlink.streams.read"); err != nil {
		t.Fatal(err)
	}
	fake.Down = true
	if _, err := l.Live(context.Background(), "user:third", "seedlink.streams.read"); !errors.Is(err, authz.ErrUnavailable) {
		t.Fatalf("a session opened while the service was down: %v", err)
	}
}

func TestCheck(t *testing.T) {
	ctx := context.Background()
	l := New(authztest.New(t, tuples...))
	for _, c := range []struct {
		principal, permission, id string
		want                      bool
	}{
		{"device:ST01", "ingest.batches.create", "ST01", true},
		{"device:ST01", "ingest.batches.create", "ST02", false},
		{"device:ST01", "ingest.streams.append", "XX_ST01_00_H_H_Z", true},
		{"device:ST01", "ingest.streams.append", "XX_ST02_00_H_H_Z", false},
		{"service:rsam", "ingest.streams.append", "XX_ST02_00_H_H_Z", true},
		{"user:v@example.org", "ingest.streams.append", "XX_ST01_00_H_H_Z", false},
	} {
		if got, err := l.Check(ctx, c.principal, c.permission, c.id); err != nil || got != c.want {
			t.Errorf("%s %s %s: %v %v", c.principal, c.permission, c.id, got, err)
		}
	}
	if _, err := l.Check(ctx, "user:v@example.org", "dataapi.apps.list", "x"); err == nil {
		t.Fatal("an authenticated-only permission has no object")
	}
}

func TestRequire(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "tokens.json")
	os.WriteFile(path, []byte(`[{"token":"viewer-token-1","principal":"user:v@example.org"}]`), 0o600)
	store, err := auth.LoadTokens(path)
	if err != nil {
		t.Fatal(err)
	}
	fake := authz.NewFake(tuples...)
	l := New(authz.New(fake))
	h := func(w http.ResponseWriter, r *http.Request) {
		if _, set, ok := l.Require(w, r, store, "fdsnws.streams.read"); ok && set.Has("XX_ST01_00_H_H_Z") {
			w.WriteHeader(http.StatusOK)
		}
	}
	do := func(token string) int {
		r := httptest.NewRequest("GET", "/", nil)
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h(w, r)
		return w.Code
	}
	if c := do("viewer-token-1"); c != 200 {
		t.Fatal(c)
	}
	if c := do(""); c != 401 {
		t.Fatal(c)
	}
	fake.Down = true
	l.Now = func() time.Time { return time.Now().Add(TTL) }
	if c := do("viewer-token-1"); c != 503 {
		t.Fatal(c)
	}
}

func TestCheckRefusesMalformedIDs(t *testing.T) {
	l := New(authztest.New(t, tuples...))
	for _, id := range []string{"", "ST01#device", "station:ST01", "ST*"} {
		if ok, err := l.Check(context.Background(), "device:ST01", "ingest.batches.create", id); ok || err != nil {
			t.Errorf("%q: %v %v", id, ok, err)
		}
	}
}
