package health

import (
	"strings"
	"testing"
	"time"
)

var now = time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)

const topo = `{"sites":[
 {"id":"office","display_name":"Kantor","roles":["operations-centre","data-centre"]},
 {"id":"alpha","display_name":"Pos Alpha","roles":["staffed-post","telemetry-hub"]},
 {"id":"echo","display_name":"Pos Echo","roles":["staffed-post","telemetry-hub"]},
 {"id":"s1","network_code":"XX","code":"ST01","roles":["instrument-host"]},
 {"id":"s2","network_code":"XX","code":"ST02","roles":["instrument-host"]},
 {"id":"s3","network_code":"XX","code":"ST03","roles":["instrument-host"]}],
 "links":[{"from_site_id":"s1","to_site_id":"alpha"},{"from_site_id":"s2","to_site_id":"alpha"},
  {"from_site_id":"s3","to_site_id":"echo"},{"from_site_id":"alpha","to_site_id":"office"},{"from_site_id":"echo","to_site_id":"office"}]}`

var stations = []string{"ST01", "ST02", "ST03"}

// healthy builds a snapshot where every hop is fresh; scenarios then break one thing.
func healthy(t *testing.T) Snapshot {
	t.Helper()
	tp, err := TopologyFromRegistry([]byte(topo))
	if err != nil {
		t.Fatal(err)
	}
	s := Snapshot{Now: now, StaleAfter: time.Minute, Topology: tp,
		Services:  map[string]bool{"ingest": true, "wavearchive": true, "fdsnws": true, "seedlink": true},
		IngestEnd: map[string]time.Time{}, ArchiveEnd: map[string]time.Time{}}
	fresh := now.Add(-5 * time.Second)
	gw := func(id string) GatewayState {
		g := GatewayState{ID: id, Reachable: true, LastEnd: map[string]time.Time{}, CanarySID: "FDSN:XX_GW" + id + "__L_Y_C",
			Conditions: []Condition{{Type: "ScreamConnected", Status: true}, {Type: "PlatformReachable", Status: true}}}
		g.LastEnd[g.CanarySID] = fresh
		return g
	}
	s.Gateways = []GatewayState{gw("A"), gw("B")}
	for _, st := range stations {
		for _, c := range []string{"Z", "N"} {
			sid := "FDSN:XX_" + st + "_00_H_H_" + c
			s.Streams = append(s.Streams, Stream{SID: sid, Network: "XX", Station: st, Interval: time.Second})
			for i := range s.Gateways {
				s.Gateways[i].LastEnd[sid] = fresh
			}
			s.IngestEnd[sid], s.ArchiveEnd[sid] = fresh, fresh
		}
		out := "FDSN:XX_" + st + "_RS_U_X_Z"
		s.ArchiveEnd[out] = now.Add(-2 * time.Minute)
		s.Apps = append(s.Apps, App{Name: "rsam", Outputs: []string{out}, Freshness: 4 * time.Minute,
			InputsFor: map[string][]string{out: {"FDSN:XX_" + st + "_00_H_H_Z"}}})
	}
	return s
}

func stale(s *Snapshot, sid string, hops ...string) {
	old := now.Add(-time.Hour)
	for _, h := range hops {
		switch h {
		case "gateway":
			for i := range s.Gateways {
				s.Gateways[i].LastEnd[sid] = old
			}
		case "ingest":
			s.IngestEnd[sid] = old
		case "archive":
			s.ArchiveEnd[sid] = old
		}
	}
}

func one(t *testing.T, r Report, kind, id, layer string) Incident {
	t.Helper()
	if len(r.Incidents) != 1 {
		var got []string
		for _, in := range r.Incidents {
			got = append(got, in.Root.Kind+"/"+in.Root.ID+": "+in.Reason)
		}
		t.Fatalf("want one incident %s/%s, got %d:\n  %s", kind, id, len(r.Incidents), strings.Join(got, "\n  "))
	}
	in := r.Incidents[0]
	if in.Root.Kind != kind || in.Root.ID != id || in.Root.Layer != layer {
		t.Fatalf("root %+v, want %s/%s in %s", in.Root, kind, id, layer)
	}
	return in
}

func TestHealthy(t *testing.T) {
	if r := Evaluate(healthy(t)); !r.Healthy {
		t.Fatalf("incidents on a healthy platform: %+v", r.Incidents)
	}
}

func TestArchiverStopped(t *testing.T) {
	s := healthy(t)
	for _, st := range s.Streams {
		stale(&s, st.SID, "archive")
	}
	in := one(t, Evaluate(s), "service", "wavearchive", LayerDataServices)
	if len(in.Impacted) < len(s.Streams) {
		t.Fatalf("impacted %d, want every stream", len(in.Impacted))
	}
}

func TestIngestDown(t *testing.T) {
	s := healthy(t)
	s.Services["ingest"] = false
	for _, st := range s.Streams {
		stale(&s, st.SID, "ingest", "archive")
	}
	in := one(t, Evaluate(s), "service", "ingest", LayerDataServices)
	if len(in.Impacted) != len(s.Streams) {
		t.Fatalf("impacted %d", len(in.Impacted))
	}
}

func TestScreamDown(t *testing.T) {
	s := healthy(t)
	for i := range s.Gateways {
		s.Gateways[i].Conditions[0] = Condition{Type: "ScreamConnected", Status: false, Reason: "ConnectFailed"}
	}
	for _, st := range s.Streams {
		stale(&s, st.SID, "gateway", "ingest", "archive")
	}
	one(t, Evaluate(s), "acquisition-server", "scream", LayerAcquisition)
}

func TestSeedLinkServerDown(t *testing.T) {
	s := healthy(t)
	s.Gateways[0].Conditions = append(s.Gateways[0].Conditions, Condition{Type: "SeedLinkConnected", Status: false,
		Reason: "ConnectFailed", Cause: "acquisitionServers/10.0.0.9:18000"})
	one(t, Evaluate(s), "acquisition-server", "10.0.0.9:18000", LayerAcquisition)
}

func TestOneGatewayDownOtherCovers(t *testing.T) {
	s := healthy(t)
	s.Gateways[0].Reachable = false
	in := one(t, Evaluate(s), "gateway", "A", LayerAcquisition)
	if len(in.Impacted) != 0 {
		t.Fatalf("redundant gateway must not impact streams: %+v", in.Impacted)
	}
}

func TestOneStationSilent(t *testing.T) {
	s := healthy(t)
	for _, st := range s.Streams {
		if st.Station == "ST03" {
			stale(&s, st.SID, "gateway", "ingest", "archive")
		}
	}
	in := one(t, Evaluate(s), "station", "XX.ST03", LayerField)
	if !strings.Contains(in.Reason, "every stream") {
		t.Fatalf("reason %q", in.Reason)
	}
}

func TestOneChannelSilent(t *testing.T) {
	s := healthy(t)
	stale(&s, "FDSN:XX_ST01_00_H_H_N", "gateway", "ingest", "archive")
	in := one(t, Evaluate(s), "station", "XX.ST01", LayerField)
	if !strings.Contains(in.Reason, "some channels") {
		t.Fatalf("reason %q", in.Reason)
	}
}

func TestPostDown(t *testing.T) {
	s := healthy(t)
	for _, st := range s.Streams {
		if st.Station == "ST01" || st.Station == "ST02" {
			stale(&s, st.SID, "gateway", "ingest", "archive")
		}
	}
	r := Evaluate(s)
	in := one(t, r, "post", "alpha", LayerConnectivity)
	if !strings.Contains(strings.Join(in.Evidence, " "), "Pos Alpha") {
		t.Fatalf("evidence %v", in.Evidence)
	}
	// RSAM for ST01 and ST02 is still within freshness here, so only the stations and streams are impacted.
	if len(in.Impacted) != 2+4 {
		t.Fatalf("impacted %d: %+v", len(in.Impacted), in.Impacted)
	}
}

func TestAppFreshnessIsExact(t *testing.T) {
	s := healthy(t)
	s.ArchiveEnd["FDSN:XX_ST02_RS_U_X_Z"] = now.Add(-5 * time.Minute) // freshness is 4 minutes
	one(t, Evaluate(s), "application", "rsam", LayerApplications)
}

func TestAppStaleOwnFault(t *testing.T) {
	s := healthy(t)
	s.ArchiveEnd["FDSN:XX_ST02_RS_U_X_Z"] = now.Add(-time.Hour)
	one(t, Evaluate(s), "application", "rsam", LayerApplications)
}

func TestAppImpactedByInput(t *testing.T) {
	s := healthy(t)
	for _, st := range s.Streams {
		if st.Station == "ST03" {
			stale(&s, st.SID, "gateway", "ingest", "archive")
		}
	}
	s.ArchiveEnd["FDSN:XX_ST03_RS_U_X_Z"] = now.Add(-time.Hour)
	in := one(t, Evaluate(s), "station", "XX.ST03", LayerField)
	found := false
	for _, x := range in.Impacted {
		if x.Kind == "application" {
			found = true
		}
	}
	if !found {
		t.Fatal("RSAM must be impacted by the station, not reported on its own")
	}
}

func TestHopsView(t *testing.T) {
	s := healthy(t)
	stale(&s, "FDSN:XX_ST01_00_H_H_Z", "archive")
	r := Evaluate(s)
	for _, h := range r.Streams {
		if h.SID == "FDSN:XX_ST01_00_H_H_Z" && (h.StopsAt != "archive" || h.RootCause != "service/wavearchive") {
			t.Fatalf("hops %+v", h)
		}
	}
}

// QC faults on flowing streams become field-layer incidents on the channel or the station; warnings and info stay
// on the stream's quality list; a stopped stream keeps its own root cause and gets no QC incident.
func TestQualityFindings(t *testing.T) {
	s := healthy(t)
	since := now.Add(-20 * time.Minute)
	s.QC = []QCFinding{
		{SID: "FDSN:XX_ST01_00_H_H_Z", Kind: "flatline", Severity: "fault", Since: since, Detail: "every sample is 0"},
		{SID: "FDSN:XX_ST02_00_H_H_Z", Kind: "gps-unlocked", Severity: "fault", Since: since, Detail: "GPS: no fix"},
		{SID: "FDSN:XX_ST02_00_H_H_N", Kind: "gps-unlocked", Severity: "fault", Since: since, Detail: "GPS: no fix"},
		{SID: "FDSN:XX_ST03_00_H_H_N", Kind: "noise-high", Severity: "info", Since: since, Detail: "8x baseline"},
		{SID: "FDSN:XX_ST03_00_H_H_Z", Kind: "dead", Severity: "fault", Since: since, Detail: "RMS low"},
	}
	stale(&s, "FDSN:XX_ST03_00_H_H_Z", "gateway", "ingest", "archive")
	r := Evaluate(s)
	byRoot := map[string]Incident{}
	for _, in := range r.Incidents {
		byRoot[in.Root.Kind+"/"+in.Root.ID] = in
	}
	flat, ok := byRoot["channel/FDSN:XX_ST01_00_H_H_Z"]
	if !ok || flat.Root.Layer != LayerField || !strings.Contains(flat.Reason, "constant") {
		t.Fatalf("flatline incident: %+v", r.Incidents)
	}
	gps, ok := byRoot["station/XX.ST02"]
	if !ok || len(gps.Impacted) != 2 || !strings.Contains(gps.Reason, "GPS") {
		t.Fatalf("one GPS incident for the station with both streams impacted: %+v", gps)
	}
	if _, ok := byRoot["channel/FDSN:XX_ST03_00_H_H_Z"]; ok {
		t.Fatal("a stopped stream got a QC incident on top of its root cause")
	}
	for _, h := range r.Streams {
		if h.SID == "FDSN:XX_ST03_00_H_H_N" && (len(h.Quality) != 1 || h.RootCause != "") {
			t.Fatalf("info finding: %+v", h)
		}
	}
}

const linkTopo = `{"sites":[
 {"id":"office","display_name":"Kantor","roles":["operations-centre","data-centre"]},
 {"id":"alpha","display_name":"Pos Alpha","roles":["staffed-post","telemetry-hub"]},
 {"id":"echo","display_name":"Pos Echo","roles":["staffed-post","telemetry-hub"]},
 {"id":"s1","network_code":"XX","code":"ST01","roles":["instrument-host"]},
 {"id":"s2","network_code":"XX","code":"ST02","roles":["instrument-host"]},
 {"id":"s3","network_code":"XX","code":"ST03","roles":["instrument-host"]}],
 "links":[{"id":"l1","from_site_id":"s1","to_site_id":"alpha"},{"id":"l2","from_site_id":"s2","to_site_id":"alpha"},
  {"id":"l3","from_site_id":"s3","to_site_id":"echo"},{"id":"lb","from_site_id":"alpha","to_site_id":"office"},
  {"id":"ls","from_site_id":"echo","to_site_id":"office"}]}`

func TestLinkProbes(t *testing.T) {
	s := healthy(t)
	tp, err := TopologyFromRegistry([]byte(linkTopo))
	if err != nil {
		t.Fatal(err)
	}
	s.Topology = tp
	if got := tp.StationsVia("lb"); len(got) != 2 || got[0] != "XX.ST01" {
		t.Fatalf("stations via lb: %v", got)
	}
	// The Alpha uplink fails, so nothing beyond it answers: l1 fails too. ST03's radio fails its probe while ST03's
	// data still arrives.
	since := now.Add(-10 * time.Minute)
	s.Links = map[string]LinkProbe{
		"lb": {Up: false, Since: since, Loss: 1, LastError: "i/o timeout"},
		"l1": {Up: false, Since: since, Loss: 1},
		"l2": {Up: true}, "ls": {Up: true},
		"l3": {Up: false, Since: since, Loss: 0.9},
	}
	for _, st := range []string{"ST01", "ST02"} {
		for _, c := range []string{"Z", "N"} {
			stale(&s, "FDSN:XX_"+st+"_00_H_H_"+c, "gateway", "ingest", "archive")
		}
	}
	r := Evaluate(s)
	var lb, l3 *Incident
	for i, in := range r.Incidents {
		switch in.Root.Kind + "/" + in.Root.ID {
		case "link/lb":
			lb = &r.Incidents[i]
		case "link/l3":
			l3 = &r.Incidents[i]
		case "link/l1", "post/alpha", "station/XX.ST01", "station/XX.ST02":
			t.Fatalf("%s should be explained by the Alpha uplink: %+v", in.Root.ID, r.Incidents)
		}
	}
	if lb == nil || lb.Root.Layer != LayerConnectivity || !strings.Contains(strings.Join(lb.Evidence, " "), "Pos Alpha – Kantor") {
		t.Fatalf("uplink incident: %+v", r.Incidents)
	}
	impacted := map[string]bool{}
	for _, x := range lb.Impacted {
		impacted[x.Kind+"/"+x.ID] = true
	}
	if !impacted["link/l1"] || !impacted["station/XX.ST01"] || !impacted["station/XX.ST02"] || !impacted["stream/FDSN:XX_ST02_00_H_H_Z"] {
		t.Fatalf("impacted: %v", impacted)
	}
	if l3 == nil || len(l3.Impacted) != 0 || !strings.Contains(l3.Reason, "still arrives") {
		t.Fatalf("probe failing while data flows: %+v", l3)
	}
	for _, h := range r.Streams {
		if strings.Contains(h.SID, "ST01") && h.RootCause != "link/lb" {
			t.Fatalf("stream root: %+v", h)
		}
	}
}

// A critically low battery on a delivering station is a field incident on the station; on a station that has already
// gone silent, it becomes evidence on the existing station incident.
func TestStateOfHealth(t *testing.T) {
	s := healthy(t)
	since := now.Add(-30 * time.Minute)
	s.QC = []QCFinding{
		{Station: "XX_ST01", Kind: "battery-low", Severity: "fault", Since: since, Detail: "11.2 V, below 11.5 V"},
		{Station: "XX_ST03", Kind: "battery-low", Severity: "fault", Since: since, Detail: "10.9 V, below 11.5 V"},
		{Station: "XX_ST02", Kind: "battery-low", Severity: "warning", Since: since, Detail: "11.9 V"},
	}
	for _, c := range []string{"Z", "N"} {
		stale(&s, "FDSN:XX_ST03_00_H_H_"+c, "gateway", "ingest", "archive")
	}
	r := Evaluate(s)
	byRoot := map[string]Incident{}
	for _, in := range r.Incidents {
		byRoot[in.Root.Kind+"/"+in.Root.ID] = in
	}
	st01, ok := byRoot["station/XX.ST01"]
	if !ok || !strings.Contains(st01.Reason, "battery") || len(st01.Impacted) != 2 {
		t.Fatalf("ST01 battery: %+v", r.Incidents)
	}
	st03, ok := byRoot["station/XX.ST03"]
	if !ok || !strings.Contains(strings.Join(st03.Evidence, " "), "10.9 V") || strings.Contains(st03.Reason, "battery") {
		t.Fatalf("ST03: silent-station incident with the battery as evidence: %+v", st03)
	}
	if _, ok := byRoot["station/XX.ST02"]; ok {
		t.Fatal("a warning became an incident")
	}
}

func TestSegmentGap(t *testing.T) {
	s := healthy(t)
	s.Segments = []SegmentGap{{SID: "FDSN:XX_ST01_GN_R_Y_X", Missing: []time.Time{now.Add(-3 * time.Hour), now.Add(-2 * time.Hour)}}}
	in := one(t, Evaluate(s), "stream", "FDSN:XX_ST01_GN_R_Y_X", LayerStreams)
	if !strings.Contains(strings.Join(in.Evidence, " "), "2 expected file(s) missing") {
		t.Fatalf("%+v", in)
	}
}
