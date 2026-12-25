package registry

import (
	"strings"
	"testing"
	"time"
)

func TestEntryKeepsItsFiles(t *testing.T) {
	s := openTest(t)
	doc, _ := s.Snapshot()
	if len(doc.Attachments) == 0 {
		t.Skip("seed has no attachments")
	}
	ev, err := s.AddEvent("u", "site", doc.Attachments[0].ObjectID, EventInput{Kind: "visit", Summary: "photographed the hut", AttachmentIDs: []string{doc.Attachments[0].ID}})
	if err != nil {
		t.Fatal(err)
	}
	if len(ev.Attachments) != 1 || ev.Attachments[0] != doc.Attachments[0].ID {
		t.Fatalf("files not recorded on the entry: %+v", ev)
	}
}

func TestCorrectAndWithdrawEntries(t *testing.T) {
	s := openTest(t)
	orig, err := s.AddEvent("u", "site", "site-st03", EventInput{Kind: "maintenance", Summary: "Replaced batery"})
	if err != nil {
		t.Fatal(err)
	}
	fix, err := s.AddEvent("u", "site", "site-st03", EventInput{Kind: "maintenance", Summary: "Replaced battery", Corrects: orig.ID})
	if err != nil || fix.Corrects != orig.ID {
		t.Fatalf("correct: %v %+v", err, fix)
	}
	if _, err := s.AddEvent("u", "site", "site-st03", EventInput{Kind: "note", Summary: "again", Corrects: orig.ID}); err == nil || !strings.Contains(err.Error(), "latest version") {
		t.Fatalf("corrected twice: %v", err)
	}
	if _, err := s.AddEvent("u", "site", "site-st03", EventInput{Kind: "withdrawn", Corrects: fix.ID}); err == nil {
		t.Fatal("withdrawn without a reason")
	}
	if _, err := s.AddEvent("u", "site", "site-st03", EventInput{Kind: "withdrawn", Summary: "Logged on the wrong station", Corrects: fix.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddEvent("u", "site", "site-st03", EventInput{Kind: "withdrawn", Summary: "no target"}); err == nil {
		t.Error("withdrawn without saying which entry")
	}
	// Another object's entry, and system entries, cannot be corrected from here.
	other, _ := s.AddEvent("u", "site", "site-st04", EventInput{Kind: "note", Summary: "x"})
	if _, err := s.AddEvent("u", "site", "site-st03", EventInput{Kind: "note", Summary: "y", Corrects: other.ID}); err == nil {
		t.Error("corrected another place's entry")
	}
	created, _ := s.CreateSite("u", SiteInput{Kind: "repeater", Name: "R1", Lon: 100.4, Lat: -7.5, Classification: "internal"})
	doc, _ := s.Snapshot()
	var createdEvent string
	for _, e := range doc.Events {
		if e.ObjectID == created.ID && e.Kind == "created" {
			createdEvent = e.ID
		}
	}
	if _, err := s.AddEvent("u", "site", created.ID, EventInput{Kind: "note", Summary: "z", Corrects: createdEvent}); err == nil {
		t.Error("corrected a system entry")
	}
	if n, err := s.VerifyChain(); err != nil {
		t.Fatalf("chain broken at %d: %v", n, err)
	}
}

func TestWorkRecords(t *testing.T) {
	s := openTest(t)
	done := time.Date(2026, 10, 10, 8, 0, 0, 0, time.UTC)
	ev, err := s.AddEvent("u", "site", "site-st01", EventInput{Kind: "maintenance", Summary: "Battery replaced", WorkType: "replacement",
		Concerns: "ins-st01-batt", PerformedAt: &done, PerformedBy: "Field team A"})
	if err != nil {
		t.Fatal(err)
	}
	if ev.WorkType != "replacement" || ev.Concerns != "ins-st01-batt" || !ev.PerformedAt.Equal(done) || ev.PerformedBy != "Field team A" {
		t.Fatalf("work record: %+v", ev)
	}
	// Equipment in a room of the office counts as the office's.
	if _, err := s.AddEvent("u", "site", "site-kantor-main", EventInput{Kind: "maintenance", Summary: "Fans cleaned", WorkType: "cleaning", Concerns: "ast-srv-01"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddEvent("u", "site", "site-kantor-main", EventInput{Kind: "maintenance", Summary: "Repainted", WorkType: "renovation", Concerns: "site-kantor-ops"}); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(48 * time.Hour)
	for name, in := range map[string]EventInput{
		"another place's instrument": {Kind: "maintenance", Summary: "x", Concerns: "ins-st02-seis"},
		"unknown work type":          {Kind: "maintenance", Summary: "x", WorkType: "prayer"},
		"work type on a note":        {Kind: "note", Summary: "x", WorkType: "repair"},
		"done in the future":         {Kind: "visit", Summary: "x", PerformedAt: &future},
	} {
		if _, err := s.AddEvent("u", "site", "site-st01", in); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestAssetRecordsKnowWhereTheAssetWas(t *testing.T) {
	s := openTest(t)
	ev, err := s.AddEvent("u", "asset", "ast-cam-alpha", EventInput{Kind: "maintenance", Summary: "Lens cleaned", WorkType: "cleaning"})
	if err != nil {
		t.Fatal(err)
	}
	if ev.SiteID != "site-pos-alpha" {
		t.Errorf("record on an installed asset: site %q", ev.SiteID)
	}
	if _, err := s.TransitionAsset("u", "ast-cam-alpha", Transition{To: "in_stock", Store: "Kantor store"}); err != nil {
		t.Fatal(err)
	}
	ev, _ = s.AddEvent("u", "asset", "ast-cam-alpha", EventInput{Kind: "maintenance", Summary: "Repaired by supplier", WorkType: "repair"})
	if ev.SiteID != "" {
		t.Errorf("record on an asset in stock: site %q", ev.SiteID)
	}
	if _, err := s.TransitionAsset("u", "ast-cam-alpha", Transition{To: "installed", SiteID: "site-st01"}); err != nil {
		t.Fatal(err)
	}
	doc, _ := s.Snapshot()
	last := doc.Events[len(doc.Events)-1]
	if last.Kind != "transition" || last.SiteID != "site-st01" {
		t.Errorf("install records where: %+v", last)
	}
	if _, err := s.AddEvent("u", "asset", "ast-cam-alpha", EventInput{Kind: "note", Summary: "x", Concerns: "site-st01"}); err == nil {
		t.Error("an asset record named something else as its subject")
	}
}
