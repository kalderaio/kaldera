package fdsnws

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

var t0 = time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)

func testInventory() *inventory.Inventory {
	start := t0.Add(-24 * time.Hour)
	st := func(code string) inventory.Station {
		s := inventory.Station{Code: code, Latitude: -7.5, Longitude: 100.4, ElevationM: 1500, Start: &start}
		for _, c := range []string{"HHZ", "HHN"} {
			sid, _ := mseed3.SID("XX", code, "00", c)
			s.Streams = append(s.Streams, inventory.Stream{SID: sid, Kind: inventory.KindWaveform, Location: "00", Channel: c,
				SampleRate: 100, Gain: 456443000, GainFrequency: 1, GainUnit: "M/S", Start: &start})
		}
		sid, _ := mseed3.SID("XX", code, "", "LOG")
		s.Streams = append(s.Streams, inventory.Stream{SID: sid, Kind: inventory.KindLog, Channel: "LOG", Start: &start})
		return s
	}
	return &inventory.Inventory{Networks: []inventory.Network{{Code: "XX", Stations: []inventory.Station{st("ST01"), st("ST02")}}}}
}

func TestParse(t *testing.T) {
	q := url.Values{"net": {"XX"}, "sta": {"ST0?"}, "loc": {"--,00"}, "cha": {"HH*"}, "start": {"2026-11-28T00:00:00"}, "end": {"2026-11-28T01:00:00.5"}}
	req, err := ParseGET("dataselect", q, t0)
	if err != nil {
		t.Fatal(err)
	}
	s := req.Selections[0]
	if req.Format != "miniseed" || s.Loc[0] != "" || s.Loc[1] != "00" || !s.End.Equal(t0.Add(time.Hour+500*time.Millisecond)) {
		t.Fatalf("%+v", req)
	}
	for name, q := range map[string]url.Values{
		"missing end":   {"net": {"XX"}, "start": {"2026-11-28"}},
		"bad time":      {"start": {"yesterday"}, "end": {"2026-11-28"}},
		"unknown param": {"bogus": {"1"}, "start": {"2026-11-28"}, "end": {"2026-11-29"}},
		"bad format":    {"format": {"sac"}, "start": {"2026-11-28"}, "end": {"2026-11-29"}},
		"bad pattern":   {"sta": {"ST01;DROP"}, "start": {"2026-11-28"}, "end": {"2026-11-29"}},
		"empty window":  {"start": {"2026-11-28"}, "end": {"2026-11-28"}},
	} {
		if _, err := ParseGET("dataselect", q, t0); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	instant := url.Values{"start": {"2026-11-28T00:00:00"}, "end": {"2026-11-28T00:00:00"}}
	if _, err := ParseGET("station", instant, t0); err != nil {
		t.Errorf("a station query for one instant: %v", err)
	}
	if _, err := ParseGET("station", url.Values{"start": {"2026-11-29"}, "end": {"2026-11-28"}}, t0); err == nil {
		t.Error("a station query ending before it starts accepted")
	}
	post := "format=miniseed3\nnodata=404\nXX ST01 00 HHZ 2026-11-28T00:00:00 2026-11-28T00:10:00\nXX ST02 -- LOG 2026-11-28T00:00:00 *\n"
	req, err = ParsePOST("dataselect", post, t0.Add(time.Hour))
	if err != nil || len(req.Selections) != 2 || req.Format != "miniseed3" || req.NoData != 404 {
		t.Fatalf("post: %+v %v", req, err)
	}
}

func TestSelectRespectsAccess(t *testing.T) {
	req, _ := ParseGET("station", url.Values{"cha": {"HHZ"}}, t0)
	got := Select(testInventory(), req.Selections, func(st inventory.Station, _ inventory.Stream) bool { return st.Code == "ST01" })
	if len(got) != 1 || got[0].Stream.SID != "FDSN:XX_ST01_00_H_H_Z" {
		t.Fatalf("%+v", got)
	}
}

// testAuth gives the test principals their grants: reader-all-000 reads the platform, reader-st02-000 station ST02,
// and reader-precise-000 the platform and ST01's precise location. The streams' containment comes from the
// inventory, as the service writes it.
func testAuth(t testing.TB, dir string, inv *inventory.Inventory) (*auth.Store, *dataaccess.Lists) {
	t.Helper()
	tokens := filepath.Join(dir, "tokens.json")
	os.WriteFile(tokens, []byte(`[{"token":"reader-all-000","principal":"user:all@example.org"},
		{"token":"reader-st02-000","principal":"user:st02@example.org"},
		{"token":"reader-precise-000","principal":"user:precise@example.org"}]`), 0o600)
	store, err := auth.LoadTokens(tokens)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "volcano:v1"},
		authz.Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST01"},
		authz.Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST02"},
		authz.Tuple{User: "user:all@example.org", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "user:st02@example.org", Relation: "viewer", Object: "station:ST02"},
		authz.Tuple{User: "user:precise@example.org", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "user:precise@example.org", Relation: "precise_location_reader", Object: "station:ST01"},
	)
	if _, _, err := ReconcileStreams(context.Background(), az, inv); err != nil {
		t.Fatal(err)
	}
	return store, dataaccess.New(az)
}

func service(t testing.TB) (*httptest.Server, string) {
	srv, dir, _ := newService(t, testInventory())
	return srv, dir
}

func newService(t testing.TB, inv *inventory.Inventory) (*httptest.Server, string, *Service) {
	t.Helper()
	dir := t.TempDir()
	store, access := testAuth(t, dir, inv)
	arc, _ := archive.OpenSDS(filepath.Join(dir, "sds"))
	for i := 0; i < 3; i++ {
		samples := make([]int32, 1000)
		for k := range samples {
			samples[k] = int32(k*7 - 3000*i)
		}
		b, _ := mseed3.Encode(&mseed3.Record{SID: "FDSN:XX_ST01_00_H_H_Z", Start: t0.Add(time.Duration(i) * 10 * time.Second), SampleRate: 100, Samples: samples})
		arc.Add(context.Background(), [][]byte{b})
	}
	mux := http.NewServeMux()
	svc := &Service{Inventory: inv, Store: arc, Auth: store, Access: access, Source: "test", Now: func() time.Time { return t0.Add(time.Hour) }}
	svc.Handler(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, dir, svc
}

func get(t testing.TB, url, token string) (int, []byte) {
	t.Helper()
	req, _ := http.NewRequest("GET", url, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func TestDataselect(t *testing.T) {
	srv, _ := service(t)
	defer srv.Close()
	base := srv.URL + "/fdsnws/dataselect/1/query?net=XX&sta=ST01&cha=HHZ&start=2026-11-28T00:00:05&end=2026-11-28T00:00:25"

	code, body := get(t, base, "reader-all-000")
	if code != 200 || len(body)%512 != 0 {
		t.Fatalf("miniseed: %d, %d bytes", code, len(body))
	}
	if string(body[15:18]) != "HHZ" || body[6] != 'D' {
		t.Fatalf("not a 2.4 record: %q", body[:20])
	}
	code, body = get(t, base+"&format=miniseed3", "reader-all-000")
	recs, err := mseed3.Split(body)
	if code != 200 || err != nil || len(recs) != 3 {
		t.Fatalf("miniseed3: %d, %d records, %v", code, len(recs), err)
	}
	if code, _ := get(t, base, "reader-st02-000"); code != 204 {
		t.Fatalf("a token without read:ST01 got %d", code)
	}
	if code, _ := get(t, base+"&nodata=404", "reader-st02-000"); code != 404 {
		t.Fatalf("nodata=404 gave %d", code)
	}
	if code, _ := get(t, base, ""); code != 401 {
		t.Fatalf("no token gave %d", code)
	}
	if code, b := get(t, srv.URL+"/fdsnws/dataselect/1/query?start=2026-01-01&end=2026-11-28", "reader-all-000"); code != 413 {
		t.Fatalf("an over-long window gave %d: %s", code, b)
	}
	if code, b := get(t, srv.URL+"/fdsnws/dataselect/1/query?start=x", "reader-all-000"); code != 400 || !strings.HasPrefix(string(b), "Error 400") {
		t.Fatalf("bad request gave %d: %s", code, b)
	}
}

func TestStationXML(t *testing.T) {
	srv, _ := service(t)
	defer srv.Close()
	code, body := get(t, srv.URL+"/fdsnws/station/1/query?net=XX&level=response", "reader-all-000")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	var doc sxRoot
	if err := xml.Unmarshal(body, &doc); err != nil {
		t.Fatal(err)
	}
	if doc.SchemaVersion != "1.2" || len(doc.Networks) != 1 || len(doc.Networks[0].Stations) != 2 {
		t.Fatalf("%+v", doc)
	}
	ch := doc.Networks[0].Stations[0].Channels
	if len(ch) != 2 || ch[0].Response == nil || ch[0].Response.Sensitivity.Value != 456443000 {
		t.Fatalf("channels %+v (log streams must be left out of channels)", ch)
	}
	_, body = get(t, srv.URL+"/fdsnws/station/1/query?level=station", "reader-st02-000")
	if strings.Contains(string(body), `code="ST01"`) {
		t.Fatal("a station the caller may not read was listed")
	}
}

func TestSeriesAndStreams(t *testing.T) {
	srv, _ := service(t)
	defer srv.Close()
	code, body := get(t, srv.URL+"/v1/streams", "reader-st02-000")
	if code != 200 || strings.Contains(string(body), "ST01") || !strings.Contains(string(body), "FDSN:XX_ST02_00_H_H_Z") {
		t.Fatalf("streams: %d %s", code, body)
	}
	base := srv.URL + "/v1/series?sid=FDSN:XX_ST01_00_H_H_Z&start=2026-11-28T00:00:00Z&end=2026-11-28T00:01:00Z"
	code, body = get(t, base+"&max_points=100", "reader-all-000")
	var s Series
	if code != 200 || json.Unmarshal(body, &s) != nil {
		t.Fatalf("series: %d %s", code, body)
	}
	// 3 records of 1000 samples at 0, 10 and 20 s: 30 s of data, then a gap to the end of the minute.
	if !s.Decimated || len(s.Points) > 100 || len(s.Gaps) != 1 || !s.Gaps[0].End.Equal(t0.Add(time.Minute)) {
		t.Fatalf("decimated %v points %d gaps %+v", s.Decimated, len(s.Points), s.Gaps)
	}
	code, body = get(t, base+"&max_points=5000", "reader-all-000")
	json.Unmarshal(body, &s)
	if s.Decimated || len(s.Points) != 3000 || s.Points[0].Min != 0 || s.Points[1].Max != 7 {
		t.Fatalf("raw: decimated %v, %d points", s.Decimated, len(s.Points))
	}
	if code, _ := get(t, base, "reader-st02-000"); code != 204 {
		t.Fatalf("hidden stream gave %d", code)
	}
}

func TestExport(t *testing.T) {
	srv, _ := service(t)
	defer srv.Close()
	base := srv.URL + "/v1/export?sid=FDSN:XX_ST01_00_H_H_Z&start=2026-11-28T00:00:05Z&end=2026-11-28T00:00:25Z"
	code, body := get(t, base, "reader-all-000")
	lines := strings.Split(strings.TrimSpace(string(body)), "\n")
	// Records at 0, 10, 20 s, each 10 s of 100 Hz: the window [5 s, 25 s) holds 2000 samples.
	if code != 200 || lines[0] != "time,value" || len(lines) != 2001 || !strings.HasPrefix(lines[1], "2026-11-28T00:00:05Z,") {
		t.Fatalf("csv: %d, %d lines, first %q", code, len(lines), lines[1])
	}
	code, body = get(t, base+"&format=miniseed", "reader-all-000")
	if code != 200 || len(body) == 0 || len(body)%512 != 0 {
		t.Fatalf("miniseed: %d %d bytes", code, len(body))
	}
	if code, _ := get(t, base, "reader-st02-000"); code != 204 {
		t.Fatalf("hidden stream: %d", code)
	}
}

func TestAvailability(t *testing.T) {
	srv, _ := service(t)
	defer srv.Close()
	// Records at 0, 10 and 20 s, each 10 s long at 100 Hz: one continuous span from 0 to 29.99 s.
	code, body := get(t, srv.URL+"/fdsnws/availability/1/query?net=XX&sta=ST01&cha=HHZ&start=2026-11-27T23:00:00&end=2026-11-28T00:01:00", "reader-all-000")
	lines := strings.Split(strings.TrimSpace(string(body)), "\n")
	if code != 200 || len(lines) != 2 || !strings.Contains(lines[1], "2026-11-28T00:00:00.000000Z 2026-11-28T00:00:29.990000Z") {
		t.Fatalf("query: %d %q", code, body)
	}
	code, body = get(t, srv.URL+"/fdsnws/availability/1/extent?net=XX&format=json&start=2026-11-27T23:00:00&end=2026-11-28T00:01:00", "reader-all-000")
	if code != 200 || !strings.Contains(string(body), `"timespanCount":1`) {
		t.Fatalf("extent: %d %s", code, body)
	}
	if code, _ := get(t, srv.URL+"/fdsnws/availability/1/query?net=XX&sta=ST01&start=2026-11-27T23:00:00&end=2026-11-28T00:01:00", "reader-st02-000"); code != 204 {
		t.Fatalf("hidden station: %d", code)
	}
}
