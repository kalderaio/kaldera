package fdsnws

import (
	"context"
	"encoding/xml"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
)

const dataselectQuery = "/fdsnws/dataselect/1/query?net=XX&sta=ST0?&cha=HH?&start=2026-11-28T00:00:05&end=2026-11-28T00:00:25"

// A restricted station's position is rounded for callers who may not read its precise location.
func TestStationPreciseLocation(t *testing.T) {
	inv := testInventory()
	inv.Networks[0].Stations[0].Restricted = true
	inv.Networks[0].Stations[0].Latitude, inv.Networks[0].Stations[0].Longitude = -7.54321, 100.44567
	inv.Networks[0].Stations[0].ElevationM = 2468
	srv, _, _ := newService(t, inv)

	position := func(token string) (lat, lon, elev float64) {
		code, body := get(t, srv.URL+"/fdsnws/station/1/query?sta=ST01", token)
		var doc sxRoot
		if code != 200 || xml.Unmarshal(body, &doc) != nil {
			t.Fatalf("%d %s", code, body)
		}
		s := doc.Networks[0].Stations[0]
		return s.Latitude, s.Longitude, s.Elevation
	}
	if lat, lon, elev := position("reader-all-000"); lat != -7.5 || lon != 100.4 || elev != 2500 {
		t.Fatalf("a viewer saw %v %v %v", lat, lon, elev)
	}
	if lat, lon, elev := position("reader-precise-000"); lat != -7.54321 || lon != 100.44567 || elev != 2468 {
		t.Fatalf("a precise-location reader saw %v %v %v", lat, lon, elev)
	}
	// ST02 is not restricted: exact for everyone who may read it.
	_, body := get(t, srv.URL+"/fdsnws/station/1/query?sta=ST02", "reader-st02-000")
	var doc sxRoot
	if xml.Unmarshal(body, &doc) != nil || doc.Networks[0].Stations[0].Elevation != 1500 {
		t.Fatalf("%s", body)
	}
}

func TestReconcileStreams(t *testing.T) {
	ctx := context.Background()
	az := authztest.New(t)
	inv := testInventory()
	if w, d, err := ReconcileStreams(ctx, az, inv); err != nil || w != 6 || d != 0 {
		t.Fatalf("first: %d written, %d deleted, %v", w, d, err)
	}
	if w, d, err := ReconcileStreams(ctx, az, inv); err != nil || w != 0 || d != 0 {
		t.Fatalf("again: %d written, %d deleted, %v", w, d, err)
	}
	// HHN moves from ST01 to ST02's list, and ST01's log stream goes away.
	st1 := &inv.Networks[0].Stations[0]
	moved := st1.Streams[1]
	inv.Networks[0].Stations[1].Streams = append(inv.Networks[0].Stations[1].Streams, moved)
	st1.Streams = st1.Streams[:1]
	if w, d, err := ReconcileStreams(ctx, az, inv); err != nil || w != 1 || d != 2 {
		t.Fatalf("changed: %d written, %d deleted, %v", w, d, err)
	}
	got, _ := az.Backend().Read(ctx, authz.Filter{Object: "stream:" + dataaccess.StreamID(moved.SID)})
	if len(got) != 1 || got[0].User != "station:ST02" {
		t.Fatalf("moved stream: %+v", got)
	}
}

// Many dataselect requests from one principal cost one ListObjects a minute.
func TestDataselectListsOncePerMinute(t *testing.T) {
	srv, _, svc := newService(t, testInventory())
	now := t0
	svc.Access.Now = func() time.Time { return now }
	for range 20 {
		if code, _ := get(t, srv.URL+dataselectQuery, "reader-all-000"); code != 200 {
			t.Fatalf("%d", code)
		}
	}
	if n := svc.Access.Calls(); n != 1 {
		t.Fatalf("%d ListObjects for 20 requests", n)
	}
	now = now.Add(dataaccess.TTL)
	get(t, srv.URL+dataselectQuery, "reader-all-000")
	if n := svc.Access.Calls(); n != 2 {
		t.Fatalf("after the TTL: %d ListObjects", n)
	}
}

func TestAuthorizationUnavailable(t *testing.T) {
	dir := t.TempDir()
	store, _ := testAuth(t, dir, testInventory())
	fake := authz.NewFake()
	fake.Down = true
	arc, _ := archive.OpenSDS(filepath.Join(dir, "sds"))
	mux := http.NewServeMux()
	(&Service{Inventory: testInventory(), Store: arc, Auth: store, Access: dataaccess.New(authz.New(fake)), Now: time.Now}).Handler(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	for _, path := range []string{dataselectQuery, "/fdsnws/station/1/query", "/v1/streams"} {
		if code, _ := get(t, srv.URL+path, "reader-all-000"); code != http.StatusServiceUnavailable {
			t.Errorf("%s: %d", path, code)
		}
	}
}

// BenchmarkDataselect reports ListObjects calls per request ("lists/op"): with a warm list it is 0, so a request
// costs set lookups only, and at most one ListObjects per principal per minute reaches the authorization service.
func BenchmarkDataselect(b *testing.B) {
	srv, _, svc := newService(b, testInventory())
	req, _ := http.NewRequest("GET", srv.URL+dataselectQuery, nil)
	req.Header.Set("Authorization", "Bearer reader-all-000")
	b.ResetTimer()
	for range b.N {
		resp, err := http.DefaultClient.Do(req)
		if err != nil || resp.StatusCode != 200 {
			b.Fatal(err, resp.StatusCode)
		}
		resp.Body.Close()
	}
	b.ReportMetric(float64(svc.Access.Calls())/float64(b.N), "lists/op")
}
