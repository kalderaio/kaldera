package fdsnws

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// A national fdsnws that holds nothing for ST01 forwards ST01 to its home region and returns the region's records
// exactly; an unreachable region gives no data and names the region in a header.
func TestFederatedDataselect(t *testing.T) {
	region, dir := service(t) // id-obs1, with three ST01 HHZ records
	defer region.Close()

	inv := testInventory()
	inv.Networks[0].Stations[0].HomeRegion = "id-obs1" // ST01 belongs to id-obs1; ST02 to the national region
	store, access := testAuth(t, t.TempDir(), inv)
	empty, _ := archive.OpenSDS(filepath.Join(dir, "national"))
	remotes := &HTTPRemotes{Regions: map[string]Remote{"id-obs1": {URL: region.URL, Token: "reader-all-000"}}, Client: http.DefaultClient}
	svc := &Service{Inventory: inv, Store: empty, Auth: store, Access: access, Now: func() time.Time { return t0.Add(time.Hour) },
		Region: "id-nat1", Remote: remotes}
	mux := http.NewServeMux()
	svc.Handler(mux)
	national := httptest.NewServer(mux)
	defer national.Close()

	q := "/fdsnws/dataselect/1/query?net=XX&sta=ST01&loc=00&cha=HHZ&start=2026-11-28T00:00:00&end=2026-11-28T00:01:00&format=miniseed3"
	_, want := get(t, region.URL+q, "reader-all-000")
	code, got := get(t, national.URL+q, "reader-all-000")
	if code != 200 || string(got) != string(want) {
		t.Fatalf("forwarded: %d, %d bytes, want %d bytes identical", code, len(got), len(want))
	}
	parts, _ := mseed3.Split(got)
	if len(parts) != 3 {
		t.Fatalf("%d records", len(parts))
	}

	// The national inventory endpoint lists only what the national region owns.
	_, b := get(t, national.URL+"/v1/inventory", "reader-all-000")
	var own inventory.Inventory
	json.Unmarshal(b, &own)
	if len(own.Networks) != 1 || len(own.Networks[0].Stations) != 1 || own.Networks[0].Stations[0].Code != "ST02" {
		t.Fatalf("own inventory: %s", b)
	}

	// The home region unreachable: no data, and the response says which region.
	remotes.Regions["id-obs1"] = Remote{URL: "http://127.0.0.1:1"}
	req, _ := http.NewRequest("GET", national.URL+q, nil)
	req.Header.Set("Authorization", "Bearer reader-all-000")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent || resp.Header.Get("X-Kaldera-Unreachable-Region") != "id-obs1" {
		t.Fatalf("unreachable: %d %v", resp.StatusCode, resp.Header)
	}
}
