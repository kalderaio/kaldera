package sitedata

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
)

// fakeSite answers the routes a bundle uses the way the services do, keeping records in memory.
type fakeSite struct {
	mu      sync.Mutex
	colls   map[string][]map[string]any
	single  map[string]map[string]any
	docs    map[string]map[string]any
	kinds   map[string]string
	next    int
	writes  []string
	precise bool
	stepUp  map[string]bool
}

func newFake() *fakeSite {
	f := &fakeSite{colls: map[string][]map[string]any{}, single: map[string]map[string]any{}, docs: map[string]map[string]any{},
		kinds: map[string]string{}, stepUp: map[string]bool{}, precise: true}
	for _, p := range []string{"/api/iam/v1/users", "/api/iam/v1/groups", "/api/iam/v1/bindings", "/api/alarms/v1/teams",
		"/api/alarms/v1/rules", "/api/broadcast/v1/channels", "/api/broadcast/v1/organisations", "/api/broadcast/v1/groups",
		"/api/broadcast/v1/contacts", "/api/broadcast/v1/suppressions", "/api/broadcast/v1/templates",
		"/api/aviation/v1/recipients", "/api/lahar/v1/rivers", "/api/lahar/v1/points", "/api/lahar/v1/gauges",
		"/api/lahar/v1/detectors", "/api/gas/v1/instruments", "/api/gas/v1/fumaroles", "/api/gas/v1/thresholds"} {
		f.colls[p] = []map[string]any{}
	}
	f.single["/api/broadcast/v1/settings"] = map[string]any{}
	f.single["/api/aviation/v1/settings"] = map[string]any{}
	f.docs["/api/events/v1/settings"] = map[string]any{}
	f.kinds["/api/events/v1/settings"] = "events.volcanoes"
	return f
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func idOf(r map[string]any) string {
	for _, k := range []string{"id", "email"} {
		if s, ok := r[k].(string); ok && s != "" {
			return s
		}
	}
	if _, ok := r["flux_watch_t_d"]; !ok {
		return ""
	}
	for _, k := range []string{"volcano_id"} {
		if s, ok := r[k].(string); ok && s != "" {
			return s
		}
	}
	return ""
}

func (f *fakeSite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	route := r.Method + " " + r.URL.Path
	if r.Method != http.MethodGet {
		f.writes = append(f.writes, r.Method+" "+r.URL.RequestURI())
	}
	for p := range f.stepUp {
		if strings.HasPrefix(route, p) {
			reply(w, 403, map[string]any{"error": "confirm it is you", "code": "mfa_required", "max_age": 600})
			return
		}
	}
	var body map[string]any
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}
	path := r.URL.Path
	if path == "/api/iam/v1/me/permissions" {
		reply(w, 200, map[string]any{"results": []any{map[string]any{"allowed": f.precise}}})
		return
	}
	if path == "/api/iam/v1/bindings" && r.Method == http.MethodGet {
		var out []any
		for _, b := range f.colls[path] {
			if b["principal"] == r.URL.Query().Get("principal") {
				out = append(out, b)
			}
		}
		reply(w, 200, map[string]any{"bindings": out})
		return
	}
	if path == "/api/iam/v1/bindings" && r.Method == http.MethodPut {
		for _, b := range body["bindings"].([]any) {
			f.colls[path] = append(f.colls[path], b.(map[string]any))
		}
		reply(w, 200, body)
		return
	}
	if path == "/api/gas/v1/thresholds" {
		for _, t := range f.colls[path] {
			if t["volcano_id"] == r.URL.Query().Get("volcano") {
				reply(w, 200, t)
				return
			}
		}
		reply(w, 200, map[string]any{"defaults_in_use": true, "flux_watch_t_d": 1})
		return
	}
	for prefix, scopes := range f.docs {
		switch {
		case path == prefix && r.Method == http.MethodGet:
			var l []any
			for _, k := range sortedKeys(scopes) {
				l = append(l, map[string]any{"scope": k, "doc": scopes[k]})
			}
			reply(w, 200, map[string]any{"scopes": l})
			return
		case path == prefix+"/export":
			reply(w, 200, map[string]any{"kind": f.kinds[prefix], "scopes": scopes})
			return
		case path == prefix+"/import":
			var diffs []any
			in := body["scopes"].(map[string]any)
			for _, k := range sortedKeys(in) {
				st := "unchanged"
				old, had := scopes[k]
				switch {
				case !had:
					st = "added"
				case !reflect.DeepEqual(old, in[k]):
					st = "changed"
				}
				diffs = append(diffs, map[string]any{"scope": k, "status": st, "changes": diffRecs(plainMap(old), plainMap(in[k]))})
				if r.URL.Query().Get("dry_run") != "true" {
					scopes[k] = in[k]
				}
			}
			reply(w, 200, map[string]any{"applied": r.URL.Query().Get("dry_run") != "true", "scopes": diffs})
			return
		}
	}
	if s, ok := f.single[path]; ok {
		if r.Method == http.MethodPut {
			f.single[path] = body
			s = body
		}
		reply(w, 200, s)
		return
	}
	for base, recs := range f.colls {
		if path != base && !strings.HasPrefix(path, base+"/") {
			continue
		}
		rest := strings.Split(strings.TrimPrefix(path, base+"/"), "/")
		if path == base {
			switch r.Method {
			case http.MethodGet:
				reply(w, 200, map[string]any{base[strings.LastIndex(base, "/")+1:]: recs})
			case http.MethodPost:
				if idOf(body) == "" {
					f.next++
					body["id"] = fmt.Sprintf("x-%d", f.next)
				}
				f.colls[base] = append(recs, body)
				reply(w, 201, body)
			}
			return
		}
		var rec map[string]any
		for _, x := range recs {
			if idOf(x) == rest[0] {
				rec = x
			}
		}
		if rec == nil && strings.HasSuffix(base, "/thresholds") {
			rec = map[string]any{"volcano_id": rest[0]}
			f.colls[base] = append(recs, rec)
		}
		if rec == nil {
			reply(w, 404, map[string]any{"error": "not found"})
			return
		}
		switch {
		case len(rest) == 1 && r.Method == http.MethodPatch:
			for k, v := range body {
				rec[k] = v
			}
		case len(rest) == 1 && r.Method == http.MethodPut:
			id := idOf(rec)
			for k := range rec {
				if k != "id" && k != "email" && k != "volcano_id" && k != "members" {
					delete(rec, k)
				}
			}
			for k, v := range body {
				rec[k] = v
			}
			_ = id
		case len(rest) == 2:
			if v, ok := body[rest[1]]; ok && len(body) == 1 {
				rec[rest[1]] = v
			} else {
				rec[rest[1]] = body
			}
		case len(rest) == 3:
			m, _ := rec[rest[1]].(map[string]any)
			if m == nil {
				m = map[string]any{}
			}
			m[rest[2]] = body
			rec[rest[1]] = m
		}
		reply(w, 200, rec)
		return
	}
	reply(w, 404, map[string]any{"error": "no route " + route})
}

func fakeSiteFor(t *testing.T, f *fakeSite) *Site {
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return NewSite(&Client{Base: srv.URL, Token: "test-token"})
}

func plans(t *testing.T, s *Site, b *Bundle, names []string, apply bool) (map[string]*Plan, error) {
	t.Helper()
	sel, err := Select(names)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]*Plan{}
	err = Import(context.Background(), s, b, sel, apply, func(p *Plan) { out[p.Area] = p })
	return out, err
}

func item(p *Plan, section, key string) *Item {
	for _, it := range p.Items {
		if it.Section == section && it.Key == key {
			return it
		}
	}
	return nil
}

func TestImportCreatesWithReferencesThenIsUnchanged(t *testing.T) {
	f := newFake()
	s := fakeSiteFor(t, f)
	b, err := ReadBundle("testdata/bundle")
	if err != nil {
		t.Fatal(err)
	}
	// A dynamic group listed before the static group it refers to waits for a second pass.
	gs := b.Files["broadcast"].Body["groups"].([]any)
	gs[0], gs[1] = gs[1], gs[0]
	f.docs["/api/events/v1/settings"]["volcano1"] = map[string]any{}
	f.colls["/api/broadcast/v1/channels"] = []map[string]any{{"id": "email", "config": map[string]any{}, "daily_quota": 0.0, "rate_per_minute": 1.0, "requires_opt_in": false}}

	got, err := plans(t, s, b, []string{"broadcast", "aviation", "lahar", "gas"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if it := item(got["lahar"], "rivers", "volcano1/Kali Gamma"); it == nil || it.Action != Add {
		t.Fatalf("river: %+v", it)
	}
	if len(f.writes) != 0 {
		t.Fatalf("a dry run wrote %v", f.writes)
	}

	got, err = plans(t, s, b, []string{"broadcast", "aviation", "lahar", "gas"}, true)
	if err != nil {
		t.Fatal(err)
	}
	for area, p := range got {
		for _, it := range p.Items {
			if it.Error != "" {
				t.Errorf("%s %s/%s: %s", area, it.Section, it.Key, it.Error)
			}
		}
	}
	byName := func(coll, name string) map[string]any {
		for _, r := range f.colls[coll] {
			if r["display_name"] == name {
				return r
			}
		}
		t.Fatalf("%s has no %s", coll, name)
		return nil
	}
	tpl := byName("/api/broadcast/v1/templates", "Lahar warning")
	static := byName("/api/broadcast/v1/groups", "Village heads")
	org := byName("/api/broadcast/v1/organisations", "Disaster Office Test")
	river := byName("/api/lahar/v1/rivers", "Kali Gamma")
	warn := river["warning"].(map[string]any)
	if warn["template_id"] != tpl["id"] || !reflect.DeepEqual(warn["group_ids"], []any{static["id"]}) {
		t.Errorf("river warning = %v", warn)
	}
	if river["thresholds"] != nil {
		t.Errorf("thresholds were written although the bundle has none")
	}
	if _, ok := river["volcano_id"]; !ok {
		t.Errorf("volcano_id was not sent on create")
	}
	dyn := byName("/api/broadcast/v1/groups", "Agencies near Volcano 1")["rules"].(map[string]any)
	if !reflect.DeepEqual(dyn["groups"], []any{static["id"]}) || !reflect.DeepEqual(dyn["organisations"], []any{org["id"]}) {
		t.Errorf("dynamic group rules = %v", dyn)
	}
	contact := byName("/api/broadcast/v1/contacts", "Pak Test")
	if contact["organisation_id"] != org["id"] || contact["consent"] == nil {
		t.Errorf("contact = %v", contact)
	}
	if p := byName("/api/lahar/v1/points", "Bridge A"); p["river_id"] != river["id"] {
		t.Errorf("point river_id = %v", p["river_id"])
	}
	if g := byName("/api/lahar/v1/gauges", "Gauge A"); !reflect.DeepEqual(g["river_ids"], []any{river["id"]}) {
		t.Errorf("gauge river_ids = %v", g["river_ids"])
	}
	if r := f.colls["/api/aviation/v1/recipients"][0]; r["broadcast_contact_id"] != contact["id"] {
		t.Errorf("recipient = %v", r)
	}
	if th := f.colls["/api/gas/v1/thresholds"]; len(th) != 1 || th[0]["flux_watch_t_d"] != 500.0 {
		t.Errorf("thresholds = %v", th)
	}
	if !contains(f.writes, "PUT /api/lahar/v1/rivers/"+river["id"].(string)+"/warning") {
		t.Errorf("the warning setup was not written: %v", f.writes)
	}

	f.writes = nil
	got, err = plans(t, s, b, []string{"broadcast", "aviation", "lahar", "gas"}, true)
	if err != nil {
		t.Fatal(err)
	}
	for area, p := range got {
		for _, it := range p.Items {
			if it.Action != Unchanged {
				t.Errorf("second import: %s %s/%s is %s %v", area, it.Section, it.Key, it.Action, it.Changes)
			}
		}
	}
	if len(f.writes) != 0 {
		t.Errorf("second import wrote %v", f.writes)
	}
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

func TestImportChangesOnlyWhatDiffers(t *testing.T) {
	f := newFake()
	f.colls["/api/alarms/v1/teams"] = []map[string]any{{"id": "tm-1", "display_name": "Volcano 1 duty", "description": "old",
		"updated_by": "someone"}}
	f.colls["/api/alarms/v1/rules"] = []map[string]any{{"id": "ru-1", "display_name": "Old rule", "team_id": "tm-1"}}
	s := fakeSiteFor(t, f)
	b, _ := ReadBundle("testdata/bundle")
	got, err := plans(t, s, b, []string{"oncall"}, true)
	if err != nil {
		t.Fatal(err)
	}
	p := got["oncall"]
	if it := item(p, "teams", "Volcano 1 duty"); it.Action != Change || !it.Done {
		t.Errorf("team: %+v", it)
	}
	if it := item(p, "rules", "Old rule"); it.Action != SiteOnly {
		t.Errorf("a rule only on the site: %+v", it)
	}
	if it := item(p, "rules", "Volcano 1 critical"); it.Action != Add || !it.Done {
		t.Errorf("rule: %+v", it)
	}
	var rule map[string]any
	for _, r := range f.colls["/api/alarms/v1/rules"] {
		if r["display_name"] == "Volcano 1 critical" {
			rule = r
		}
	}
	if rule["team_id"] != "tm-1" {
		t.Errorf("rule team_id = %v", rule["team_id"])
	}
	if !contains(f.writes, "PUT /api/alarms/v1/teams/tm-1") || len(f.colls["/api/alarms/v1/rules"]) != 2 {
		t.Errorf("writes: %v", f.writes)
	}
}

func TestStepUpStopsTheImport(t *testing.T) {
	f := newFake()
	f.colls["/api/iam/v1/users"] = []map[string]any{{"email": "ana@example.org", "display_name": "Ana"}}
	f.stepUp["PUT /api/iam/v1/groups/volcano1-analysts/members"] = true
	s := fakeSiteFor(t, f)
	b, _ := ReadBundle("testdata/bundle")
	got, err := plans(t, s, b, []string{"people", "oncall"}, true)
	if !errors.Is(err, ErrStepUp) || !strings.Contains(err.Error(), "sign in again") {
		t.Fatalf("err = %v", err)
	}
	if got["oncall"] != nil {
		t.Error("the import went on to the next area after a step-up refusal")
	}
	p := got["people"]
	if it := item(p, "users", "budi@example.org"); it.Action != Blocked || !strings.Contains(it.Note, "Access") {
		t.Errorf("a person the site lacks: %+v", it)
	}
	if it := item(p, "users", "ana@example.org"); it.Action != Unchanged {
		t.Errorf("display_name is for review only: %+v", it)
	}
	if it := item(p, "bindings", "user:budi@example.org///iam.openkaldera.org/platform/viewer"); it == nil || it.Action != Blocked {
		t.Errorf("a binding of someone the site lacks: %+v", it)
	}
	if strings.Contains(err.Error(), "test-token") {
		t.Error("the token appears in an error")
	}
}

func TestExportNeedsPreciseLocationOrWithholds(t *testing.T) {
	f := newFake()
	f.precise = false
	f.colls["/api/lahar/v1/gauges"] = []map[string]any{{"id": "rg-1", "display_name": "Gauge A", "lon": 100.0, "lat": -7.0,
		"elevation_m": 900.0, "river_ids": []any{}, "active": true, "created_at": "2026-01-01T00:00:00Z"}}
	s := fakeSiteFor(t, f)
	sel, _ := Select([]string{"lahar"})
	dir := t.TempDir()
	if _, err := Export(context.Background(), s, dir, sel, false); !errors.Is(err, ErrNoPreciseLocation) {
		t.Fatalf("err = %v", err)
	}
	problems, err := Export(context.Background(), s, dir, sel, true)
	if err != nil || len(problems) > 0 {
		t.Fatal(err, problems)
	}
	b, err := ReadBundle(dir)
	if err != nil {
		t.Fatal(err)
	}
	lf := b.Files["lahar"]
	g := recs(b, "lahar", "gauges")[0]
	if lf.Locations != LocationsWithheld || g["lon"] != nil || g["created_at"] != nil || g["display_name"] != "Gauge A" {
		t.Fatalf("withheld export: %s %v", lf.Locations, g)
	}

	// Importing it leaves the site's coordinates alone and cannot add a gauge.
	g["active"] = false
	lf.Body["gauges"] = append(lf.Body["gauges"].([]any), map[string]any{"display_name": "Gauge B", "rivers": []any{}})
	got, err := plans(t, s, b, []string{"lahar"}, true)
	if err != nil {
		t.Fatal(err)
	}
	if it := item(got["lahar"], "gauges", "Gauge B"); it.Action != Blocked {
		t.Errorf("new gauge without coordinates: %+v", it)
	}
	if it := item(got["lahar"], "gauges", "Gauge A"); it.Action != Change || !it.Done {
		t.Errorf("gauge A: %+v", it)
	}
	if g := f.colls["/api/lahar/v1/gauges"][0]; g["lon"] != 100.0 || g["active"] != false {
		t.Errorf("site gauge = %v", g)
	}
}

func TestSettingsDocumentsGoThroughTheServiceImport(t *testing.T) {
	f := newFake()
	f.docs["/api/events/v1/settings"]["volcano1"] = map[string]any{"display_name": "Old"}
	f.docs["/api/events/v1/settings"]["othervolcano"] = map[string]any{"display_name": "Other Volcano"}
	s := fakeSiteFor(t, f)
	b, _ := ReadBundle("testdata/bundle")
	got, err := plans(t, s, b, []string{"volcanoes"}, false)
	if err != nil {
		t.Fatal(err)
	}
	p := got["volcanoes"]
	if it := item(p, "scopes", "volcano1"); it.Action != Change || len(it.Changes) == 0 {
		t.Errorf("volcano1: %+v", it)
	}
	if it := item(p, "scopes", "othervolcano"); it.Action != SiteOnly {
		t.Errorf("othervolcano: %+v", it)
	}
	if contains(f.writes, "POST /api/events/v1/settings/import") {
		t.Error("a dry run imported")
	}
	if _, err := plans(t, s, b, []string{"volcanoes"}, true); err != nil {
		t.Fatal(err)
	}
	if !contains(f.writes, "POST /api/events/v1/settings/import") {
		t.Errorf("writes: %v", f.writes)
	}
}

func TestExportRoundTripsThroughImport(t *testing.T) {
	f := newFake()
	f.colls["/api/iam/v1/users"] = []map[string]any{{"email": "ana@example.org", "display_name": "Ana", "mfa_enrolled": true}}
	f.colls["/api/iam/v1/groups"] = []map[string]any{{"id": "g1", "display_name": "G", "members": []any{
		map[string]any{"user": "ana@example.org", "expires_at": nil},
		map[string]any{"user": "old@example.org", "expires_at": "2020-01-01T00:00:00Z"}}}}
	f.colls["/api/iam/v1/bindings"] = []map[string]any{
		{"principal": "group:g1", "resource": "//registry.openkaldera.org/volcanoes/volcano1", "role": "analyst"},
		{"principal": "user:ana@example.org", "resource": "//iam.openkaldera.org/platform", "role": "viewer", "valid_until": "2020-01-01T00:00:00Z"}}
	s := fakeSiteFor(t, f)
	sel, _ := Select([]string{"people"})
	dir := t.TempDir()
	if _, err := Export(context.Background(), s, dir, sel, false); err != nil {
		t.Fatal(err)
	}
	b, err := ReadBundle(dir)
	if err != nil {
		t.Fatal(err)
	}
	if m := recs(b, "people", "groups")[0]["members"].([]any); len(m) != 1 {
		t.Errorf("expired members were exported: %v", m)
	}
	if bs := recs(b, "people", "bindings"); len(bs) != 1 || bs[0]["principal"] != "group:g1" {
		t.Errorf("bindings = %v", bs)
	}
	if _, ok := recs(b, "people", "users")[0]["mfa_enrolled"]; ok {
		t.Error("a server-managed field was exported")
	}
	got, err := plans(t, NewSite(s.C), b, []string{"people"}, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range got["people"].Items {
		if it.Action != Unchanged {
			t.Errorf("%s/%s: %s %v", it.Section, it.Key, it.Action, it.Changes)
		}
	}
}

func TestVersionedSettingsAndTheirStepUp(t *testing.T) {
	f := newFake()
	f.single["/api/iam/v1/settings"] = map[string]any{"version": 3.0, "settings": map[string]any{
		"observatory": map[string]any{"name": "Old name"}, "security": map[string]any{"mfa": "optional"}}}
	s := fakeSiteFor(t, f)
	b := &Bundle{Files: map[string]*File{"platform": {Area: "platform", Body: map[string]any{"settings": map[string]any{
		"observatory": map[string]any{"name": "New name"}, "security": map[string]any{"mfa": "optional"}}}}}}
	if _, err := plans(t, s, b, []string{"platform"}, true); err != nil {
		t.Fatal(err)
	}
	got := f.single["/api/iam/v1/settings"]
	if got["version"] != 3.0 || got["settings"].(map[string]any)["observatory"].(map[string]any)["name"] != "New name" {
		t.Fatalf("PUT body = %v", got)
	}
	f.stepUp["PUT /api/iam/v1/settings"] = true
	b.Files["platform"].Body["settings"].(map[string]any)["security"] = map[string]any{"mfa": "required"}
	if _, err := plans(t, NewSite(s.C), b, []string{"platform"}, true); !StepUp(err) {
		t.Fatalf("err = %v", err)
	}
}
