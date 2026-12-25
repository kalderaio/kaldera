package sitedata

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const localBundle = "../../../deploy/local/sitedata"

// The local demo's bundle holds the settings documents the services seed from; it must say the same and be valid.
// SITEDATA_UPDATE=1 rewrites it from the seed files.
func TestLocalBundleMatchesSeeds(t *testing.T) {
	seeds := "../../../deploy/local/config/"
	var files []*File
	for _, s := range []struct{ area, file string }{
		{"volcanoes", "events.json"}, {"criteria", "alarms-criteria.json"}, {"deformation", "deformation.json"},
		{"infrasound", "infrasound.json"}, {"thermal", "thermal.json"},
	} {
		var seed map[string]any
		raw, err := os.ReadFile(seeds + s.file)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &seed); err != nil {
			t.Fatal(err)
		}
		f := &File{Area: s.area, Kind: seed["kind"].(string), Body: map[string]any{}}
		for _, sec := range AreaByName(s.area).Sections() {
			if v, ok := seed[sec.Name]; ok {
				f.Body[sec.Name] = v
			}
		}
		if r := AreaByName(s.area).Restricted(); len(r) > 0 {
			f.Locations, f.Restricted = LocationsIncluded, r
		}
		files = append(files, f)
	}
	if os.Getenv("SITEDATA_UPDATE") == "1" {
		if err := WriteBundle(localBundle, Manifest{}, files); err != nil {
			t.Fatal(err)
		}
	}
	b, err := ReadBundle(localBundle)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		got := b.Files[f.Area]
		if got == nil || !reflect.DeepEqual(plain(got.Body), plain(f.Body)) {
			t.Errorf("%s.yaml differs from its seed file; run SITEDATA_UPDATE=1 go test ./internal/sitedata", f.Area)
		}
	}
	if errs := Validate(b); len(errs) > 0 {
		t.Errorf("local bundle: %v", errs)
	}
}

// Every bundle kept in the repository passes validation.
func TestRepositoryBundlesAreValid(t *testing.T) {
	var dirs []string
	_ = filepath.WalkDir("../../../deploy", func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && d.Name() == manifestFile && strings.Contains(p, "sitedata") {
			dirs = append(dirs, filepath.Dir(p))
		}
		return nil
	})
	dirs = append(dirs, "testdata/bundle")
	for _, d := range dirs {
		b, err := ReadBundle(d)
		if err != nil {
			t.Errorf("%s: %v", d, err)
			continue
		}
		for _, e := range Validate(b) {
			t.Errorf("%s: %s", d, e)
		}
	}
}

func TestEncodeReadRoundTrip(t *testing.T) {
	b, err := ReadBundle("testdata/bundle")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	var files []*File
	for _, a := range Areas() {
		if f := b.Files[a.Name()]; f != nil {
			files = append(files, f)
		}
	}
	if err := WriteBundle(dir, b.Manifest, files); err != nil {
		t.Fatal(err)
	}
	again, err := ReadBundle(dir)
	if err != nil {
		t.Fatal(err)
	}
	for name, f := range b.Files {
		if !reflect.DeepEqual(f, again.Files[name]) {
			t.Errorf("%s changed in a round trip", name)
		}
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "lahar.yaml"))
	if !bytes.HasPrefix(raw, []byte("area: lahar\nlocations: included")) {
		t.Errorf("lahar.yaml does not start with its header:\n%s", raw[:min(len(raw), 200)])
	}
	// Key fields come first, in the collection's order.
	if i, j := bytes.Index(raw, []byte("volcano_id: volcano1")), bytes.Index(raw, []byte("display_name: Kali Gamma")); i < 0 || j < i {
		t.Errorf("rivers do not list volcano_id before display_name")
	}
}

func TestTimestampsStayStrings(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "x.yaml"), []byte("area: oncall\nteams:\n- display_name: A\n  rotation: {anchor: 2026-01-05T00:00:00+07:00, order: [a@b.c]}\n"), 0o644)
	f, err := readFile(filepath.Join(dir, "x.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	recs, _ := f.records("teams")
	if got := recs[0]["rotation"].(map[string]any)["anchor"]; got != "2026-01-05T00:00:00+07:00" {
		t.Fatalf("anchor = %#v", got)
	}
}

func TestValidateFindsProblems(t *testing.T) {
	b, err := ReadBundle("testdata/bundle")
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name string
		edit func(b *Bundle)
		want string
	}{
		{"unknown field", func(b *Bundle) { recs(b, "lahar", "rivers")[0]["colour"] = "red" }, `unknown field "colour"`},
		{"duplicate key", func(b *Bundle) {
			l := b.Files["oncall"].Body["teams"].([]any)
			b.Files["oncall"].Body["teams"] = append(l, plain(l[0]))
		}, "appears twice"},
		{"missing key", func(b *Bundle) { delete(recs(b, "gas", "instruments")[0], "id") }, "id is required"},
		{"dangling reference", func(b *Bundle) { recs(b, "lahar", "points")[0]["river"] = "volcano1/Kali Nowhere" }, `river "volcano1/Kali Nowhere" is not in the bundle`},
		{"reference across areas", func(b *Bundle) {
			recs(b, "lahar", "rivers")[0]["warning"].(map[string]any)["template"] = "No such template"
		}, `warning.template "No such template" is not in the bundle`},
		{"credential", func(b *Bundle) { recs(b, "broadcast", "channels")[0]["config"].(map[string]any)["smtp_password"] = "x" }, "credentials are never kept"},
		{"withheld with coordinates", func(b *Bundle) { b.Files["lahar"].Locations = LocationsWithheld }, "gauges[].lon is present although locations are withheld"},
		{"unmarked coordinates", func(b *Bundle) { b.Files["gas"].Restricted = nil }, "restricted must list"},
		{"volcano document", func(b *Bundle) {
			b.Files["volcanoes"].Body["scopes"].(map[string]any)["volcano1"].(map[string]any)["magnitud"] = 1
		}, "volcano1"},
		{"unknown section", func(b *Bundle) { b.Files["people"].Body["roles"] = []any{} }, `unknown section "roles"`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			b, _ := ReadBundle("testdata/bundle")
			c.edit(b)
			errs := Validate(b)
			if !slices.ContainsFunc(errs, func(e string) bool { return strings.Contains(e, c.want) }) {
				t.Errorf("want an error with %q, got %v", c.want, errs)
			}
		})
	}
	if errs := Validate(b); len(errs) > 0 {
		t.Errorf("the test bundle itself: %v", errs)
	}
}

func recs(b *Bundle, area, section string) []map[string]any {
	r, _ := b.Files[area].records(section)
	return r
}

func TestReadBundleRefusesStrayFiles(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, manifestFile), []byte("format: "+Format+"\nareas: []\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "lahar.yaml"), []byte("area: lahar\n"), 0o644)
	if _, err := ReadBundle(dir); err == nil || !strings.Contains(err.Error(), "not listed") {
		t.Fatalf("err = %v", err)
	}
	os.WriteFile(filepath.Join(dir, manifestFile), []byte("format: other/v9\nareas: []\n"), 0o644)
	if _, err := ReadBundle(dir); err == nil {
		t.Fatal("a foreign format was read")
	}
}

func TestPaths(t *testing.T) {
	v := plainMap(map[string]any{
		"variants": []any{map[string]any{"language": "id", "whatsapp_reason": "x"}, map[string]any{"language": "en"}},
		"consent":  map[string]any{"sms": map[string]any{"status": "opted_in", "at": "t"}},
	})
	deletePath(v, "variants[].whatsapp_reason")
	deletePath(v, "consent.*.at")
	if hasPath(v, "variants[].whatsapp_reason") || hasPath(v, "consent.*.at") || !hasPath(v, "consent.*.status") {
		t.Fatalf("paths: %v", v)
	}
	if topField("thresholds.flow.watch") != "thresholds" || topField("members[2].user") != "members" {
		t.Fatal("topField")
	}
	if !matchesAny("scopes.routing.channels.ops.secret", []string{"scopes.*.channels.*.secret"}) {
		t.Fatal("matchesAny")
	}
}
