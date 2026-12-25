package fleet

import (
	"net/http"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app reads and changes releases only as IAM approved the app for, even for an
// admin.
func TestAppTokensAreNarrowed(t *testing.T) {
	fx := newFixture(t, fiveStations())
	fx.mustUpload("0.2.0", "linux-arm64")
	authztest.ExternalApps(fx.az, map[string][]string{"releases": {"fleet.releases.list"}})
	app := authztest.AppToken(t, fx.svc.Auth, "operator", "releases")
	other := authztest.AppToken(t, fx.svc.Auth, "operator", "unregistered")
	if code, _, _ := fx.do("GET", "/v1/releases", app, nil, nil); code != http.StatusOK {
		t.Errorf("the app's declared read: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/releases", other, nil, nil); code != http.StatusForbidden {
		t.Errorf("an unregistered app listed releases: %d", code)
	}
	if code, _, _ := fx.do("GET", "/v1/releases/standard/0.2.0/linux-arm64", app, nil, nil); code != http.StatusForbidden {
		t.Errorf("an app without fleet.releases.download downloaded: %d", code)
	}
	if code, _, _ := fx.do("DELETE", "/v1/releases/standard/0.2.0/linux-arm64", app, nil, nil); code != http.StatusForbidden {
		t.Errorf("an app without fleet.releases.delete deleted a release: %d", code)
	}
	if code, _, _ := fx.do("DELETE", "/v1/releases/standard/0.2.0/linux-arm64", adminTok, nil, nil); code != http.StatusNoContent {
		t.Errorf("the operator's own token: %d", code)
	}
}
