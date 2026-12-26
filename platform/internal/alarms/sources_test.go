package alarms

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func serve(t *testing.T, routes map[string]string) string {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer svc-token" {
			w.WriteHeader(401)
			return
		}
		body, ok := routes[r.URL.RequestURI()]
		if !ok {
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func TestCollectorsReadTheOwningServices(t *testing.T) {
	c := &Client{Token: "svc-token"}
	url := serve(t, map[string]string{
		"/v1/health": `{"open":[{"key":"station/XX.ST02","root":{"id":"XX.ST02","kind":"station","layer":"field-infrastructure"},"reason":"every stream stopped","evidence":["check power"],"impacted":[{},{}]},
			{"key":"consumer-group/archive","root":{"id":"archive","kind":"consumer-group","layer":"streams"},"reason":"lag 120000 messages","impacted":[]},
			{"key":"backup/waveforms","root":{"id":"waveforms","kind":"backup","layer":"data-services"},"reason":"the last run failed","impacted":[]},
			{"key":"service/ingest","root":{"id":"ingest","kind":"service","layer":"data-services"},"reason":"down","impacted":[],"resolved_at":"2026-11-20T08:00:00Z"}]}`,
		"/v1/alarms":    `{"alarms":[{"name":"//lahar.openkaldera.org/alarms/gamma","river_id":"gamma","state":"flow","reasons":[{"kind":"flow","level":"flow"}]},{"river_id":"pi","state":"normal","reasons":[]}]}`,
		"/v1/volcanoes": `{"volcanoes":[{"volcano":"volcano1","colour_code":"orange","due":{"state":"overdue","due_at":"2026-11-20T05:00:00Z","reason":"interval"}},{"volcano":"x","due":{"state":"soon"}}]}`,
		"/v1/predictions": `{"predictions":[{"id":"pr-1","name":"//twin.openkaldera.org/predictions/pr-1","station":"ST04","kind":"battery","severity":"critical","state":"open","crosses_at":"2026-12-01T00:00:00Z","confidence":0.9},
			{"id":"pr-2","station":"ST05","kind":"storage","severity":"warning","state":"dismissed"}]}`,
		"/v1/alerts?state=firing": `{"alerts":[{"id":"a1","volcano":"volcano1","display_name":"VT swarm","severity":"critical","measure":"count","window_s":3600,"threshold":20,"value":25}]}`,
	})
	ctx := context.Background()
	h, err := HealthCollector(c, url).Fetch(ctx)
	if err != nil || len(h) != 3 || h[2].Severity != "medium" || h[0].Key != "health:station/XX.ST02" || h[0].Severity != "medium" || h[0].Subject.Kind != "station" ||
		h[0].Detail != "every stream stopped: check power (2 impacted)" || h[1].Subject.Kind != "consumer-group" {
		t.Fatalf("health: %+v %v", h, err)
	}
	l, err := LaharCollector(c, url).Fetch(ctx)
	if err != nil || len(l) != 1 || l[0].Severity != "critical" || l[0].Subject != (Subject{"river", "gamma", "gamma"}) {
		t.Fatalf("lahar: %+v %v", l, err)
	}
	a, err := AviationCollector(c, url).Fetch(ctx)
	if err != nil || len(a) != 1 || a[0].Key != "aviation:overdue:volcano1" || a[0].Severity != "high" {
		t.Fatalf("aviation: %+v %v", a, err)
	}
	tw, err := TwinCollector(c, url).Fetch(ctx)
	if err != nil || len(tw) != 1 || tw[0].Severity != "medium" || tw[0].Subject.ID != "ST04" {
		t.Fatalf("twin: %+v %v", tw, err)
	}
	ev, err := EventsCollector(c, url).Fetch(ctx)
	if err != nil || len(ev) != 1 || ev[0].Severity != "critical" {
		t.Fatalf("events: %+v %v", ev, err)
	}
	if _, err := HealthCollector(&Client{Token: "wrong"}, url).Fetch(ctx); err == nil {
		t.Fatal("a refused poll is an error")
	}
}

func TestHTTPPagerUsesBroadcastPages(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/pages" || r.Header.Get("Authorization") != "Bearer svc-token" {
			w.WriteHeader(404)
			return
		}
		json.NewDecoder(r.Body).Decode(&got)
		if got["emails"].([]any)[0] == "nobody@example.org" {
			w.WriteHeader(409)
			io.WriteString(w, `{"error":"nobody","code":"broadcast.no_matching_contact"}`)
			return
		}
		w.WriteHeader(201)
		io.WriteString(w, `{"id":"pg-1","page":{"unmatched":[]}}`)
	}))
	defer srv.Close()
	p := &HTTPPager{URL: srv.URL, Token: "svc-token"}
	res, err := p.Page(context.Background(), PageRequest{Title: "t", Text: "x", Emails: []string{"a@example.org"}, Channels: []string{"email"}, Ref: "r"})
	if err != nil || res.BroadcastID != "pg-1" || got["ref"] != "r" {
		t.Fatalf("page: %+v %v %v", res, err, got)
	}
	if _, err := p.Page(context.Background(), PageRequest{Emails: []string{"nobody@example.org"}}); err != errNoContact {
		t.Fatalf("no contact: %v", err)
	}
}

func TestGasCollector(t *testing.T) {
	url := serve(t, map[string]string{
		"/v1/alarms": `{"alarms":[{"name":"//gas.openkaldera.org/alarms/volcano1.so2_flux","id":"volcano1.so2_flux","volcano_id":"volcano1","kind":"so2_flux","level":"warning","detail":"median SO2 flux 3200 t/d"},
			{"id":"volcano1.co2_so2","volcano_id":"volcano1","kind":"co2_so2","level":"watch","detail":"jump"}],"history":[]}`,
	})
	g, err := GasCollector(&Client{Token: "svc-token"}, url).Fetch(context.Background())
	if err != nil || len(g) != 2 || g[0].Key != "gas:volcano1.so2_flux" || g[0].Severity != "high" || g[1].Severity != "medium" ||
		g[0].Title != "Gas warning: SO2 flux at volcano1" || g[0].Subject != (Subject{"volcano", "volcano1", "volcano1"}) {
		t.Fatalf("gas: %+v %v", g, err)
	}
}

func TestSimilarityCollector(t *testing.T) {
	url := serve(t, map[string]string{
		"/v1/alarms": `{"alarms":[{"name":"//similarity.openkaldera.org/alarms/volcano1.fam-1","id":"volcano1.fam-1","volcano_id":"volcano1","family_id":"fam-1","kind":"rate_jump","level":"warning","detail":"9 events in 6 h"}]}`,
	})
	g, err := SimilarityCollector(&Client{Token: "svc-token"}, url).Fetch(context.Background())
	if err != nil || len(g) != 1 || g[0].Key != "similarity:volcano1.fam-1" || g[0].Severity != "medium" ||
		g[0].Title != "Repeating events: family fam-1 at volcano1" || g[0].Subject != (Subject{"volcano", "volcano1", "volcano1"}) {
		t.Fatalf("similarity: %+v %v", g, err)
	}
}

func TestASLCollector(t *testing.T) {
	url := serve(t, map[string]string{
		"/v1/alarms": `{"alarms":[{"name":"//asl.openkaldera.org/alarms/volcano1.dr_high","id":"volcano1.dr_high","volcano_id":"volcano1","kind":"dr_high","level":"warning","detail":"surface-wave reduced displacement 12.0 cm²"}]}`,
	})
	g, err := ASLCollector(&Client{Token: "svc-token"}, url).Fetch(context.Background())
	if err != nil || len(g) != 1 || g[0].Key != "asl:volcano1.dr_high" || g[0].Severity != "high" ||
		g[0].Title != "High reduced displacement at volcano1" || g[0].Subject != (Subject{"volcano", "volcano1", "volcano1"}) {
		t.Fatalf("asl: %+v %v", g, err)
	}
}

func TestThermalCollector(t *testing.T) {
	url := serve(t, map[string]string{
		"/v1/alarms": `{"alarms":[{"name":"//thermal.openkaldera.org/alarms/volcano1.FDSN:XX_ST01_CM_Y_I_T.dome.threshold","id":"volcano1.FDSN:XX_ST01_CM_Y_I_T.dome.threshold","volcano_id":"volcano1","kind":"roi_threshold","level":"warning","camera":"FDSN:XX_ST01_CM_Y_I_T","detail":"dome p95 660 °C"},
			{"id":"volcano1.hotspot","volcano_id":"volcano1","kind":"hotspot","level":"watch","camera":null,"detail":"2 hotspots"},
			{"id":"x","volcano_id":"volcano1","kind":"hotspot","level":"info"}],"history":[]}`,
	})
	g, err := ThermalCollector(&Client{Token: "svc-token"}, url).Fetch(context.Background())
	if err != nil || len(g) != 2 || g[0].Key != "thermal:volcano1.FDSN:XX_ST01_CM_Y_I_T.dome.threshold" || g[0].Severity != "high" ||
		g[0].Title != "Thermal ROI over threshold at volcano1" || g[0].Subject != (Subject{"stream", "FDSN:XX_ST01_CM_Y_I_T", "FDSN:XX_ST01_CM_Y_I_T"}) ||
		g[1].Severity != "medium" || g[1].Subject != (Subject{"volcano", "volcano1", "volcano1"}) {
		t.Fatalf("thermal: %+v %v", g, err)
	}
}

func TestInfrasoundCollector(t *testing.T) {
	url := serve(t, map[string]string{
		"/v1/alarms": `{"alarms":[{"name":"//infrasound.openkaldera.org/alarms/volcano1.explosion","id":"volcano1.explosion","volcano_id":"volcano1","kind":"explosion","level":"warning","value":62,"count":2,"detail":"2 explosions in 30 min, largest 62 Pa at 1 km on array IS-A"},
			{"id":"other.explosion","volcano_id":"other","kind":"explosion","level":"watch","detail":"1 explosion"},{"id":"x","volcano_id":"x","level":"odd"}]}`,
	})
	g, err := InfrasoundCollector(&Client{Token: "svc-token"}, url).Fetch(context.Background())
	if err != nil || len(g) != 2 || g[0].Key != "infrasound:volcano1.explosion" || g[0].Severity != "high" || g[1].Severity != "medium" ||
		g[0].Title != "Explosion warning at volcano1" || g[0].SourceRef != "//infrasound.openkaldera.org/alarms/volcano1.explosion" ||
		g[0].Subject != (Subject{"volcano", "volcano1", "volcano1"}) {
		t.Fatalf("infrasound: %+v %v", g, err)
	}
}
