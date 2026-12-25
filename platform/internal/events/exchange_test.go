package events

// The FDSN event query, catalogue matching, the import plan and the import's source guards; no database.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestParseFDSNEventQuery(t *testing.T) {
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	q, err := ParseFDSNEventQuery(url.Values{"start": {"2026-11-01"}, "endtime": {"2026-11-02T12:00:00"}, "lat": {"-7.54"},
		"lon": {"100.44"}, "maxradius": {"1.5"}, "minmag": {"2"}, "eventtype": {"earthquake,volcanic*"}, "orderby": {"magnitude"},
		"limit": {"10"}, "offset": {"3"}, "format": {"text"}, "nodata": {"404"}, "includearrivals": {"true"}}, now)
	if err != nil {
		t.Fatal(err)
	}
	if !q.Start.Equal(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)) || q.End.Hour() != 12 || *q.Lat != -7.54 || q.MaxRadius != 1.5 ||
		*q.MinMag != 2 || len(q.EventTypes) != 2 || q.OrderBy != "magnitude" || q.Limit != 10 || q.Offset != 2 || q.Format != "text" ||
		q.NoData != 404 || !q.Arrivals || q.AllOrigins {
		t.Fatalf("%+v", q)
	}
	q, err = ParseFDSNEventQuery(url.Values{}, now)
	if err != nil || !q.End.Equal(now) || !q.Start.Equal(now.AddDate(0, 0, -30)) || q.NoData != 204 || q.Format != "xml" {
		t.Fatalf("defaults: %+v %v", q, err)
	}
	for _, bad := range []url.Values{
		{"bogus": {"1"}}, {"minlat": {"91"}}, {"maxradius": {"2"}}, {"lat": {"1"}}, {"format": {"json"}},
		{"orderby": {"depth"}}, {"start": {"2026-11-02"}, "end": {"2026-11-01"}}, {"limit": {"0"}}, {"offset": {"0"}},
		{"includeallorigins": {"yes"}}, {"start": {"2026-11-01"}, "starttime": {"2026-11-01"}},
	} {
		if _, err := ParseFDSNEventQuery(bad, now); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
}

func locatedEvent(id string, at time.Time, lat, lon, depth float64, mag *float64, typ string) Event {
	o := Origin{Method: "m", Time: at, Latitude: lat, Longitude: lon, DepthKm: depth}
	return Event{ID: id, Time: at.Add(2 * time.Second), Type: typ, Magnitude: mag, MagnitudeType: "ML", Origin: &o, Origins: []Origin{o},
		UpdatedAt: at}
}

func TestFDSNEventFilters(t *testing.T) {
	at := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	evs := []Event{
		locatedEvent("a", at, -7.54, 100.44, 3, fp(1.5), "VTA"),
		locatedEvent("b", at.Add(time.Hour), -7.9, 100.1, 15, fp(4.2), "TECT"),
		locatedEvent("c", at.Add(2*time.Hour), -7.55, 100.45, 0, nil, "ROCKFALL"),
		{ID: "d", Time: at.Add(3 * time.Hour), Type: "LF"},
	}
	run := func(v url.Values) []string {
		q, err := ParseFDSNEventQuery(v, at.AddDate(0, 0, 1))
		if err != nil {
			t.Fatal(err)
		}
		var kept []Event
		for _, e := range evs {
			if q.keep(e, "obs") {
				kept = append(kept, e)
			}
		}
		q.order(kept)
		var ids []string
		for _, e := range kept {
			ids = append(ids, e.ID)
		}
		return ids
	}
	check := func(name string, got []string, want string) {
		if strings.Join(got, ",") != want {
			t.Errorf("%s: %v, want %s", name, got, want)
		}
	}
	check("all, newest first", run(url.Values{}), "d,c,b,a")
	check("time-asc", run(url.Values{"orderby": {"time-asc"}}), "a,b,c,d")
	check("magnitude", run(url.Values{"orderby": {"magnitude"}}), "b,a,c,d")
	check("box drops the unlocated", run(url.Values{"minlat": {"-7.6"}, "maxlat": {"-7.5"}}), "c,a")
	check("radius", run(url.Values{"lat": {"-7.54"}, "lon": {"100.44"}, "maxradius": {"0.1"}}), "c,a")
	check("ring", run(url.Values{"lat": {"-7.54"}, "lon": {"100.44"}, "minradius": {"0.2"}}), "b")
	check("depth", run(url.Values{"mindepth": {"2"}, "maxdepth": {"10"}}), "a")
	check("magnitude range", run(url.Values{"minmag": {"2"}}), "b")
	check("magnitude type", run(url.Values{"magnitudetype": {"mw"}}), "")
	check("QuakeML type", run(url.Values{"eventtype": {"rock*"}}), "c")
	check("local code", run(url.Values{"eventtype": {"vta"}}), "a")
	check("contributor", run(url.Values{"contributor": {"other"}}), "")
	check("updated after", run(url.Values{"updatedafter": {"2026-11-01T00:30:00"}}), "c,b")
}

func TestFDSNText(t *testing.T) {
	a := &API{QuakeMLAuthority: "obs.example", Settings: StaticSettings(testConfig())}
	e := locatedEvent("a", time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC), -7.54, 100.44, 3, fp(1.5), "VTA")
	e.Author, e.Catalogue, e.Note = "ana|x", "main", "x"
	got := string(a.fdsnText([]Event{e}, a.contributor(Catalogue{ID: "main"})))
	lines := strings.Split(strings.TrimSpace(got), "\n")
	if len(lines) != 2 || !strings.HasPrefix(lines[0], "#EventID|Time|") {
		t.Fatalf("%q", got)
	}
	f := strings.Split(lines[1], "|")
	if len(f) != 14 || f[1] != "2026-11-01T00:00:00.000000" || f[2] != "-7.54" || f[5] != "ana x" || f[7] != "obs.example" ||
		f[10] != "1.50" || f[13] != "earthquake" {
		t.Fatalf("%q", f)
	}
}

func TestMatchPoints(t *testing.T) {
	at := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	p := func(id string, dt float64, lat, lon float64, mag float64) point {
		la, lo, m := lat, lon, mag
		return point{id: id, at: at.Add(time.Duration(dt * float64(time.Second))), lat: &la, lon: &lo, mag: &m}
	}
	tol := MatchTolerance{TimeS: 10, DistanceKm: 30, Magnitude: 1}
	summit := Volcano{Location: &LocationSettings{}}
	summit.Location.Summit.Lat, summit.Location.Summit.Lon = -7.54, 100.44
	left := []point{p("x1", 0, -7.9, 100.1, 4.0), p("x2", 600, -7.6, 100.5, 2.0), p("x3", 1200, -7.6, 100.5, 3.0)}
	unlocated := point{id: "l3", at: at.Add(1200*time.Second + 1200*time.Millisecond)}
	right := []point{
		p("l1", 3, -7.85, 100.15, 3.6), // near x1
		p("l1b", 1, -7.0, 101.0, 4.0),  // closer in time to x1, but 100 km away
		p("l2", 640, -7.6, 100.5, 2.0), // 40 s late
		unlocated,                      // x3's arrival at the summit, about 8 km away
	}
	pairs := matchPoints(left, right, tol, summitTravel(summit))
	if len(pairs) != 2 || pairs[0].Left != "x1" || pairs[0].Right != "l1" || pairs[0].DtS != -3 || *pairs[0].DMag != 0.4 ||
		*pairs[0].DistanceKm < 7 || *pairs[0].DistanceKm > 8 {
		t.Fatalf("%+v", pairs)
	}
	if pairs[1].Left != "x3" || pairs[1].Right != "l3" || pairs[1].DistanceKm != nil || pairs[1].DtS < 0 || pairs[1].DtS > 1 {
		t.Fatalf("unlocated match by predicted arrival: %+v", pairs[1])
	}
	strict := matchPoints(left, right, MatchTolerance{TimeS: 10, DistanceKm: 30, Magnitude: 0.2}, summitTravel(summit))
	for _, m := range strict {
		if m.Left == "x1" {
			t.Fatalf("magnitude tolerance ignored: %+v", strict)
		}
	}
}

func TestImportPlan(t *testing.T) {
	at := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	inc := func(pid string, mag float64) Event {
		e := locatedEvent("", at, -7.9, 100.1, 10, fp(mag), "TECT")
		e.Source = &Source{Agency: "A", PublicID: pid}
		e.Magnitudes = []MagnitudeEntry{{Type: "ML", Value: mag}}
		return e
	}
	same := inc("p1", 4)
	same.ID = "e1"
	changed := inc("p2", 4)
	changed.ID = "e2"
	existing := map[string]Event{"p1": same, "p2": changed}
	incoming := []Event{inc("p1", 4), inc("p2", 4.5), inc("p3", 3)}
	local := []Event{locatedEvent("loc1", at.Add(time.Second), -7.88, 100.12, 9, fp(4.4), "TECT"),
		locatedEvent("loc2", at.Add(time.Hour), -7.5, 100.4, 2, nil, "VTA")}
	items, counts := plan(incoming, []string{"event x has no origin"}, existing, local, defaultTolerance, func(point) float64 { return 0 })
	if counts != (ImportCounts{Incoming: 4, New: 1, Updated: 1, Unchanged: 1, Skipped: 1, Matched: 1, LocalOnly: 1}) {
		t.Fatalf("%+v", counts)
	}
	if items[0].Action != "unchanged" || items[0].Existing != "e1" || items[1].Action != "update" || incoming[1].ID != "e2" ||
		items[2].Action != "new" || items[3].Action != "skip" || items[3].Reason == "" {
		t.Fatalf("%+v", items)
	}
	matched := 0
	for _, it := range items {
		if it.Match != nil {
			matched++
			if it.Match.Right != "loc1" {
				t.Fatalf("%+v", it.Match)
			}
		}
	}
	if matched != 1 {
		t.Fatalf("matched %d", matched)
	}
}

func TestExternalSettings(t *testing.T) {
	ok := CatalogueSettings{Source: &ExternalSource{Agency: "AGENCY", FDSNWS: "https://agency.example.org"}}
	if err := ok.checkExternal(true); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []CatalogueSettings{
		{},
		{Source: &ExternalSource{Agency: "A", FDSNWS: "ftp://x"}},
		{Source: &ExternalSource{Agency: "A", FDSNWS: "https://u:p@x.example"}},
		{Source: &ExternalSource{Agency: "A"}, Automatic: []string{"locate"}},
		{Source: &ExternalSource{Agency: "A"}, Match: &MatchTolerance{TimeS: 0, DistanceKm: 1, Magnitude: 1}},
	} {
		if err := bad.checkExternal(true); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	if err := ok.checkExternal(false); err == nil {
		t.Error("a source on a research catalogue")
	}
}

func TestFetchURL(t *testing.T) {
	v := Volcano{ID: "volcano1", Location: &LocationSettings{}}
	v.Location.Summit.Lat, v.Location.Summit.Lon = -7.54, 100.44
	start := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	u, err := fetchURL("https://agency.example.org/", FetchQuery{Start: start, End: start.AddDate(0, 0, 7), MinMagnitude: fp(3)}, v)
	if err != nil {
		t.Fatal(err)
	}
	pu, _ := url.Parse(u)
	q := pu.Query()
	if pu.Path != "/fdsnws/event/1/query" || q.Get("latitude") != "-7.5400" || q.Get("maxradius") != "1.3490" ||
		q.Get("minmagnitude") != "3.0" || q.Get("starttime") != "2026-11-01T00:00:00" || q.Get("format") != "xml" || q.Has("includearrivals") {
		t.Fatal(u)
	}
	if _, err := fetchURL("https://a.example", FetchQuery{Start: start, End: start}, v); err == nil {
		t.Error("an empty period")
	}
	if _, err := fetchURL("https://a.example", FetchQuery{Start: start, End: start.Add(time.Hour)}, Volcano{ID: "x"}); err == nil {
		t.Error("no centre")
	}
}

func TestFetchRefusesPrivate(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("<q:quakeml/>")) }))
	defer srv.Close()
	a := &API{}
	if _, err := a.fetch(context.Background(), srv.URL); err == nil || !strings.Contains(err.Error(), "private") {
		t.Fatalf("loopback fetched: %v", err)
	}
	a.FetchPrivate = true
	if b, err := a.fetch(context.Background(), srv.URL); err != nil || string(b) != "<q:quakeml/>" {
		t.Fatalf("%v %s", err, b)
	}
	none := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	defer none.Close()
	if b, err := a.fetch(context.Background(), none.URL); err != nil || b != nil {
		t.Fatalf("204: %v %s", err, b)
	}
}
