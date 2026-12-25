package authz

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

type fakeIAM struct {
	mu   sync.Mutex
	apps map[string][]string
	down bool
}

func (f *fakeIAM) ExternalApps(context.Context) (map[string][]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.down {
		return nil, errors.New("iam down")
	}
	out := map[string][]string{}
	for k, v := range f.apps {
		out[k] = v
	}
	return out, nil
}

func (f *fakeIAM) set(apps map[string][]string, down bool) {
	f.mu.Lock()
	f.apps, f.down = apps, down
	f.mu.Unlock()
}

// An external app's approved permissions narrow its tokens like a compiled app's; a change in IAM (here, the
// app being disabled) reaches the service within the TTL and not before, and IAM failing denies once the copy
// is stale.
func TestExternalAppsAreNarrowedAndExpireWithinTheTTL(t *testing.T) {
	iam := &fakeIAM{apps: map[string][]string{"weather": {"fdsnws.stations.read", "iam.bindings.set"}}}
	now := time.Unix(1_700_000_000, 0)
	a := New(demo()).WithApps(map[string][]string{"viewer": {"qc.stations.read"}})
	a.now = func() time.Time { return now }
	a.WithExternalApps(iam, 30*time.Second)
	ctx := context.Background()

	allowed := func(app, perm string) bool {
		ok, err := a.CheckToken(ctx, appToken(app), perm, st01)
		if err != nil {
			t.Fatal(err)
		}
		return ok
	}
	if !allowed("weather", "fdsnws.stations.read") {
		t.Fatal("an approved permission of an external app was refused")
	}
	if allowed("weather", "device.desiredState.update") {
		t.Error("an external app passed a permission it was not approved for")
	}
	if a.AppDeclares("weather", "iam.bindings.set") {
		t.Error("a non-delegable permission from IAM was trusted")
	}
	if !allowed("viewer", "qc.stations.read") || a.ExternalAppFetches() != 1 {
		t.Errorf("a compiled app asked IAM: %d fetches", a.ExternalAppFetches())
	}
	for range 10 {
		allowed("weather", "fdsnws.stations.read")
		allowed("nobody", "fdsnws.stations.read")
	}
	if n := a.ExternalAppFetches(); n != 1 {
		t.Errorf("%d fetches within the TTL, want 1", n)
	}

	iam.set(map[string][]string{}, false)
	now = now.Add(29 * time.Second)
	if !allowed("weather", "fdsnws.stations.read") {
		t.Error("the copy was dropped before the TTL")
	}
	now = now.Add(time.Second)
	if allowed("weather", "fdsnws.stations.read") {
		t.Error("a disabled app still passes after the TTL")
	}

	iam.set(map[string][]string{"weather": {"fdsnws.stations.read"}}, false)
	a.ForgetExternalApps()
	if !allowed("weather", "fdsnws.stations.read") {
		t.Fatal("re-enabled app refused after ForgetExternalApps")
	}
	iam.set(nil, true)
	now = now.Add(30 * time.Second)
	if allowed("weather", "fdsnws.stations.read") {
		t.Error("a stale copy was trusted while IAM was down")
	}
	fetches := a.ExternalAppFetches()
	allowed("weather", "fdsnws.stations.read")
	if a.ExternalAppFetches() != fetches {
		t.Error("IAM was asked again before the retry interval")
	}
	if _, ok := a.AppPermissions("weather"); ok {
		t.Error("AppPermissions knows an app while IAM is down")
	}
}

func TestIAMAppsFetchesEnabledExternalApps(t *testing.T) {
	var gotAuth, gotQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth, gotQuery = r.Header.Get("Authorization"), r.URL.RawQuery
		json.NewEncoder(w).Encode(map[string]any{"apps": []map[string]any{
			{"id": "weather", "kind": "external", "enabled": true, "permissions": []string{"fdsnws.stations.read"}},
			{"id": "old", "kind": "external", "enabled": false, "permissions": []string{"fdsnws.stations.read"}},
			{"id": "picker", "kind": "first_party", "enabled": true, "permissions": []string{"events.events.update"}},
		}})
	}))
	defer srv.Close()
	apps, err := IAMApps{URL: srv.URL + "/", Token: "svc"}.ExternalApps(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if gotAuth != "Bearer svc" || gotQuery != "kind=external" {
		t.Errorf("asked with %q ?%s", gotAuth, gotQuery)
	}
	if len(apps) != 1 || len(apps["weather"]) != 1 {
		t.Errorf("apps = %v", apps)
	}
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusForbidden) })
	if _, err := (IAMApps{URL: srv.URL}).ExternalApps(context.Background()); err == nil {
		t.Error("a refused fetch was not an error")
	}
}

func TestDelegable(t *testing.T) {
	if Delegable("iam.bindings.set") || Delegable("access.certificates.create") || Delegable("nope.nope.nope") {
		t.Error("a reserved or unknown permission is delegable")
	}
	if !Delegable("fdsnws.stations.read") || !Delegable("events.events.update") {
		t.Error("an ordinary permission is not delegable")
	}
}
