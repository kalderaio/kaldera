package health

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestGatewaysAndCanariesComeFromTheRegistry(t *testing.T) {
	up := true
	reg := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !up || r.URL.Path != "/v1/network" {
			http.Error(w, "down", http.StatusServiceUnavailable)
			return
		}
		w.Write([]byte(`{"sites":[],"links":[],"gateways":[
			{"id":"gw-b","display_name":"B","sources":[]},
			{"id":"gw-a","display_name":"A","canary_sid":"FDSN:XX_GWA__L_Y_C","sources":[]}]}`))
	}))
	defer reg.Close()
	fleet := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"gateways":[{"id":"gw-a","online":true,"status":{"streams":[{"sid":"FDSN:XX_GWA__L_Y_C","last_end":"2026-12-06T00:00:00Z"}]}}]}`))
	}))
	defer fleet.Close()
	c := &Collector{HTTP: http.DefaultClient, Wiring: Wiring{RegistryURL: reg.URL, FleetURL: fleet.URL}}
	t0 := time.Date(2026, 12, 6, 0, 0, 1, 0, time.UTC)
	check := func(s Snapshot) {
		t.Helper()
		if len(s.Gateways) != 2 || s.Gateways[0].ID != "gw-a" || s.Gateways[0].CanarySID != "FDSN:XX_GWA__L_Y_C" ||
			!s.Gateways[0].Reachable || s.Gateways[1].ID != "gw-b" || s.Gateways[1].CanarySID != "" || s.Gateways[1].Reachable {
			t.Fatalf("gateways %+v", s.Gateways)
		}
	}
	check(c.Collect(context.Background(), t0))
	up = false
	check(c.Collect(context.Background(), t0.Add(time.Minute)))
}
