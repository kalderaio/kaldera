package access

import (
	"net/http"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app sees only the targets IAM approved the app to list, and never gets a
// certificate, even for an admin.
func TestAppTokensAreNarrowed(t *testing.T) {
	e := newEnv(t)
	authztest.ExternalApps(e.svc.Authz, map[string][]string{"targets": {"access.targets.list"}, "other": {"fdsnws.stations.read"}})
	app := authztest.AppToken(t, e.svc.Auth, "ops@example.org", "targets")
	other := authztest.AppToken(t, e.svc.Auth, "ops@example.org", "other")
	if rec := e.call("GET", "/v1/access/targets", app, nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), DefaultTarget) {
		t.Errorf("the app's declared read: %d %s", rec.Code, rec.Body)
	}
	if rec := e.call("GET", "/v1/access/targets", other, nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"targets":[]`) {
		t.Errorf("an app without access.targets.list: %d %s", rec.Code, rec.Body)
	}
	_, line := edKey(t)
	rec := e.call("POST", "/v1/access/ssh-certificates", app, map[string]any{"target": DefaultTarget, "public_key": line, "reason": reason, "duration_minutes": 30})
	if rec.Code != http.StatusForbidden || len(e.bao.signed) != 0 {
		t.Errorf("an app token got a certificate: %d %s", rec.Code, rec.Body)
	}
}
