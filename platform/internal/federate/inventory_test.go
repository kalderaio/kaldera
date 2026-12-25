package federate

import (
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

func inv(net string, stations ...string) *inventory.Inventory {
	n := inventory.Network{Code: net}
	for _, s := range stations {
		n.Stations = append(n.Stations, inventory.Station{Code: s})
	}
	return &inventory.Inventory{Networks: []inventory.Network{n}}
}

func TestMerge(t *testing.T) {
	base := inv("XX", "ST01")
	fetched := map[string]*inventory.Inventory{
		"id-obs1": {Networks: []inventory.Network{{Code: "YY", Stations: []inventory.Station{{Code: "STN01"}, {Code: "STN03"}}},
			{Code: "XX", Stations: []inventory.Station{{Code: "ST01"}}}}},
	}
	// id-obs2 is unreachable now; the last merge had one of its stations.
	previous := &inventory.Inventory{Networks: []inventory.Network{{Code: "YY", Stations: []inventory.Station{{Code: "STN04", HomeRegion: "id-obs2"}}}}}
	out, warnings := Merge(base, fetched, previous, []string{"id-obs2", "id-obs1"})
	home := map[string]string{}
	for _, n := range out.Networks {
		for _, s := range n.Stations {
			home[n.Code+"."+s.Code] = s.HomeRegion
		}
	}
	want := map[string]string{"XX.ST01": "", "YY.STN01": "id-obs1", "YY.STN03": "id-obs1", "YY.STN04": "id-obs2"}
	if len(home) != len(want) {
		t.Fatalf("stations: %v", home)
	}
	for k, v := range want {
		if home[k] != v {
			t.Errorf("%s home %q, want %q", k, home[k], v)
		}
	}
	if len(warnings) != 1 || !strings.Contains(warnings[0], "XX.ST01") {
		t.Fatalf("warnings: %v", warnings)
	}
	if Changed(out, out) {
		t.Fatal("identical inventories reported as changed")
	}
	// The base is not modified.
	if base.Networks[0].Stations[0].HomeRegion != "" || len(base.Networks) != 1 {
		t.Fatal("base modified")
	}
}
