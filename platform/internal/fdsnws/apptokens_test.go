package fdsnws

import (
	"encoding/xml"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// A token exchanged for an external app reads stations, precise locations and waveforms only as IAM approved the
// app for.
func TestAppTokensAreNarrowed(t *testing.T) {
	inv := testInventory()
	inv.Networks[0].Stations[0].Restricted = true
	inv.Networks[0].Stations[0].Latitude, inv.Networks[0].Stations[0].Longitude = -7.54321, 100.44567
	srv, _, svc := newService(t, inv)
	authztest.ExternalApps(svc.Access.Authz, map[string][]string{
		"map":     {"fdsnws.stations.read"},
		"precise": {"fdsnws.stations.read", "fdsnws.stations.readPreciseLocation"},
	})
	lat := func(token string) float64 {
		code, body := get(t, srv.URL+"/fdsnws/station/1/query?sta=ST01", token)
		var doc sxRoot
		if code != 200 || xml.Unmarshal(body, &doc) != nil {
			t.Fatalf("%d %s", code, body)
		}
		return doc.Networks[0].Stations[0].Latitude
	}
	if got := lat(authztest.AppToken(t, svc.Auth, "precise@example.org", "precise")); got != -7.54321 {
		t.Errorf("the app's declared precise read: %v", got)
	}
	if got := lat(authztest.AppToken(t, svc.Auth, "precise@example.org", "map")); got != -7.5 {
		t.Errorf("an app without fdsnws.stations.readPreciseLocation saw %v", got)
	}
	if code, _ := get(t, srv.URL+dataselectQuery, "reader-all-000"); code != 200 {
		t.Fatalf("the reader's own token: %d", code)
	}
	if code, _ := get(t, srv.URL+dataselectQuery, authztest.AppToken(t, svc.Auth, "all@example.org", "map")); code == 200 {
		t.Error("an app without fdsnws.streams.read selected waveforms")
	}
}
