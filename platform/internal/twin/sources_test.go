package twin

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// fakeService answers one path with a canned body, and checks the twin's token.
func fakeService(t *testing.T, routes map[string]string) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer svc-twin" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		body, ok := routes[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

// Each source is read in the shape its service answers (as captured from the running services).
func TestHTTPSources(t *testing.T) {
	ctx := context.Background()
	tokenFile := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tokenFile, []byte("svc-twin\n"), 0o600)
	h := &HTTPSources{TokenFile: tokenFile,
		Registry: fakeService(t, map[string]string{
			"/v1/network": `{"volcanoes":[{"id":"volcano1"}],"sites":[{"id":"site-st01","kind":"station","code":"ST01","display_name":"Summit west","placement":{"kind":"geo","lon":100.4,"lat":-7.5}}],"links":[]}`,
			"/v1/changes": `{"events":[{"id":"evt-1","at":"2026-12-04T18:18:46Z","actor":"ana","object_type":"asset","object_id":"ast-cam","kind":"maintenance","summary":"housing check","site_id":"site-pos-alpha"}]}`,
		}),
		Device: fakeService(t, map[string]string{
			"/v1/gateways":        `{"gateways":[{"id":"gw-dev-a","name":"//device.openkaldera.org/gateways/gw-dev-a","online":true,"status":{"streams":[{"sid":"FDSN:XX_ST01_00_H_H_Z","records":60}],"links":[{"link_id":"link-alpha","up":true,"rtt_ms":18.6,"loss":0}]}}]}`,
			"/v1/stations/status": `{"stations":[{"station_id":"ST01","status":"online","agent_version":"0.1.0","desired_version":8,"channels":[{"id":"tilt-x","unit":"urad"}],"sample_interval_ms":1000}]}`,
		}),
		QCURL: fakeService(t, map[string]string{
			"/v1/qc/streams": `{"streams":[{"sid":"FDSN:XX_ST01_00_H_H_Z","latency_p95":2.5,"flags":[{"kind":"latency","severity":"warning"}]}],"soh":[{"station":"XX_ST01","battery_v":12.46,"mass_position_pct":{"E":2.1,"Z":-4},"flags":[]}],"limits":{"battery_fault_v":11.5,"battery_warning_v":12,"mass_position_warning_pct":50}}`,
			"/v1/qc/soh":     "{\"station\":\"XX_ST01\",\"at\":\"2026-12-04T15:50:26Z\",\"battery_v\":12.59,\"mass_pos\":{\"E\":2.1}}\n{\"station\":\"XX_ST01\",\"at\":\"2026-12-04T15:50:36Z\",\"battery_v\":null,\"mass_pos\":{}}\n",
		}),
		Health: fakeService(t, map[string]string{
			"/v1/incidents/history": `{"incidents":[{"key":"k1","opened_at":"2026-12-04T10:00:00Z","resolved_at":"2026-12-04T11:00:00Z","reason":"gateway offline","root":{"kind":"gateway","id":"gw-dev-b","layer":"connectivity"}}]}`,
		}),
		Planner: fakeService(t, map[string]string{
			"/v1/maintenance": `{"schedules":[{"id":"ms-1","name":"//planner.openkaldera.org/maintenance/ms-1","station":"ST01","title":"Power system check","log":[{"id":"ml-1","day":"2026-11-14","by":"fajar","at":"2026-11-14T07:00:00Z","notes":""}]}]}`,
			"/v1/tasks":       `{"tasks":[{"id":"t-1","title":"Replace battery","status":"done","stations":["ST01"],"activity":[{"id":"a-1","at":"2026-11-01T02:00:00Z","by":"admin","kind":"created","from":"","to":""}]}]}`,
		}),
		EventsURL: fakeService(t, map[string]string{
			"/v1/events": `{"events":[{"id":"e1","time":"2026-12-05T11:30:16.27Z","magnitude":null,"picks":[{"sid":"FDSN:XX_ST01_00_H_H_Z","phase":"P"}],"origin":{"latitude":-7.53,"longitude":100.44}}]}`,
		}),
	}
	doc, err := h.Network(ctx)
	if err != nil || len(doc.Sites) != 1 || doc.Sites[0].Code != "ST01" {
		t.Fatalf("network %v %+v", err, doc)
	}
	if ch, err := h.RegistryChanges(ctx, time.Now().Add(-time.Hour)); err != nil || len(ch) != 1 || ch[0].SiteID != "site-pos-alpha" {
		t.Errorf("registry changes %v %+v", err, ch)
	}
	if gws, err := h.Gateways(ctx); err != nil || len(gws) != 1 || len(gws[0].Status.Links) != 1 || *gws[0].Status.Links[0].RTTMs != 18.6 {
		t.Errorf("gateways %v %+v", err, gws)
	}
	if st, err := h.Stations(ctx); err != nil || st[0].DesiredVersion != 8 || st[0].Channels[0].ID != "tilt-x" {
		t.Errorf("stations %v %+v", err, st)
	}
	if q, err := h.QC(ctx); err != nil || q.Limits.BatteryWarningV != 12 || *q.SOH[0].BatteryV != 12.46 || *q.Streams[0].LatencyP95 != 2.5 {
		t.Errorf("qc %v %+v", err, q)
	}
	if r, err := h.SOH(ctx, "XX_ST01", time.Now().Add(-time.Hour), time.Now()); err != nil || len(r) != 2 || *r[0].BatteryV != 12.59 || r[1].BatteryV != nil {
		t.Errorf("soh %v %+v", err, r)
	}
	if inc, err := h.Incidents(ctx); err != nil || inc[0].Root.ID != "gw-dev-b" || inc[0].Resolved == nil {
		t.Errorf("incidents %v %+v", err, inc)
	}
	if m, err := h.Maintenance(ctx); err != nil || m[0].Log[0].At == nil {
		t.Errorf("maintenance %v %+v", err, m)
	}
	if ts, err := h.Tasks(ctx); err != nil || ts[0].Activity[0].Kind != "created" {
		t.Errorf("tasks %v %+v", err, ts)
	}
	if evs, err := h.Events(ctx, "main", "volcano1", time.Now().Add(-time.Hour), time.Now()); err != nil || len(eventInputs(evs)) != 1 || eventInputs(evs)[0].Picked[0] != "ST01" {
		t.Errorf("events %v %+v", err, evs)
	}

	h.TokenFile = ""
	h.Token = "wrong"
	if _, err := h.Network(ctx); err == nil {
		t.Error("a refused request must be an error")
	}
	if _, err := (&HTTPSources{}).Incidents(ctx); !errors.Is(err, ErrNoSource) {
		t.Errorf("an unconfigured source: %v", err)
	}
}
