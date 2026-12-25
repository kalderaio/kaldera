package authz

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

var (
	st01  = resname.MustBuild("station", "v1", "ST01")
	st02  = resname.MustBuild("station", "v1", "ST02")
	main_ = resname.MustBuild("catalogue", "main")
)

func demo() *Fake {
	return NewFake(
		Tuple{User: "user:root@x.test", Relation: "admin", Object: Platform},
		Tuple{User: Platform, Relation: "parent", Object: "volcano:v1"},
		Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST01"},
		Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST02"},
		Tuple{User: "user:vera@x.test", Relation: "viewer", Object: "station:ST01"},
		Tuple{User: "device:ST01", Relation: "device", Object: "station:ST01"},
		Tuple{User: Platform, Relation: "parent", Object: "catalogue:main"},
	)
}

func TestCheckMapsPermissionsToRelations(t *testing.T) {
	a := New(demo())
	ctx := context.Background()
	for _, c := range []struct {
		principal, permission, resource string
		want                            bool
	}{
		{"user:vera@x.test", "fdsnws.stations.read", st01, true},
		{"user:vera@x.test", "fdsnws.stations.read", st02, false},
		{"user:vera@x.test", "device.desiredState.update", st01, false},
		{"user:root@x.test", "device.desiredState.update", st02, true},
		{"device:ST01", "ingest.batches.create", st01, true},
		{"device:ST01", "ingest.batches.create", st02, false},
		{"device:ST01", "device.desiredState.get", st01, true},
		{"user:root@x.test", "ingest.batches.create", st01, false},
		{"user:vera@x.test", "events.eventTypes.list", main_, true},
		{"", "events.eventTypes.list", main_, false},
		{"device:gw-a", "device.gateways.reportStatus", resname.MustBuild("gateway", "gw-a"), true},
		{"device:gw-b", "device.gateways.reportStatus", resname.MustBuild("gateway", "gw-a"), false},
		{"user:root@x.test", "iam.bindings.set", st01, true},
		{"user:vera@x.test", "iam.bindings.set", st01, false},
		// A station is its code: the volcano in its name, "-" when the caller does not know it, is not looked at.
		{"user:vera@x.test", "fdsnws.stations.read", resname.MustBuild("station", "-", "ST01"), true},
		{"user:vera@x.test", "fdsnws.stations.read", resname.MustBuild("station", "v2", "ST01"), true},
		{"user:vera@x.test", "fdsnws.stations.read", resname.MustBuild("station", "-", "ST02"), false},
		{"device:ST01", "ingest.batches.create", resname.MustBuild("station", "-", "ST01"), true},
	} {
		got, err := a.Check(ctx, c.principal, c.permission, c.resource)
		if err != nil || got != c.want {
			t.Errorf("%s %s %s = %v, %v; want %v", c.principal, c.permission, c.resource, got, err, c.want)
		}
	}
	if _, err := a.Check(ctx, "user:vera@x.test", "fdsnws.stations.read", main_); !errors.Is(err, ErrWrongResource) {
		t.Errorf("a station permission on a catalogue: %v", err)
	}
	if _, err := a.Check(ctx, "user:vera@x.test", "fdsnws.planets.read", st01); !errors.Is(err, ErrUnknownPermission) {
		t.Errorf("unknown permission: %v", err)
	}
	if _, err := a.Check(ctx, "user:vera@x.test", "fdsnws.stations.read", "ST01"); err == nil {
		t.Error("a bare id accepted as a resource")
	}
	if _, err := a.Check(ctx, "user:vera@x.test", "iam.bindings.set", resname.MustBuild("access_grant", "ag-1")); err == nil {
		t.Error("a resource without an authorization object accepted")
	}
	got, err := a.BatchCheck(ctx, "user:vera@x.test", []Request{
		{"fdsnws.stations.read", st01}, {"fdsnws.stations.read", st02}, {"nope.nope.nope", st01}, {"qc.stations.read", st01},
	})
	if err != nil || got[0] != true || got[1] || got[2] || !got[3] {
		t.Errorf("batch = %v, %v", got, err)
	}
	ids, err := a.ListObjects(ctx, "user:root@x.test", "fdsnws.stations.read")
	if err != nil || len(ids) != 2 || ids[0] != "ST01" || ids[1] != "ST02" {
		t.Errorf("list = %v, %v", ids, err)
	}
}

func TestCacheAndFailClosed(t *testing.T) {
	f := demo()
	a := New(f)
	clock := time.Now()
	a.now = func() time.Time { return clock }
	ctx := context.Background()
	if ok, _ := a.Check(ctx, "user:sam@x.test", "fdsnws.stations.read", st02); ok {
		t.Fatal("sam reads ST02 before the grant")
	}
	_ = f.Write(ctx, []Tuple{{User: "user:sam@x.test", Relation: "viewer", Object: "station:ST02"}}, nil)
	if ok, _ := a.Check(ctx, "user:sam@x.test", "fdsnws.stations.read", st02); ok {
		t.Error("the cached answer was not used")
	}
	clock = clock.Add(CacheTTL + time.Second)
	if ok, _ := a.Check(ctx, "user:sam@x.test", "fdsnws.stations.read", st02); !ok {
		t.Error("the grant is not seen after the cache expires")
	}
	if err := a.Write(ctx, nil, []Tuple{{User: "user:sam@x.test", Relation: "viewer", Object: "station:ST02"}}); err != nil {
		t.Fatal(err)
	}
	if ok, _ := a.Check(ctx, "user:sam@x.test", "fdsnws.stations.read", st02); ok {
		t.Error("a write through the Authorizer did not forget the cache")
	}

	f.Down = true
	a.Forget()
	if ok, err := a.Check(ctx, "user:root@x.test", "fdsnws.stations.read", st01); ok || !errors.Is(err, ErrUnavailable) {
		t.Errorf("down: %v %v", ok, err)
	}
	if a.Ready(ctx) == nil {
		t.Error("ready while down")
	}
	if _, failures := statsOf(a); failures == 0 {
		t.Error("failure not counted")
	}
}

func statsOf(a *Authorizer) (checks, failures int64) {
	c, _, f, _ := a.Stats()
	return c, f
}

func TestRequire(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "tokens.json")
	_ = os.WriteFile(p, []byte(`[{"token":"vera-token-0001","principal":"user:vera@x.test"}]`), 0o600)
	store, err := auth.LoadTokens(p)
	if err != nil {
		t.Fatal(err)
	}
	f := demo()
	a := New(f)
	h := func(resource string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if tok, ok := a.Require(w, r, store, "fdsnws.stations.read", resource); ok {
				_, _ = w.Write([]byte(tok.Principal))
			}
		}
	}
	for _, c := range []struct {
		token, resource string
		down            bool
		want            int
	}{
		{"", st01, false, 401},
		{"vera-token-0001", st01, false, 200},
		{"vera-token-0001", st02, false, 403},
		{"vera-token-0001", st01, true, 503},
	} {
		f.Down = c.down
		a.Forget()
		r := httptest.NewRequest("GET", "/", nil)
		if c.token != "" {
			r.Header.Set("Authorization", "Bearer "+c.token)
		}
		w := httptest.NewRecorder()
		h(c.resource)(w, r)
		if w.Code != c.want {
			t.Errorf("%+v: %d", c, w.Code)
		}
	}
}
