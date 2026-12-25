package access

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func TestRequesterOnTarget(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	if err := e.svc.Authz.Write(ctx, []authz.Tuple{{User: "user:ra@example.org", Relation: "remote_access_requester", Object: "access_target:platform-servers"}}, nil); err != nil {
		t.Fatal(err)
	}
	tok := userToken(t, "ra@example.org", time.Now().Add(-time.Minute))
	rec := e.call("GET", "/v1/access/targets", tok, nil)
	var ts struct{ Targets []Target }
	json.Unmarshal(rec.Body.Bytes(), &ts)
	if rec.Code != 200 || len(ts.Targets) != 1 || ts.Targets[0].Name != "//access.openkaldera.org/targets/platform-servers" {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	other := userToken(t, "nobody@example.org", time.Now().Add(-time.Minute))
	rec = e.call("GET", "/v1/access/targets", other, nil)
	json.Unmarshal(rec.Body.Bytes(), &ts)
	if rec.Code != 200 || len(ts.Targets) != 0 {
		t.Fatalf("someone else: %d %s", rec.Code, rec.Body)
	}

	_, line := edKey(t)
	body := map[string]any{"public_key": line, "reason": reason}
	if rec := e.call("POST", "/v1/access/ssh-certificates", other, body); rec.Code != http.StatusForbidden {
		t.Fatalf("someone else granted: %d", rec.Code)
	}
	rec = e.call("POST", "/v1/access/ssh-certificates", tok, body)
	if rec.Code != http.StatusCreated {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var out struct {
		Grant struct{ ID, Name string }
	}
	json.Unmarshal(rec.Body.Bytes(), &out)
	if out.Grant.Name != "//access.openkaldera.org/grants/"+out.Grant.ID {
		t.Fatalf("grant name %q", out.Grant.Name)
	}
	// Revoking and listing are for the target's owners.
	if rec := e.call("POST", "/v1/access/grants/"+out.Grant.ID+"/revoke", tok, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("requester revoked: %d", rec.Code)
	}
	if rec := e.call("GET", "/v1/access/grants", tok, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("requester listed: %d", rec.Code)
	}
	if err := e.svc.Authz.Write(ctx, []authz.Tuple{{User: "user:owner@example.org", Relation: "owner", Object: "access_target:platform-servers"}}, nil); err != nil {
		t.Fatal(err)
	}
	if rec := e.call("POST", "/v1/access/grants/"+out.Grant.ID+"/revoke", userToken(t, "owner@example.org", time.Now()), nil); rec.Code != http.StatusOK {
		t.Fatalf("owner revoke: %d %s", rec.Code, rec.Body)
	}
}

func TestRequesterOnStation(t *testing.T) {
	e := newStationEnv(t)
	if err := e.svc.Authz.Write(context.Background(), []authz.Tuple{{User: "user:ra@example.org", Relation: "remote_access_requester", Object: "station:ST01"}}, nil); err != nil {
		t.Fatal(err)
	}
	tok := userToken(t, "ra@example.org", time.Now().Add(-time.Minute))
	_, line := edKey(t)
	for station, want := range map[string]int{"ST02": http.StatusForbidden, "ST01": http.StatusCreated} {
		rec := e.call("POST", "/v1/access/station-sessions", tok,
			map[string]any{"station": station, "public_key": line, "reason": stationReason, "duration_minutes": 30})
		if rec.Code != want {
			t.Fatalf("%s: %d %s", station, rec.Code, rec.Body)
		}
		if want == http.StatusCreated {
			var out struct{ Session struct{ ID, Name string } }
			json.Unmarshal(rec.Body.Bytes(), &out)
			if out.Session.Name != "//access.openkaldera.org/stationSessions/"+out.Session.ID {
				t.Fatalf("session name %q", out.Session.Name)
			}
		}
	}
}

func TestReconcileTargets(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	if err := e.svc.Authz.Write(ctx, []authz.Tuple{{User: authz.Platform, Relation: "parent", Object: "access_target:gone"}}, nil); err != nil {
		t.Fatal(err)
	}
	if err := e.svc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	ts, err := e.svc.Authz.Backend().Read(ctx, authz.Filter{User: authz.Platform, Relation: "parent", Object: "access_target:"})
	if err != nil || len(ts) != 1 || ts[0].Object != "access_target:platform-servers" {
		t.Fatalf("%v %v", ts, err)
	}
}
