package main

import (
	"net/http"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app reads station status and changes desired state only as IAM approved the
// app for, even for an admin.
func TestAppTokensAreNarrowed(t *testing.T) {
	srv, s := testServiceWith(t)
	authztest.ExternalApps(s.authz, map[string][]string{"status": {"device.status.read", "device.desiredState.get"}, "other": {"fdsnws.stations.read"}})
	app := authztest.AppToken(t, s.auth, "op@x.test", "status")
	other := authztest.AppToken(t, s.auth, "op@x.test", "other")
	if code, b := call(t, srv, "GET", "/v1/stations/status", app, ""); code != 200 || !strings.Contains(string(b), `"ST01"`) {
		t.Errorf("the app's declared read: %d %s", code, b)
	}
	if code, b := call(t, srv, "GET", "/v1/stations/status", other, ""); code != 200 || strings.Contains(string(b), `"ST01"`) {
		t.Errorf("an app without device status reads sees stations: %d %s", code, b)
	}
	if code, _ := call(t, srv, "GET", "/v1/stations/ST01/desired-state", other, ""); code != http.StatusForbidden {
		t.Errorf("an app without device.desiredState.get read the desired state: %d", code)
	}
	if code, _ := call(t, srv, "PUT", "/v1/stations/ST01/desired-state", app, `{"sample_interval_ms":500}`); code != http.StatusForbidden {
		t.Errorf("an app without device.desiredState.update changed the desired state: %d", code)
	}
	if code, _ := call(t, srv, "PUT", "/v1/stations/ST01/desired-state", "admin-token-1", `{"sample_interval_ms":500}`); code != 200 {
		t.Errorf("the admin's own token: %d", code)
	}
}
