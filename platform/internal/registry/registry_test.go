package registry

import (
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func fixture() *wire.NetworkDocument {
	geo := func(lon, lat float64) wire.Placement { return wire.Placement{Kind: wire.PlaceGeo, Lon: lon, Lat: lat} }
	return &wire.NetworkDocument{
		Organization: wire.Organization{ID: "org"},
		Units:        []wire.OrgUnit{{ID: "u", DisplayName: "Obs", Kind: "observatory", OrganizationID: "org", VolcanoIDs: []string{"v"}}},
		Volcanoes: []wire.Volcano{
			{ID: "v", Placement: geo(100.4, -7.5), Classification: wire.ClassPublic},
			{ID: "v2", Placement: geo(98.4, 3.2), Classification: wire.ClassPublic},
		},
		Networks: []wire.Network{
			{ID: "n", Code: "XX", VolcanoIDs: []string{"v"}, Classification: wire.ClassInternal},
			{ID: "n2", Code: "OT", VolcanoIDs: []string{"v2"}, Classification: wire.ClassInternal},
		},
		Sites: []wire.Site{
			{ID: "office", Kind: wire.SiteOffice, DisplayName: "Office", Roles: []string{wire.RoleOperationsCentre, wire.RoleDataCentre},
				Monitors: []string{"v"}, OwnerUnitID: "u", Placement: geo(100.38, -7.78), Classification: wire.ClassInternal},
			{ID: "room", Kind: wire.SiteRoom, DisplayName: "Server room", ParentID: "office", Plan: &wire.RoomPlan{WidthM: 4, DepthM: 7},
				Placement: wire.Placement{Kind: wire.PlaceRoom}, Classification: wire.ClassRestricted},
			{ID: "post", Kind: wire.SitePost, DisplayName: "Post", Roles: []string{wire.RoleStaffedPost, wire.RoleVisualObservation, wire.RoleTelemetryHub},
				Monitors: []string{"v"}, Placement: geo(100.38, -7.53), Classification: wire.ClassRestricted},
			{ID: "s1", Kind: wire.SiteStation, DisplayName: "Summit", Roles: []string{wire.RoleInstrumentHost}, NetworkCode: "XX", Code: "ST01",
				Monitors: []string{"v"}, Placement: geo(100.43, -7.54), Classification: wire.ClassRestricted},
			{ID: "s2", Kind: wire.SiteStation, DisplayName: "Other", Roles: []string{wire.RoleInstrumentHost}, NetworkCode: "OT", Code: "ST09",
				Monitors: []string{"v2"}, Placement: geo(98.44, 3.15), Classification: wire.ClassInternal},
		},
		Instruments:    []wire.Instrument{{ID: "i1", SiteID: "s1", Placement: wire.Placement{Kind: wire.PlaceLocal}}, {ID: "i2", SiteID: "s2", Placement: wire.Placement{Kind: wire.PlaceLocal}}},
		SensorChannels: []wire.SensorChannel{{ID: "c1", InstrumentID: "i1", Code: "HHZ", Unit: "count", SampleRateHz: 100}, {ID: "c2", InstrumentID: "i2", Code: "HHZ", Unit: "count", SampleRateHz: 100}},
		Links: []wire.Link{
			{ID: "l1", Kind: "radio", FromSiteID: "s1", ToSiteID: "post"},
			{ID: "l2", Kind: "radio", FromSiteID: "post", ToSiteID: "office"},
		},
		Assets: []wire.Asset{{ID: "a1", Model: "srv", Lifecycle: "installed", SiteID: "room", Placement: wire.Placement{Kind: wire.PlaceRoom, X: 1, Y: 1}}},
	}
}

func TestValidateAcceptsConsistentDocument(t *testing.T) {
	if err := Validate(fixture()); err != nil {
		t.Fatal(err)
	}
}

func TestValidateRejectsBrokenReferences(t *testing.T) {
	cases := map[string]func(d *wire.NetworkDocument){
		"instrument on unknown site": func(d *wire.NetworkDocument) { d.Instruments[0].SiteID = "nope" },
		"duplicate station code":     func(d *wire.NetworkDocument) { d.Sites[4].NetworkCode = "XX"; d.Sites[4].Code = "ST01" },
		"bad latitude":               func(d *wire.NetworkDocument) { d.Sites[3].Placement.Lat = 120 },
		"unknown classification":     func(d *wire.NetworkDocument) { d.Sites[3].Classification = "secret" },
		"duplicate id across kinds":  func(d *wire.NetworkDocument) { d.Instruments[0].ID = "s1" },
		"channel without unit":       func(d *wire.NetworkDocument) { d.SensorChannels[0].Unit = "" },
	}
	for name, mutate := range cases {
		d := fixture()
		mutate(d)
		if err := Validate(d); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// Kinds and roles are validated; a site's behaviour comes from its roles.
func TestValidateRolesAndKinds(t *testing.T) {
	cases := map[string]func(d *wire.NetworkDocument){
		"unknown role":                 func(d *wire.NetworkDocument) { d.Sites[2].Roles = append(d.Sites[2].Roles, "canteen") },
		"role listed twice":            func(d *wire.NetworkDocument) { d.Sites[2].Roles = append(d.Sites[2].Roles, wire.RoleStaffedPost) },
		"unknown kind":                 func(d *wire.NetworkDocument) { d.Sites[2].Kind = "castle" },
		"station without host role":    func(d *wire.NetworkDocument) { d.Sites[3].Roles = nil },
		"station without code":         func(d *wire.NetworkDocument) { d.Sites[3].Code = "" },
		"post with FDSN code":          func(d *wire.NetworkDocument) { d.Sites[2].Code = "POST" },
		"station in unknown network":   func(d *wire.NetworkDocument) { d.Sites[3].NetworkCode = "ZZ" },
		"monitors a non-volcano":       func(d *wire.NetworkDocument) { d.Sites[2].Monitors = []string{"office"} },
		"owner is not a unit":          func(d *wire.NetworkDocument) { d.Sites[0].OwnerUnitID = "org" },
		"unit in another organization": func(d *wire.NetworkDocument) { d.Units[0].OrganizationID = "other" },
		"site without name":            func(d *wire.NetworkDocument) { d.Sites[2].DisplayName = " " },
	}
	for name, mutate := range cases {
		d := fixture()
		mutate(d)
		if err := Validate(d); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestValidateRoomParentRules(t *testing.T) {
	cases := map[string]func(d *wire.NetworkDocument){
		"room without parent":     func(d *wire.NetworkDocument) { d.Sites[1].ParentID = "" },
		"room inside a station":   func(d *wire.NetworkDocument) { d.Sites[1].ParentID = "s1" },
		"room without plan":       func(d *wire.NetworkDocument) { d.Sites[1].Plan = nil },
		"room with empty plan":    func(d *wire.NetworkDocument) { d.Sites[1].Plan.WidthM = 0 },
		"room with geo placement": func(d *wire.NetworkDocument) { d.Sites[1].Placement = d.Sites[0].Placement },
		"post with a parent":      func(d *wire.NetworkDocument) { d.Sites[2].ParentID = "office" },
		"office with a plan":      func(d *wire.NetworkDocument) { d.Sites[0].Plan = &wire.RoomPlan{WidthM: 1, DepthM: 1} },
		"asset in room, local":    func(d *wire.NetworkDocument) { d.Assets[0].Placement.Kind = wire.PlaceLocal },
		"asset at post, room":     func(d *wire.NetworkDocument) { d.Assets[0].SiteID = "post" },
		"asset in store and a site": func(d *wire.NetworkDocument) {
			d.Assets[0].Placement = wire.Placement{Kind: wire.PlaceStorage, Store: "B"}
		},
	}
	for name, mutate := range cases {
		d := fixture()
		mutate(d)
		if err := Validate(d); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestValidateLinkEndpoints(t *testing.T) {
	cases := map[string]func(d *wire.NetworkDocument){
		"unknown endpoint": func(d *wire.NetworkDocument) { d.Links[0].ToSiteID = "nope" },
		"same endpoints":   func(d *wire.NetworkDocument) { d.Links[0].ToSiteID = "s1" },
		"ends at a room":   func(d *wire.NetworkDocument) { d.Links[1].ToSiteID = "room" },
		"unknown kind":     func(d *wire.NetworkDocument) { d.Links[0].Kind = "pigeon" },
		"ends at a volcano": func(d *wire.NetworkDocument) {
			d.Links[0].ToSiteID = "v"
		},
		"probe without port": func(d *wire.NetworkDocument) { d.Links[0].Probe = &wire.LinkProbe{Target: "10.20.3.1"} },
		"bad SNMP address":   func(d *wire.NetworkDocument) { d.Links[0].Probe = &wire.LinkProbe{Target: "10.20.3.1:80", SNMP: "x"} },
	}
	for name, mutate := range cases {
		d := fixture()
		mutate(d)
		if err := Validate(d); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestVisibleRedactsRestrictedGeographyAndFiltersNetworks(t *testing.T) {
	d := fixture()

	// A viewer of the volcano sees its stations, but not their restricted location.
	v := Visible(d, viewerOf(t, d, "volcano:v"))
	ids := map[string]wire.Site{}
	for _, s := range v.Sites {
		ids[s.ID] = s
	}
	if _, ok := ids["s2"]; ok {
		t.Fatal("a station of another network is visible")
	}
	if s1, ok := ids["s1"]; !ok || s1.Placement.Kind != Redacted {
		t.Fatalf("restricted station: %+v", s1)
	}
	if len(v.Instruments) != 1 || len(v.SensorChannels) != 1 {
		t.Fatalf("instruments of hidden sites leaked: %d %d", len(v.Instruments), len(v.SensorChannels))
	}
	if v.Volcanoes[0].Placement.Kind != wire.PlaceGeo {
		t.Fatalf("public volcano redacted")
	}

	// A precise_location_reader sees the location; a viewer of the platform sees every station.
	g := Visible(d, Caller{All: true, Precise: true})
	if len(g.Sites) != 5 || g.Sites[3].Placement.Kind != wire.PlaceGeo {
		t.Fatalf("full caller: sites=%d placement=%+v", len(g.Sites), g.Sites[3].Placement)
	}
	if d.Sites[3].Placement.Kind != wire.PlaceGeo {
		t.Fatal("Visible modified its input")
	}
}

// Posts hold people: their location is restricted, and they are visible only to callers whose networks cover a
// volcano the post monitors. Rooms follow their parent.
func TestVisibleFiltersPostsAndRooms(t *testing.T) {
	d := fixture()
	v := Visible(d, viewerOf(t, d, "volcano:v"))
	byID := map[string]wire.Site{}
	for _, s := range v.Sites {
		byID[s.ID] = s
	}
	post, ok := byID["post"]
	if !ok || post.Placement.Kind != Redacted {
		t.Fatalf("XX reader: post %+v", post)
	}
	if _, ok := byID["room"]; !ok {
		t.Fatal("room of a visible office is hidden")
	}
	if len(v.Links) != 2 {
		t.Fatalf("links between visible sites: %d", len(v.Links))
	}

	other := Visible(d, viewerOf(t, d, "volcano:v2"))
	for _, s := range other.Sites {
		if s.ID == "post" || s.ID == "office" || s.ID == "room" {
			t.Fatalf("a reader of another volcano's network sees %s", s.ID)
		}
	}
	if len(other.Links) != 0 {
		t.Fatal("links to hidden sites leaked")
	}
	if len(other.Assets) != 0 {
		t.Fatal("asset in a hidden room leaked")
	}
}

func TestManualObservationFromPost(t *testing.T) {
	d := fixture()
	d.ManualObservations = []wire.ManualObservation{{ID: "m", SiteID: "s1", ObservedFromSiteID: "post", Parameter: "plume", Unit: "m"}}
	if err := Validate(d); err != nil {
		t.Fatal(err)
	}
	d.ManualObservations[0].ObservedFromSiteID = "office" // no visual-observation role
	if err := Validate(d); err == nil {
		t.Fatal("observation from a site without the visual-observation role accepted")
	}
}

func TestLoadReportsFileProblems(t *testing.T) {
	if _, err := Load("does-not-exist.json"); err == nil || !strings.Contains(err.Error(), "does-not-exist") {
		t.Fatalf("missing file: %v", err)
	}
}

// The demo network shipped with the local stack must always pass validation.
func TestDemoNetworkSeedIsValid(t *testing.T) {
	d, err := Load("../../../deploy/local/config/network.json")
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Sites) == 0 || len(d.SensorChannels) == 0 {
		t.Fatal("seed has no sites or channels")
	}
	posts := 0
	for _, s := range d.Sites {
		if s.Kind == wire.SitePost {
			posts++
			for _, r := range []string{wire.RoleStaffedPost, wire.RoleVisualObservation, wire.RoleInstrumentHost,
				wire.RoleTelemetryHub, wire.RoleEdgeCompute, wire.RoleShelter} {
				if !s.HasRole(r) {
					t.Errorf("post %s lacks role %s", s.ID, r)
				}
			}
			if s.Classification != wire.ClassRestricted {
				t.Errorf("post %s is not restricted", s.ID)
			}
		}
	}
	if posts != 5 {
		t.Fatalf("seed has %d posts, want the five Volcano 1 posts", posts)
	}
}

// Probe addresses are valid host:port, and only precise_location_readers of both ends see them.
func TestLinkProbeVisibility(t *testing.T) {
	d := fixture()
	d.Links[0].Probe = &wire.LinkProbe{Target: "10.20.3.1:80", SNMP: "10.20.3.1:161"}
	if err := Validate(d); err != nil {
		t.Fatal(err)
	}
	if v := Visible(d, Caller{All: true}); len(v.Links) == 0 || v.Links[0].Probe != nil {
		t.Fatal("probe addresses shown to a viewer")
	}
	if v := Visible(d, Caller{All: true, Precise: true}); v.Links[0].Probe == nil || d.Links[0].Probe == nil {
		t.Fatal("probe hidden from a precise_location_reader, or removed from the stored document")
	}
}
