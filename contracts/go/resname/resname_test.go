package resname

import (
	"errors"
	"testing"
)

func TestBuildParseObject(t *testing.T) {
	for _, c := range []struct {
		typ    string
		ids    []string
		name   string
		object string
	}{
		{"platform", nil, "//iam.openkaldera.org/platform", "platform:kaldera"},
		{"user", []string{"ana@x.test"}, "//iam.openkaldera.org/users/ana@x.test", "user:ana@x.test"},
		{"station", []string{"v1", "ST01"}, "//registry.openkaldera.org/volcanoes/v1/stations/ST01", "station:ST01"},
		{"station", []string{"-", "ST01"}, "//registry.openkaldera.org/volcanoes/-/stations/ST01", "station:ST01"},
		{"stream", []string{"-", "ST01", "XX_ST01_00_H_H_Z"}, "//registry.openkaldera.org/volcanoes/-/stations/ST01/streams/XX_ST01_00_H_H_Z", "stream:XX_ST01_00_H_H_Z"},
		{"stream", []string{"v1", "ST01", "XX_ST01_00_H_H_Z"}, "//registry.openkaldera.org/volcanoes/v1/stations/ST01/streams/XX_ST01_00_H_H_Z", "stream:XX_ST01_00_H_H_Z"},
		{"event", []string{"main", "0193a6f2-7c1e-7f00-8000-000000000001"}, "//events.openkaldera.org/catalogues/main/events/0193a6f2-7c1e-7f00-8000-000000000001", "event:0193a6f2-7c1e-7f00-8000-000000000001"},
		{"desired_state", []string{"ST01"}, "//device.openkaldera.org/stations/ST01/desiredState", "station:ST01"},
		{"agent_release", []string{"standard", "1.2.3", "linux-arm64"}, "//fleet.openkaldera.org/flavors/standard/releases/1.2.3/platforms/linux-arm64", "release:agent/standard/1.2.3/linux-arm64"},
		{"program_release", []string{"tiltd", "1.0.0", "linux-arm64"}, "//fleet.openkaldera.org/programs/tiltd/releases/1.0.0/platforms/linux-arm64", "release:program/tiltd/1.0.0/linux-arm64"},
		{"access_grant", []string{"ag-5a78c683f98636f2"}, "//access.openkaldera.org/grants/ag-5a78c683f98636f2", ""},
	} {
		name, err := Build(c.typ, c.ids...)
		if err != nil || name != c.name {
			t.Errorf("Build(%s, %v) = %q, %v; want %q", c.typ, c.ids, name, err, c.name)
			continue
		}
		n, err := Parse(name)
		if err != nil || n.Type.Name != c.typ || n.String() != name {
			t.Errorf("Parse(%q) = %+v, %v", name, n, err)
			continue
		}
		obj, err := n.Object()
		if c.object == "" {
			if !errors.Is(err, ErrNoObject) {
				t.Errorf("%s: object %q, %v; want none", c.typ, obj, err)
			}
			continue
		}
		if err != nil || obj != c.object {
			t.Errorf("%s: object %q, %v; want %q", c.typ, obj, err, c.object)
		}
	}
	if n, _ := Parse("//registry.openkaldera.org/volcanoes/v1/stations/ST01"); n.ID("volcano") != "v1" || n.ID("station") != "ST01" || n.ID("nope") != "" {
		t.Errorf("ID: %+v", n)
	}
}

func TestRejects(t *testing.T) {
	for _, name := range []string{
		"",
		"registry.openkaldera.org/volcanoes/v1",
		"//registry.example.org/volcanoes/v1",
		"//registry.openkaldera.org/volcanoes",
		"//registry.openkaldera.org/planets/v1",
		"//registry.openkaldera.org/volcanoes/v1/stations/FDSN:ST01",
		"//registry.openkaldera.org/volcanoes/v1/stations/",
		"//nosuch.openkaldera.org/volcanoes/v1",
	} {
		if _, err := Parse(name); err == nil {
			t.Errorf("Parse(%q) accepted", name)
		}
	}
	for _, c := range [][]string{{"station", "v1"}, {"station", "v1", "ST01", "x"}, {"station", "v1", "a/b"}, {"station", "v1", "a#b"}, {"nosuch", "x"}} {
		if _, err := Build(c[0], c[1:]...); err == nil {
			t.Errorf("Build(%v) accepted", c)
		}
	}
	if Platform != "//iam.openkaldera.org/platform" {
		t.Errorf("Platform = %q", Platform)
	}
}
