package registry

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func TestLinksAddEditRemove(t *testing.T) {
	srv, store := newServer(t)
	post := func(method, path, body string) (int, string) {
		code, raw, _ := do(t, srv, method, path, tokAdmin, strings.NewReader(body), "application/json")
		return code, string(raw)
	}

	if code, raw := post("POST", "/v1/links", `{"kind":"radio","from_site_id":"site-st03","to_site_id":"site-pos-bravo","probe":{"target":"10.0.3.1:80"}}`); code != http.StatusCreated || !strings.Contains(raw, `"id":"link-st03-pos-bravo"`) {
		t.Fatalf("create: %d %s", code, raw)
	}
	// The same kind between the same places, either way round, is refused; a different kind is a backup path.
	if code, raw := post("POST", "/v1/links", `{"kind":"radio","from_site_id":"site-pos-bravo","to_site_id":"site-st03"}`); code != http.StatusBadRequest || !strings.Contains(raw, "already exists") {
		t.Fatalf("duplicate: %d %s", code, raw)
	}
	if code, raw := post("POST", "/v1/links", `{"kind":"cellular","from_site_id":"site-st03","to_site_id":"site-pos-bravo"}`); code != http.StatusCreated {
		t.Fatalf("backup link: %d %s", code, raw)
	}
	for _, body := range []string{
		`{"kind":"radio","from_site_id":"site-st03","to_site_id":"site-kantor-server"}`, // a room
		`{"kind":"pigeon","from_site_id":"site-st03","to_site_id":"site-pos-echo"}`,
		`{"kind":"radio","from_site_id":"site-st03","to_site_id":"site-st03"}`,
	} {
		if code, raw := post("POST", "/v1/links", body); code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", body, code, raw)
		}
	}

	// Patch: change the kind, leave the probe; then remove the probe with null.
	if code, raw := post("PATCH", "/v1/links/link-st03-pos-bravo", `{"kind":"satellite"}`); code != http.StatusOK || !strings.Contains(raw, `"satellite"`) || !strings.Contains(raw, "10.0.3.1:80") {
		t.Fatalf("patch kind: %d %s", code, raw)
	}
	if code, raw := post("PATCH", "/v1/links/link-st03-pos-bravo", `{"probe":null}`); code != http.StatusOK || strings.Contains(raw, "probe") {
		t.Fatalf("clear probe: %d %s", code, raw)
	}

	if code, _ := post("DELETE", "/v1/links/link-st03-pos-bravo", `{}`); code != http.StatusBadRequest {
		t.Fatalf("remove without a reason: %d", code)
	}
	if code, raw := post("DELETE", "/v1/links/link-st03-pos-bravo", `{"reason":"radio replaced"}`); code != http.StatusNoContent {
		t.Fatalf("remove: %d %s", code, raw)
	}
	doc, _ := store.Snapshot()
	if linkIndex(doc, "link-st03-pos-bravo") >= 0 {
		t.Fatal("link still there")
	}
	last := doc.Events[len(doc.Events)-1]
	if last.ObjectType != "link" || last.ObjectID != "link-st03-pos-bravo" || last.Kind != "removed" || last.Detail != "radio replaced" {
		t.Errorf("change log: %+v", last)
	}
	if code, _, _ := do(t, srv, "POST", "/v1/links", tokViewer, strings.NewReader(`{"kind":"lan","from_site_id":"site-st03","to_site_id":"site-pos-echo"}`), "application/json"); code != http.StatusForbidden {
		t.Errorf("viewer added a link: %d", code)
	}
}

func TestRetireSite(t *testing.T) {
	s := openTest(t)
	if _, err := s.RetireSite("u", "site-st02", ""); err == nil {
		t.Fatal("retired without a reason")
	}
	// ST01 has a tiltmeter installed: refused until it is moved or decommissioned.
	if _, err := s.RetireSite("u", "site-st01", "destroyed by the 2026 eruption"); err == nil || !strings.Contains(err.Error(), "AST") && !strings.Contains(err.Error(), "installed") {
		t.Fatalf("retired with equipment installed: %v", err)
	}

	site, err := s.RetireSite("u", "site-st02", "moved to a safer ridge")
	if err != nil {
		t.Fatal(err)
	}
	if !site.Retired() || site.RetiredReason != "moved to a safer ridge" {
		t.Fatalf("not retired: %+v", site)
	}
	doc, _ := s.Snapshot()
	if linkIndex(doc, "link-st02") >= 0 {
		t.Error("the retired station's link was kept")
	}
	if len(doc.Instruments) != 7 {
		t.Error("instruments are history and stay with the retired station")
	}
	if _, err := s.CreateLink("u", LinkInput{Kind: "radio", FromSiteID: "site-st02", ToSiteID: "site-pos-echo"}); err == nil {
		t.Error("linked a retired place")
	}
	if _, err := s.CreateInstrument("u", InstrumentInput{SiteID: "site-st02", Kind: "gnss", Model: "x", Serial: "1"}); err == nil {
		t.Error("installed an instrument at a retired place")
	}
	if _, err := s.RetireSite("u", "site-st02", "again"); err == nil {
		t.Error("retired twice")
	}

	// Restore: back in use, links not restored.
	site, err = s.RestoreSite("u", "site-st02")
	if err != nil || site.Retired() {
		t.Fatalf("restore: %v %+v", err, site)
	}
	doc, _ = s.Snapshot()
	if linkIndex(doc, "link-st02") >= 0 {
		t.Error("links came back on restore")
	}
}

func TestRetireBuildingRetiresItsRooms(t *testing.T) {
	s := openTest(t)
	// The office has equipment in its rooms: decommission it first.
	if _, err := s.RetireSite("u", "site-kantor-main", "moved"); err == nil {
		t.Fatal("retired a building with equipment in its rooms")
	}
	// Its computers run acquisitions: retire those first.
	if _, err := s.TransitionAsset("u", "ast-gw-01", Transition{To: "decommissioned"}); err == nil || !strings.Contains(err.Error(), "acquisitions still in use") {
		t.Fatalf("decommissioned a computer that runs an acquisition: %v", err)
	}
	for _, id := range []string{"acq-st01-seismic", "acq-bravo-weather"} {
		if _, err := s.UpdateAcquisition("u", id, AcquisitionPatch{State: ptr("retired"), Reason: "office moved"}); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"ast-srv-01", "ast-radio-01", "ast-mon-01", "ast-mon-02", "ast-pc-ops", "ast-gw-01"} {
		if _, err := s.TransitionAsset("u", id, Transition{To: "decommissioned"}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.RetireSite("u", "site-kantor-main", "moved to the new office"); err != nil {
		t.Fatal(err)
	}
	doc, _ := s.Snapshot()
	for _, id := range []string{"site-kantor-ops", "site-kantor-server", "site-kantor-store"} {
		if !findSite(doc, id).Retired() {
			t.Errorf("room %s still in use", id)
		}
	}
	if _, err := s.RestoreSite("u", "site-kantor-server"); err == nil {
		t.Error("restored a room inside a retired building")
	}
	if _, err := s.RestoreSite("u", "site-kantor-main"); err != nil {
		t.Fatal(err)
	}
	doc, _ = s.Snapshot()
	if findSite(doc, "site-kantor-ops").Retired() {
		t.Error("rooms retired with the building did not come back with it")
	}
}

func TestDeleteSiteOnlyWithoutHistory(t *testing.T) {
	s := openTest(t)
	if err := s.DeleteSite("u", "site-st01", "mistake"); err == nil {
		t.Fatal("deleted a station with instruments")
	}
	if err := s.DeleteSite("u", "site-pos-bravo", "mistake"); err == nil || !strings.Contains(err.Error(), "retire") {
		t.Fatalf("deleted a post with a link: %v", err)
	}
	created, err := s.CreateSite("u", SiteInput{Kind: wire.SiteRepeater, Name: "Typo repeater", Lon: 100.4, Lat: -7.5, Classification: wire.ClassInternal})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateSite("u", created.ID, SitePatch{Name: ptr("Typo repeater 2")}); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteSite("u", created.ID, ""); err == nil {
		t.Fatal("deleted without a reason")
	}
	if err := s.DeleteSite("u", created.ID, "registered twice"); err != nil {
		t.Fatal(err)
	}
	doc, _ := s.Snapshot()
	if findSite(doc, created.ID) != nil {
		t.Fatal("still there")
	}
}

func TestRetiredFieldsReachCallers(t *testing.T) {
	srv, store := newServer(t)
	if _, err := store.RetireSite("u", "site-st02", "moved"); err != nil {
		t.Fatal(err)
	}
	_, raw, _ := do(t, srv, "GET", "/v1/network", tokViewer, nil, "")
	var doc wire.NetworkDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if s := findSite(&doc, "site-st02"); s == nil || !s.Retired() {
		t.Fatalf("retired station not shown as retired: %+v", s)
	}
}

func ptr[T any](v T) *T { return &v }

func TestChangesPageAndFilter(t *testing.T) {
	srv, store := newServer(t)
	for i := 0; i < 5; i++ {
		if _, err := store.AddEvent("u", "site", "site-st03", EventInput{Kind: "note", Summary: "battery check"}); err != nil {
			t.Fatal(err)
		}
	}
	var page struct {
		Events []wire.ObjectEvent `json:"events"`
		Total  int                `json:"total"`
	}
	code, raw, _ := do(t, srv, "GET", "/v1/changes?object_id=site-st03&limit=2&offset=1", tokAdmin, nil, "")
	if code != http.StatusOK || json.Unmarshal(raw, &page) != nil {
		t.Fatalf("%d %s", code, raw)
	}
	if page.Total != 5 || len(page.Events) != 2 {
		t.Fatalf("total %d, %d events", page.Total, len(page.Events))
	}
	_, raw, _ = do(t, srv, "GET", "/v1/changes?q=BATTERY&limit=500", tokAdmin, nil, "")
	_ = json.Unmarshal(raw, &page)
	if page.Total != 5 {
		t.Errorf("text filter: %d", page.Total)
	}
	_, raw, _ = do(t, srv, "GET", "/v1/changes?since=2999-01-01T00:00:00Z", tokAdmin, nil, "")
	_ = json.Unmarshal(raw, &page)
	if page.Total != 0 {
		t.Errorf("since the future: %d", page.Total)
	}
}
