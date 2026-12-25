package authz

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

const contractDir = "../../../contracts/authz"

// model.json is compiled from model.fga by scripts/tools/authz-model.sh; both must declare the same types and relations.
func TestCompiledModelMatchesSource(t *testing.T) {
	src, err := os.ReadFile(filepath.Join(contractDir, "model.fga"))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{}
	typ := ""
	typeRe := regexp.MustCompile(`^type (\w+)`)
	relRe := regexp.MustCompile(`^\s+define (\w+):`)
	for _, line := range strings.Split(string(src), "\n") {
		if m := typeRe.FindStringSubmatch(line); m != nil {
			typ = m[1]
			want[typ] = true
		} else if m := relRe.FindStringSubmatch(line); m != nil {
			want[typ+"#"+m[1]] = true
		}
	}
	got := map[string]bool{}
	for _, ty := range DefaultModel.Types() {
		got[ty] = true
		for _, r := range DefaultModel.Relations(ty) {
			got[ty+"#"+r] = true
		}
	}
	for k := range want {
		if !got[k] {
			t.Errorf("%s is in model.fga but not in model.json: run scripts/tools/authz-model.sh", k)
		}
	}
	for k := range got {
		if !want[k] {
			t.Errorf("%s is in model.json but not in model.fga: run scripts/tools/authz-model.sh", k)
		}
	}
}

type yamlTuple struct {
	User      string `yaml:"user"`
	Relation  string `yaml:"relation"`
	Object    string `yaml:"object"`
	Condition *struct {
		Name    string            `yaml:"name"`
		Context map[string]string `yaml:"context"`
	} `yaml:"condition"`
}

type modelTests struct {
	Tuples []yamlTuple `yaml:"tuples"`
	Tests  []struct {
		Name   string      `yaml:"name"`
		Tuples []yamlTuple `yaml:"tuples"`
		Check  []struct {
			User       string            `yaml:"user"`
			Object     string            `yaml:"object"`
			Context    map[string]string `yaml:"context"`
			Assertions map[string]bool   `yaml:"assertions"`
		} `yaml:"check"`
		ListObjects []struct {
			User       string              `yaml:"user"`
			Type       string              `yaml:"type"`
			Context    map[string]string   `yaml:"context"`
			Assertions map[string][]string `yaml:"assertions"`
		} `yaml:"list_objects"`
	} `yaml:"tests"`
}

func (y yamlTuple) tuple(t *testing.T) Tuple {
	tu := Tuple{User: y.User, Relation: y.Relation, Object: y.Object}
	if y.Condition != nil {
		v, err := time.Parse(time.RFC3339, y.Condition.Context["valid_until"])
		if y.Condition.Name != "valid_until" || err != nil {
			t.Fatalf("unsupported condition %+v", y.Condition)
		}
		tu.ValidUntil = &v
	}
	return tu
}

// runModelTests runs contracts/authz/*.fga.yaml against backends made by newBackend, which must evaluate conditions
// at *now.
func runModelTests(t *testing.T, newBackend func(t *testing.T, tuples []Tuple, now *time.Time) Backend) {
	files, _ := filepath.Glob(filepath.Join(contractDir, "*.fga.yaml"))
	if len(files) == 0 {
		t.Fatal("no model tests found")
	}
	ctx := context.Background()
	for _, file := range files {
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var mt modelTests
		if err := yaml.Unmarshal(b, &mt); err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		for _, tc := range mt.Tests {
			t.Run(filepath.Base(file)+"/"+tc.Name, func(t *testing.T) {
				var tuples []Tuple
				for _, y := range append(append([]yamlTuple{}, mt.Tuples...), tc.Tuples...) {
					tuples = append(tuples, y.tuple(t))
				}
				now := time.Now()
				be := newBackend(t, tuples, &now)
				at := func(c map[string]string) {
					now = time.Now()
					if s := c["current_time"]; s != "" {
						v, err := time.Parse(time.RFC3339, s)
						if err != nil {
							t.Fatal(err)
						}
						now = v
					}
				}
				for _, c := range tc.Check {
					at(c.Context)
					for rel, want := range c.Assertions {
						got, err := be.Check(ctx, Query{User: c.User, Relation: rel, Object: c.Object})
						if err != nil || got != want {
							t.Errorf("%s %s#%s = %v, %v; want %v", c.User, c.Object, rel, got, err, want)
						}
					}
				}
				for _, l := range tc.ListObjects {
					at(l.Context)
					for rel, want := range l.Assertions {
						got, err := be.ListObjects(ctx, l.User, rel, l.Type)
						sort.Strings(got)
						sort.Strings(want)
						if err != nil || strings.Join(got, ",") != strings.Join(want, ",") {
							t.Errorf("%s list %s#%s = %v, %v; want %v", l.User, l.Type, rel, got, err, want)
						}
					}
				}
			})
		}
	}
}

func TestModelOnFake(t *testing.T) {
	runModelTests(t, func(t *testing.T, tuples []Tuple, now *time.Time) Backend {
		f := NewFake(tuples...)
		f.Now = func() time.Time { return *now }
		return f
	})
}

func TestFakeRefusesWhatTheModelRefuses(t *testing.T) {
	f := NewFake()
	ctx := context.Background()
	until := time.Now().Add(time.Hour)
	for _, bad := range []Tuple{
		{User: "user:a@x.test", Relation: "device", Object: "station:ST01"},
		{User: "service:rsam", Relation: "admin", Object: "platform:kaldera"},
		{User: "user:*", Relation: "owner", Object: "station:ST01"},
		{User: "user:a@x.test", Relation: "nope", Object: "station:ST01"},
		{User: "user:a@x.test", Relation: "viewer", Object: "planet:earth"},
		{User: "user:a@x.test", Relation: "viewer", Object: "station:"},
		{User: "device:ST01", Relation: "device", Object: "station:ST01", ValidUntil: &until},
		{User: "user:a@x.test", Relation: "author", Object: "event:e1", ValidUntil: &until},
	} {
		if err := f.Write(ctx, []Tuple{bad}, nil); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	ok := []Tuple{
		{User: "user:a@x.test", Relation: "viewer", Object: "station:ST01", ValidUntil: &until},
		{User: "group:g#member", Relation: "viewer", Object: "station:ST01"},
		{User: "user:*", Relation: "viewer", Object: "station:ST02"},
	}
	if err := f.Write(ctx, ok, nil); err != nil {
		t.Fatal(err)
	}
	if err := f.Write(ctx, ok, nil); err != nil {
		t.Fatalf("writing again: %v", err)
	}
	if err := f.Write(ctx, nil, []Tuple{{User: "user:nobody@x.test", Relation: "viewer", Object: "station:ST01"}}); err != nil {
		t.Fatalf("deleting a missing tuple: %v", err)
	}
	if err := f.Write(ctx, ok[:1], ok[:1]); err == nil {
		t.Error("the same tuple written and deleted at once")
	}
}

func TestSources(t *testing.T) {
	has := func(srcs []Source, typ, rel string) bool {
		for _, s := range srcs {
			if s.Type == typ && s.Relation == rel {
				return true
			}
		}
		return false
	}
	st := DefaultModel.Sources("stream", "viewer")
	for _, want := range [][2]string{{"stream", "viewer"}, {"station", "operator"}, {"volcano", "viewer"}, {"platform", "admin"}, {"platform", "viewer"}} {
		if !has(st, want[0], want[1]) {
			t.Errorf("stream viewer: no source %v in %v", want, st)
		}
	}
	if has(st, "station", "device") || has(st, "platform", "app_user") {
		t.Errorf("stream viewer from a narrow relation: %v", st)
	}
	cat := DefaultModel.Sources("catalogue", "viewer")
	if has(cat, "platform", "viewer") || !has(cat, "platform", "admin") || !has(cat, "platform", "measurer") {
		t.Errorf("catalogue viewer: %v", cat)
	}
	if g := DefaultModel.Grantable("catalogue"); strings.Join(g, ",") != "analyst,classifier,locator,measurer,owner,reviewer,viewer" {
		t.Errorf("grantable on a catalogue: %v", g)
	}
}
