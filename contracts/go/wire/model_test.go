package wire

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSiteJSONShape(t *testing.T) {
	s := Site{ID: "site-pos-alpha", Kind: SitePost, DisplayName: "Pos Pengamatan Alpha",
		Roles: []string{RoleStaffedPost, RoleTelemetryHub}, Monitors: []string{"volcano1"},
		Placement: Placement{Kind: PlaceGeo, Lon: 100.38, Lat: -7.53}, Classification: ClassRestricted}
	b, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	// FDSN codes, parent and plan are omitted for a post.
	for _, absent := range []string{`"code"`, `"network_code"`, `"parent_id"`, `"plan"`} {
		if strings.Contains(string(b), absent) {
			t.Errorf("post JSON contains %s: %s", absent, b)
		}
	}
	var back Site
	if err := json.Unmarshal(b, &back); err != nil || !back.HasRole(RoleTelemetryHub) || back.HasRole(RoleDataCentre) {
		t.Fatalf("round trip: %+v %v", back, err)
	}
}
