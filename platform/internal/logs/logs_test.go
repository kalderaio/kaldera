package logs

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

const (
	adminToken   = "test-admin-0000000001"
	readerToken  = "test-reader-000000002"
	st01Token    = "test-device-st01-0003"
	limitedToken = "test-limited-00000004"
)

var now = time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)

type fakeLoki struct {
	mu     sync.Mutex
	reqs   []*http.Request
	status int
	body   func(r *http.Request) string
}

func (f *fakeLoki) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.reqs = append(f.reqs, r)
	f.mu.Unlock()
	if f.status != 0 {
		http.Error(w, "parse error at line 1: {service=~...}", f.status)
		return
	}
	fmt.Fprint(w, f.body(r))
}

func (f *fakeLoki) last() *http.Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.reqs[len(f.reqs)-1]
}

// testAuth: op administers the platform, app reads every station, ST01's agent is its device, and limited reads
// logs and views ST01 only.
func testAuth(t *testing.T) (*auth.Store, *authz.Authorizer) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "tokens.json")
	b, _ := json.Marshal([]auth.Token{
		{Token: adminToken, Principal: "user:op"},
		{Token: readerToken, Principal: "service:app"},
		{Token: st01Token, Principal: "device:ST01"},
		{Token: limitedToken, Principal: "user:limited"},
	})
	if err := os.WriteFile(p, b, 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := auth.LoadTokens(p)
	if err != nil {
		t.Fatal(err)
	}
	return store, authztest.New(t,
		authz.Tuple{User: "user:op", Relation: "admin", Object: authz.Platform},
		authz.Tuple{User: "service:app", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: "user:limited", Relation: "log_reader", Object: authz.Platform},
		authz.Tuple{User: "user:limited", Relation: "viewer", Object: "station:ST01"},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "station:ST01"},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "station:ST02"},
		authz.Tuple{User: "device:ST01", Relation: "device", Object: "station:ST01"},
	)
}

func setup(t *testing.T, f *fakeLoki) http.Handler {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	store, az := testAuth(t)
	svc := &Service{Loki: &Loki{URL: srv.URL, Tenant: "t1", HTTP: srv.Client()}, Auth: store, Authz: az, Now: func() time.Time { return now }}
	mux := http.NewServeMux()
	svc.Routes(mux)
	return mux
}

func get(h http.Handler, token, path string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestQueryBuildingAndEscaping(t *testing.T) {
	cases := []struct {
		f    Filter
		want string
	}{
		{Filter{}, `{service=~".+"}`},
		{Filter{Services: []string{"ingest", "fleet"}, Levels: []string{"warn", "error"}},
			`{service=~"ingest|fleet", level=~"warn|error"}`},
		{Filter{Text: `a.b*`}, `{service=~".+"} |~ "(?i)a\\.b\\*"`},
		{Filter{Text: `say "hi"`}, `{service=~".+"} |~ "(?i)say \"hi\""`},
		{Filter{Text: `C:\tmp`}, `{service=~".+"} |~ "(?i)C:\\\\tmp"`},
		{Filter{Text: "two\nlines"}, `{service=~".+"} |~ "(?i)two\nlines"`},
		{Filter{RequestID: `ab"c\`}, `{service=~".+"} |= "ab\"c\\"`},
		{Filter{Stations: []string{"ST01", "gw.a"}}, `{service=~".+", station=~"ST01|gw\\.a"}`},
		{Filter{Services: []string{"agent", "program:tilt-reader"}, Stations: []string{"ST01"}, Levels: []string{"warn"}},
			`{service=~"agent|program:tilt-reader", station=~"ST01", level=~"warn"}`},
		{Filter{NotServices: []string{"rsam", "qc"}, NotStations: []string{"gw.a"}},
			`{service=~".+", service!~"rsam|qc", station!~"gw\\.a"}`},
	}
	for _, c := range cases {
		if got := c.f.LogQuery(); got != c.want {
			t.Errorf("%+v:\n got %s\nwant %s", c.f, got, c.want)
		}
	}
	// The quoted literal, once unquoted by Loki, must be a regexp that matches the text literally.
	for _, text := range []string{`a.b*`, `say "hi"`, `C:\tmp`, "two\nlines", `(x)|[y]`, `ÄÖ`} {
		lit := strings.TrimPrefix(Filter{Text: text}.Pipeline(), " |~ ")
		re, err := strconv.Unquote(lit)
		if err != nil {
			t.Fatalf("%q: %v", text, err)
		}
		rx := regexp.MustCompile(re)
		if !rx.MatchString("xx " + strings.ToUpper(text) + " yy") {
			t.Errorf("%q does not match itself case-insensitively", text)
		}
		if text == `a.b*` && rx.MatchString("aXbbb") {
			t.Errorf("%q matched as a pattern", text)
		}
	}
	got := Filter{Services: []string{"qc"}}.VolumeQuery("level", time.Minute)
	if want := `sum by (level) (count_over_time({service=~"qc"} [60s]))`; got != want {
		t.Errorf("volume query %s", got)
	}
}

func TestStepAndBuckets(t *testing.T) {
	for d, want := range map[time.Duration]time.Duration{
		time.Minute:        time.Second,
		10 * time.Minute:   5 * time.Second,
		time.Hour:          30 * time.Second,
		2 * time.Hour:      time.Minute,
		24 * time.Hour:     15 * time.Minute,
		7 * 24 * time.Hour: 3 * time.Hour,
	} {
		if got := Step(d); got != want {
			t.Errorf("step for %s: %s, want %s", d, got, want)
		}
		if d/Step(d) > MaxBuckets {
			t.Errorf("too many buckets for %s", d)
		}
	}
	start := time.Date(2026, 1, 1, 10, 0, 10, 0, time.UTC)
	first, n := Buckets(start, start.Add(time.Hour), 30*time.Second)
	if !first.Equal(time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)) || n != 121 {
		t.Errorf("buckets %s %d", first, n)
	}
}

func TestVolumeFillsZeros(t *testing.T) {
	first := now.Add(-time.Hour)
	at := func(i int) float64 { return float64(first.Add(time.Duration(i+1) * 30 * time.Second).Unix()) }
	f := &fakeLoki{body: func(*http.Request) string {
		return fmt.Sprintf(`{"status":"success","data":{"resultType":"matrix","result":[
			{"metric":{"level":"error"},"values":[[%v,"3"]]},
			{"metric":{"level":"info"},"values":[[%v,"5"],[%v,"7"]]},
			{"metric":{},"values":[[%v,"1"]]}]}}`, at(2), at(0), at(119), at(1))
	}}
	h := setup(t, f)
	rec := get(h, adminToken, "/v1/logs/volume?service=ingest&q=x")
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var v volumeOut
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	if v.StepSeconds != 30 || len(v.Times) != 120 || !v.Times[0].Equal(first) || v.By != "level" {
		t.Fatalf("step %d times %d first %s", v.StepSeconds, len(v.Times), v.Times[0])
	}
	if len(v.Series) != 3 || v.Series[0].Key != "info" || v.Series[1].Key != "error" || v.Series[2].Key != "unknown" {
		t.Fatalf("series %+v", v.Series)
	}
	for _, s := range v.Series {
		if len(s.Counts) != 120 {
			t.Fatalf("%s has %d counts", s.Key, len(s.Counts))
		}
	}
	if v.Series[0].Counts[0] != 5 || v.Series[0].Counts[119] != 7 || v.Series[0].Counts[1] != 0 || v.Series[1].Counts[2] != 3 ||
		v.Series[2].Counts[1] != 1 {
		t.Fatalf("counts %+v", v.Series)
	}
	q := f.last().URL.Query()
	if q.Get("query") != `sum by (level) (count_over_time({service=~"ingest"} |~ "(?i)x" [30s]))` || q.Get("step") != "30" ||
		q.Get("start") != strconv.FormatInt(first.Add(30*time.Second).UnixNano(), 10) ||
		q.Get("end") != strconv.FormatInt(now.UnixNano(), 10) || f.last().Header.Get("X-Scope-OrgID") != "t1" {
		t.Fatalf("loki query %v", q)
	}
}

func TestLines(t *testing.T) {
	t0 := now.Add(-time.Minute).UnixNano()
	f := &fakeLoki{body: func(*http.Request) string {
		lines := [][]any{
			{map[string]string{"service": "fleet", "level": "info"}, t0, `time=2026-11-29T11:59:00Z level=INFO msg="program assigned" service=fleet station=ST01 request_id=abc`},
			{map[string]string{"service": "ingest", "level": "unknown"}, t0 + 2, `{"time":"x","level":"WARN","msg":"slow","n":3,"ok":true,"err":null}`},
			{map[string]string{"service": "rsam"}, t0 + 1, `2026-11-28 19:02:40,644 INFO rsam XX.ST05: 1 of 1 minutes`},
		}
		var res []string
		for _, l := range lines {
			lb, _ := json.Marshal(l[0])
			ln, _ := json.Marshal(l[2])
			res = append(res, fmt.Sprintf(`{"stream":%s,"values":[["%d",%s]]}`, lb, l[1], ln))
		}
		return `{"status":"success","data":{"resultType":"streams","result":[` + strings.Join(res, ",") + `]}}`
	}}
	h := setup(t, f)
	rec := get(h, adminToken, "/v1/logs/lines?limit=3&level=warn&level=info&request_id=abc")
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var out linesOut
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if !out.Truncated || len(out.Lines) != 3 {
		t.Fatalf("%+v", out)
	}
	j, plain, lf := out.Lines[0], out.Lines[1], out.Lines[2]
	if j.Service != "ingest" || j.Level != "warn" || j.Message != "slow" || j.Fields["n"] != "3" || j.Fields["ok"] != "true" ||
		j.Fields["err"] != "null" || j.Raw != "" || len(j.Fields) != 3 || j.Time != time.Unix(0, t0+2).UTC().Format(time.RFC3339Nano) {
		t.Errorf("json line %+v", j)
	}
	if plain.Level != "unknown" || plain.Raw == "" || plain.Message != plain.Raw || len(plain.Fields) != 0 {
		t.Errorf("plain line %+v", plain)
	}
	if lf.Level != "info" || lf.Message != "program assigned" || lf.RequestID != "abc" || lf.Fields["station"] != "ST01" ||
		len(lf.Fields) != 1 || lf.Raw != "" {
		t.Errorf("logfmt line %+v", lf)
	}
	q := f.last().URL.Query()
	if q.Get("direction") != "backward" || q.Get("limit") != "3" ||
		q.Get("query") != `{service=~".+", level=~"warn|info"} |= "abc"` {
		t.Errorf("loki query %v", q)
	}
	get(h, adminToken, "/v1/logs/lines")
	if f.last().URL.Query().Get("limit") != "200" {
		t.Error("default limit")
	}

	rec = get(h, adminToken, "/v1/logs/lines?direction=forward&start=2026-11-29T11:59:00Z&limit=3")
	out = linesOut{}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if f.last().URL.Query().Get("direction") != "forward" || len(out.Lines) != 3 || out.Lines[0].Service != "fleet" || out.Lines[2].Service != "ingest" {
		t.Errorf("forward: %v %+v", f.last().URL.Query(), out.Lines)
	}
}

func TestVolumeByStation(t *testing.T) {
	f := &fakeLoki{body: func(*http.Request) string {
		at := float64(now.Add(-30 * time.Minute).Unix())
		return fmt.Sprintf(`{"status":"success","data":{"resultType":"matrix","result":[
			{"metric":{"station":"ST01"},"values":[[%v,"4"]]},
			{"metric":{"station":"ST02"},"values":[[%v,"2"]]},
			{"metric":{},"values":[[%v,"9"]]}]}}`, at, at, at)
	}}
	h := setup(t, f)
	keys := func(token string) string {
		rec := get(h, token, "/v1/logs/volume?by=station&not_service=rsam")
		var v volumeOut
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil || rec.Code != 200 {
			t.Fatalf("%d %s", rec.Code, rec.Body)
		}
		var ks []string
		for _, s := range v.Series {
			ks = append(ks, s.Key)
		}
		return strings.Join(ks, ",")
	}
	if got := keys(adminToken); got != "ST01,ST02" {
		t.Errorf("admin: %s", got)
	}
	if q := f.last().URL.Query().Get("query"); q != `sum by (station) (count_over_time({service=~".+", service!~"rsam"} [30s]))` {
		t.Errorf("query %s", q)
	}
	if got := keys(limitedToken); got != "ST01" {
		t.Errorf("limited sees %s", got)
	}
}

func TestParseLogfmt(t *testing.T) {
	kv, ok := parseLogfmt(`level=WARN msg="a \"quoted\" word" err="x\ny" empty= k=v`)
	if !ok || kv["msg"] != `a "quoted" word` || kv["err"] != "x\ny" || kv["empty"] != "" || kv["k"] != "v" {
		t.Fatalf("%v %v", ok, kv)
	}
	for _, s := range []string{`plain words here`, `tilt-anomaly: "GET /healthz HTTP/1.1" 200 -`, `a=b c`, `a="open`, `=v`, ``} {
		if _, ok := parseLogfmt(s); ok {
			t.Errorf("%q parsed as logfmt", s)
		}
	}
}

func TestServices(t *testing.T) {
	f := &fakeLoki{body: func(r *http.Request) string {
		if r.URL.Path != "/loki/api/v1/label/service/values" {
			return `{}`
		}
		return `{"status":"success","data":["qc","fleet","ingest"]}`
	}}
	h := setup(t, f)
	rec := get(h, adminToken, "/v1/logs/services?start=2026-11-29T10:00:00Z&end=2026-11-29T11:00:00Z")
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"services":["fleet","ingest","qc"]}` {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	q := f.last().URL.Query()
	if q.Get("start") != strconv.FormatInt(time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC).UnixNano(), 10) {
		t.Errorf("start %s", q.Get("start"))
	}
}

func TestAuth(t *testing.T) {
	h := setup(t, &fakeLoki{body: func(*http.Request) string { return `{"status":"success","data":[]}` }})
	for _, p := range []string{"/v1/logs/services", "/v1/logs/volume", "/v1/logs/lines"} {
		if c := get(h, "", p).Code; c != 401 {
			t.Errorf("%s without token: %d", p, c)
		}
		if c := get(h, readerToken, p).Code; c != 403 {
			t.Errorf("%s with read:*: %d", p, c)
		}
	}
	if rec := get(h, adminToken, "/v1/logs/services"); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"services":[]`) {
		t.Errorf("admin: %d %s", rec.Code, rec.Body)
	}
}

func TestValidation(t *testing.T) {
	h := setup(t, &fakeLoki{body: func(*http.Request) string { return `{"status":"success","data":{"result":[]}}` }})
	long := strings.Repeat("x", 201)
	for _, q := range []string{
		"service=Ingest", "service=a%22b", "service=program:", "station=a%22b", "station=-x", "service=" + strings.Repeat("a", 64), "level=fatal", "q=" + long,
		"request_id=" + strings.Repeat("r", 101), "start=yesterday", "end=2026-11-29T10:00:00Z&start=2026-11-29T11:00:00Z",
		"start=2026-11-01T00:00:00Z&end=2026-11-09T00:00:00Z", "by=nope", "limit=0", "limit=1001", "limit=ten",
		"direction=sideways", "not_service=Bad", "not_station=-x",
	} {
		path := "/v1/logs/lines?" + q
		if strings.HasPrefix(q, "by=") {
			path = "/v1/logs/volume?" + q
		}
		rec := get(h, adminToken, path)
		if rec.Code != 400 || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/plain") {
			t.Errorf("%s: %d %s", q, rec.Code, rec.Body)
		}
	}
	if c := get(h, adminToken, "/v1/logs/volume?by=service&q="+url.QueryEscape(strings.Repeat("y", 200))).Code; c != 200 {
		t.Errorf("valid: %d", c)
	}
}

func TestLokiFailure(t *testing.T) {
	h := setup(t, &fakeLoki{status: http.StatusBadRequest})
	for _, p := range []string{"/v1/logs/services", "/v1/logs/volume", "/v1/logs/lines"} {
		rec := get(h, adminToken, p)
		if rec.Code != 502 || strings.Contains(rec.Body.String(), "service=~") {
			t.Errorf("%s: %d %s", p, rec.Code, rec.Body)
		}
	}
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	l := &Loki{URL: srv.URL, HTTP: http.DefaultClient}
	if err := l.Ready(t.Context()); err == nil {
		t.Error("ready with Loki down")
	}
}

func TestStations(t *testing.T) {
	f := &fakeLoki{body: func(r *http.Request) string {
		if r.URL.Path != "/loki/api/v1/label/station/values" {
			return `{}`
		}
		return `{"status":"success","data":["ST02","ST01"]}`
	}}
	h := setup(t, f)
	rec := get(h, adminToken, "/v1/logs/stations")
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"stations":["ST01","ST02"]}` {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if c := get(h, st01Token, "/v1/logs/stations").Code; c != 403 {
		t.Errorf("a device token read the stations: %d", c)
	}
	get(h, adminToken, "/v1/logs/services?station=ST01")
	if q := f.last().URL.Query(); f.last().URL.Path != "/loki/api/v1/label/service/values" || q.Get("query") != `{service=~".+", station=~"ST01"}` {
		t.Errorf("services of a station: %s %v", f.last().URL.Path, q)
	}
	rec = get(h, limitedToken, "/v1/logs/stations")
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"stations":["ST01"]}` {
		t.Fatalf("limited: %d %s", rec.Code, rec.Body)
	}
	n := len(f.reqs)
	if rec := get(h, limitedToken, "/v1/logs/services?station=ST02"); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"services":[]}` || len(f.reqs) != n {
		t.Fatalf("services of a station limited cannot view: %d %s", rec.Code, rec.Body)
	}
	get(h, adminToken, "/v1/logs/lines?station=ST01&station=ST01")
	if q := f.last().URL.Query().Get("query"); q != `{service=~".+", station=~"ST01"}` {
		t.Errorf("lines query %s", q)
	}
}

type pushLoki struct {
	mu     sync.Mutex
	bodies []string
	paths  []string
}

func (p *pushLoki) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b, _ := io.ReadAll(r.Body)
	p.mu.Lock()
	p.bodies = append(p.bodies, string(b))
	p.paths = append(p.paths, r.URL.Path+" "+r.Header.Get("X-Scope-OrgID"))
	p.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func pushSetup(t *testing.T) (http.Handler, *pushLoki) {
	t.Helper()
	pl := &pushLoki{}
	srv := httptest.NewServer(pl)
	t.Cleanup(srv.Close)
	store, az := testAuth(t)
	svc := &Service{Loki: &Loki{URL: srv.URL, Tenant: "t1", HTTP: srv.Client()}, Auth: store, Authz: az, Now: func() time.Time { return now }}
	mux := http.NewServeMux()
	svc.Routes(mux)
	return mux, pl
}

func post(h http.Handler, token, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func pushBody(station string, lines ...wire.LogLine) string {
	b, _ := json.Marshal(wire.LogPush{StationID: station, Lines: lines})
	return string(b)
}

func TestPush(t *testing.T) {
	h, pl := pushSetup(t)
	t1 := now.Add(-time.Minute)
	body := pushBody("ST01",
		wire.LogLine{Time: t1, Service: "agent", Level: "warn", Line: `level=WARN msg="upload failed"`},
		wire.LogLine{Time: t1.Add(time.Second), Service: "program:tilt-reader", Level: "warn", Line: "no reply on port 502"},
		wire.LogLine{Time: t1.Add(2 * time.Second), Service: "agent", Level: "warn", Line: `level=WARN msg="again"`},
	)
	rec := post(h, st01Token, "/v1/logs/push", body)
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if len(pl.bodies) != 1 || pl.paths[0] != "/loki/api/v1/push t1" {
		t.Fatalf("loki calls %v", pl.paths)
	}
	ns := func(t time.Time) string { return strconv.FormatInt(t.UnixNano(), 10) }
	want := `{"streams":[{"stream":{"level":"warn","service":"agent","station":"ST01"},"values":[["` + ns(t1) + `","level=WARN msg=\"upload failed\""],["` +
		ns(t1.Add(2*time.Second)) + `","level=WARN msg=\"again\""]]},{"stream":{"level":"warn","service":"program:tilt-reader","station":"ST01"},"values":[["` +
		ns(t1.Add(time.Second)) + `","no reply on port 502"]]}]}`
	if pl.bodies[0] != want {
		t.Fatalf("loki body\n got %s\nwant %s", pl.bodies[0], want)
	}
}

func TestPushAuth(t *testing.T) {
	h, pl := pushSetup(t)
	ok := wire.LogLine{Time: now, Service: "agent", Level: "warn", Line: "x"}
	for name, c := range map[string]struct {
		token, body string
		code        int
	}{
		"no token":      {"", pushBody("ST01", ok), 401},
		"other station": {st01Token, pushBody("ST02", ok), 403},
		"admin":         {adminToken, pushBody("ST01", ok), 403},
		"no station":    {st01Token, pushBody("", ok), 403},
	} {
		if rec := post(h, c.token, "/v1/logs/push", c.body); rec.Code != c.code {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	if len(pl.bodies) != 0 {
		t.Fatalf("refused pushes reached Loki: %v", pl.bodies)
	}
}

func TestPushValidation(t *testing.T) {
	h, pl := pushSetup(t)
	line := func(f func(*wire.LogLine)) wire.LogLine {
		l := wire.LogLine{Time: now, Service: "agent", Level: "warn", Line: "x"}
		f(&l)
		return l
	}
	many := make([]wire.LogLine, MaxPushLines+1)
	for i := range many {
		many[i] = line(func(*wire.LogLine) {})
	}
	for name, body := range map[string]string{
		"too many": pushBody("ST01", many...),
		"not json": `lines`,
	} {
		if rec := post(h, st01Token, "/v1/logs/push", body); rec.Code != 400 {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	for name, bad := range map[string]wire.LogLine{
		"long line":     line(func(l *wire.LogLine) { l.Line = strings.Repeat("x", MaxLineBytes+1) }),
		"empty":         line(func(l *wire.LogLine) { l.Line = "" }),
		"old":           line(func(l *wire.LogLine) { l.Time = now.Add(-MaxLineAge - time.Second) }),
		"service":       line(func(l *wire.LogLine) { l.Service = "ingest" }),
		"program name":  line(func(l *wire.LogLine) { l.Service = "program:Bad_Name" }),
		"program agent": line(func(l *wire.LogLine) { l.Service = "program:agent" }),
	} {
		rec := post(h, st01Token, "/v1/logs/push", pushBody("ST01", bad, line(func(*wire.LogLine) {})))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"accepted":1`) || !strings.Contains(rec.Body.String(), `"rejected":1`) {
			t.Errorf("%s: the bad line is dropped and the good one kept: %d %s", name, rec.Code, rec.Body)
		}
	}
	pl.bodies = nil
	rec := post(h, st01Token, "/v1/logs/push", pushBody("ST01",
		line(func(l *wire.LogLine) { l.Time = now.Add(6 * time.Minute); l.Line = "fast clock" }),
		line(func(l *wire.LogLine) { l.Level = "fatal"; l.Line = "odd level" })))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"rejected":0`) {
		t.Fatalf("a fast clock and an unknown level keep their lines: %d %s", rec.Code, rec.Body)
	}
	if b := pl.bodies[0]; !strings.Contains(b, strconv.FormatInt(now.UnixNano(), 10)) || !strings.Contains(b, `"level":"unknown"`) {
		t.Fatalf("fast clock stored at arrival, unknown level kept as unknown: %s", b)
	}
	pl.bodies = nil
	if rec := post(h, st01Token, "/v1/logs/push", `{"station_id":"ST01","lines":[{"time":"2026-11-29T12:00:00Z","service":"agent","level":"warn","line":"x","labels":{"a":"b"}}]}`); rec.Code != 200 || len(pl.bodies) != 1 || strings.Contains(pl.bodies[0], `"a"`) {
		t.Fatalf("an unknown field is ignored: %d %v", rec.Code, pl.bodies)
	}
	if rec := post(h, st01Token, "/v1/logs/push", pushBody("ST01", line(func(l *wire.LogLine) { l.Line = strings.Repeat("x", MaxLineBytes) }),
		line(func(l *wire.LogLine) { l.Time = now.Add(4 * time.Minute) }))); rec.Code != 200 {
		t.Errorf("limits are inclusive: %d %s", rec.Code, rec.Body)
	}
}
