package main

import (
	"net/http/httptest"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app reads observations and media only as IAM approved the app for.
func TestAppTokensAreNarrowed(t *testing.T) {
	a := testAPI(t)
	authztest.ExternalApps(a.authz, map[string][]string{"tilt": {"dataapi.observations.read"}})
	tilt := authztest.AppToken(t, a.auth, "v@example.org", "tilt")
	check := func(token string, streams bool) int {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		ok := false
		if streams {
			ok = a.canReadStreams(w, r, "FDSN:XX_ST01_CM_Y_I_V")
		} else {
			ok = a.canReadStation(w, r, "ST01")
		}
		if ok {
			return 200
		}
		return w.Code
	}
	if c := check(tilt, false); c != 200 {
		t.Errorf("the app's declared read: %d", c)
	}
	if c := check(tilt, true); c != 403 {
		t.Errorf("an app without dataapi.segments.read read media: %d", c)
	}
	if c := check("viewer-st01-001", true); c != 200 {
		t.Errorf("the viewer's own token: %d", c)
	}
}
