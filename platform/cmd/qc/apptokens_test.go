package main

import (
	"net/http/httptest"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app reads QC only as IAM approved the app for, even for a platform viewer.
func TestAppTokensAreNarrowed(t *testing.T) {
	acc := testAccess(t)
	authztest.ExternalApps(acc.az, map[string][]string{"soh": {"qc.stations.read"}})
	tok := authztest.AppToken(t, acc.store, "vera@x.test", "soh")
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Authorization", "Bearer "+tok)
	if !acc.may(httptest.NewRecorder(), r, "qc.stations.read", "ST02") {
		t.Error("the app's declared read was refused")
	}
	w := httptest.NewRecorder()
	if acc.may(w, r, "qc.streams.read", "XX_ST01_00_H_H_Z") || w.Code != 403 {
		t.Errorf("an app without qc.streams.read read a stream: %d", w.Code)
	}
}
