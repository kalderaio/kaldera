package registry

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

const seed = "../../../deploy/local/config/network.json"

func openTest(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	s, err := OpenStore(seed, dir)
	if err != nil {
		t.Fatal(err)
	}
	fixed := time.Date(2026, 10, 17, 9, 0, 0, 0, time.UTC)
	s.SetClock(func() time.Time { return fixed })
	return s
}

func TestCreateAndUpdateSiteWritesChainedChangeLog(t *testing.T) {
	s := openTest(t)
	site, err := s.CreateSite("admin@kaldera.local", SiteInput{
		Kind: wire.SiteStation, NetworkCode: "XX", Code: "st07", Name: "Ridge north", Disciplines: []string{"seismic"}, Monitors: []string{"volcano1"},
		Lon: 100.43, Lat: -7.52, ElevationM: 2100, Classification: wire.ClassRestricted,
	})
	if err != nil {
		t.Fatal(err)
	}
	if site.ID != "site-xx-st07" || site.Code != "ST07" || !site.HasRole(wire.RoleInstrumentHost) {
		t.Fatalf("site = %+v", site)
	}
	name := "Ridge north (rebuilt)"
	if _, err := s.UpdateSite("admin@kaldera.local", site.ID, SitePatch{Name: &name}); err != nil {
		t.Fatal(err)
	}
	changes := s.Changes(site.ID, 10)
	if len(changes) != 2 || changes[0].Kind != "updated" || changes[0].Summary != "Updated name" {
		t.Fatalf("changes = %+v", changes)
	}
	if idx, err := s.VerifyChain(); err != nil || idx != -1 {
		t.Fatalf("chain broken at %d: %v", idx, err)
	}
}

func TestChangeLogDetectsTampering(t *testing.T) {
	s := openTest(t)
	if _, err := s.CreateSite("a", SiteInput{Kind: wire.SiteStation, NetworkCode: "XX", Code: "ST08", Name: "X", Monitors: []string{"volcano1"}, Lon: 100.4, Lat: -7.5}); err != nil {
		t.Fatal(err)
	}
	// Someone edits a past entry in the stored state.
	s.doc.Events[0].Actor = "nobody"
	if idx, err := s.VerifyChain(); err == nil || idx != 0 {
		t.Fatalf("tampering not detected: idx=%d err=%v", idx, err)
	}
}

func TestAssetLifecycleRules(t *testing.T) {
	s := openTest(t)
	a, err := s.CreateAsset("ops", AssetInput{Kind: "seismometer", Model: "BB-120", Serial: "S-1", Store: "Store B"})
	if err != nil {
		t.Fatal(err)
	}
	if a.Lifecycle != "in_stock" || a.AssetTag == "" {
		t.Fatalf("new asset = %+v", a)
	}
	// Stock cannot go straight to repair.
	if _, err := s.TransitionAsset("ops", a.ID, Transition{To: "in_repair"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("stock->repair accepted: %v", err)
	}
	// Install at a site needs a site or room.
	if _, err := s.TransitionAsset("ops", a.ID, Transition{To: "installed"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("install without place accepted: %v", err)
	}
	inst, err := s.TransitionAsset("ops", a.ID, Transition{To: "installed", SiteID: "site-st01", X: 0.5, Note: "replaced sensor"})
	if err != nil {
		t.Fatal(err)
	}
	if inst.Lifecycle != "installed" || inst.SiteID != "site-st01" || inst.Placement.Kind != wire.PlaceLocal {
		t.Fatalf("installed = %+v", inst)
	}
	if _, err := s.TransitionAsset("ops", a.ID, Transition{To: "in_repair"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.TransitionAsset("ops", a.ID, Transition{To: "decommissioned"}); err != nil {
		t.Fatal(err)
	}
	// Decommissioned is terminal.
	if _, err := s.TransitionAsset("ops", a.ID, Transition{To: "installed", SiteID: "site-st01"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("resurrected a decommissioned asset: %v", err)
	}
	if got := s.Changes(a.ID, 10); len(got) < 4 {
		t.Fatalf("expected a change-log entry per transition, got %d", len(got))
	}
}

func TestDatasetProvenanceIsEnforced(t *testing.T) {
	s := openTest(t)
	from := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 0, 14)
	base := DatasetInput{Kind: "edm", Title: "EDM campaign Oct", SiteID: "site-st01", CapturedFrom: from, CapturedTo: to, ProcessingLevel: "raw"}

	raw, err := s.CreateDataset("surveyor", base)
	if err != nil {
		t.Fatal(err)
	}
	derived := base
	derived.Kind = "gbinsar"
	derived.Title = "Velocity map"
	derived.ProcessingLevel = "derived"
	if _, err := s.CreateDataset("analyst", derived); !errors.Is(err, ErrInvalid) {
		t.Fatalf("derived without inputs accepted: %v", err)
	}
	derived.DerivedFrom = []string{"dst-missing"}
	if _, err := s.CreateDataset("analyst", derived); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unknown input accepted: %v", err)
	}
	derived.DerivedFrom = []string{raw.ID}
	derived.Processor = "gbinsar-pipeline 2.3"
	if _, err := s.CreateDataset("analyst", derived); err != nil {
		t.Fatal(err)
	}
	reversed := base
	reversed.CapturedTo = from.Add(-time.Hour)
	if _, err := s.CreateDataset("x", reversed); !errors.Is(err, ErrInvalid) {
		t.Fatalf("reversed window accepted: %v", err)
	}
}

func TestManualReadingsAreChecked(t *testing.T) {
	s := openTest(t)
	now := time.Date(2026, 10, 17, 9, 0, 0, 0, time.UTC)
	good := ManualInput{SiteID: "site-st01", Parameter: "SO2 flux", Value: 420, Unit: "t/d", Method: "DOAS traverse", Observer: "obs-1", ObservedAt: now.Add(-time.Hour)}
	if _, err := s.AddManualObservation("obs-1", good); err != nil {
		t.Fatal(err)
	}
	future := good
	future.ObservedAt = now.Add(time.Hour)
	if _, err := s.AddManualObservation("obs-1", future); !errors.Is(err, ErrInvalid) {
		t.Fatalf("future reading accepted: %v", err)
	}
	nan := good
	nan.Value = nanValue()
	if _, err := s.AddManualObservation("obs-1", nan); !errors.Is(err, ErrInvalid) {
		t.Fatalf("NaN accepted: %v", err)
	}
	noUnit := good
	noUnit.Unit = ""
	if _, err := s.AddManualObservation("obs-1", noUnit); !errors.Is(err, ErrInvalid) {
		t.Fatalf("reading without unit accepted: %v", err)
	}
}

func TestPhotoMetadataIsRemovedAndContentIsChecked(t *testing.T) {
	s := openTest(t)
	jpeg := jpegWithExif()
	att, err := s.AddAttachment("tech", AttachmentInput{ObjectType: "site", ObjectID: "site-st01", Kind: "photo", Filename: "crater.jpg", ContentType: "image/jpeg"}, bytes.NewReader(jpeg))
	if err != nil {
		t.Fatal(err)
	}
	if !att.MetadataStripped {
		t.Fatal("photo not marked as stripped")
	}
	rc, err := s.OpenBlob(context.Background(), att.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := io.ReadAll(rc)
	rc.Close()
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(stored, []byte("Exif\x00\x00")) || bytes.Contains(stored, []byte("GPSLatitude")) {
		t.Fatal("EXIF data survived sanitising")
	}
	if !bytes.HasPrefix(stored, []byte{0xFF, 0xD8}) || !bytes.HasSuffix(stored, []byte{0xFF, 0xD9}) {
		t.Fatal("sanitised JPEG lost its frame")
	}
	if att.Size != int64(len(stored)) {
		t.Fatalf("size %d does not match stored %d", att.Size, len(stored))
	}

	// A text file that claims to be a JPEG is refused.
	_, err = s.AddAttachment("tech", AttachmentInput{ObjectType: "site", ObjectID: "site-st01", Kind: "photo", Filename: "x.jpg", ContentType: "image/jpeg"}, strings.NewReader("hello"))
	if !errors.Is(err, ErrUnsupported) {
		t.Fatalf("fake JPEG accepted: %v", err)
	}
	// Video is refused unless the operator allowed unsanitised video.
	_, err = s.AddAttachment("tech", AttachmentInput{ObjectType: "site", ObjectID: "site-st01", Kind: "video", Filename: "v.mp4", ContentType: "video/mp4"}, bytes.NewReader(mp4()))
	if !errors.Is(err, ErrUnsupported) {
		t.Fatalf("video accepted without permission: %v", err)
	}
	// Path tricks in file names are refused.
	_, err = s.AddAttachment("tech", AttachmentInput{ObjectType: "site", ObjectID: "site-st01", Kind: "survey", Filename: "../../etc", ContentType: "text/csv"}, strings.NewReader("a,b\n1,2\n"))
	if !errors.Is(err, ErrInvalid) {
		t.Fatalf("path in file name accepted: %v", err)
	}
	// Survey files are stored as they are.
	csv := "a,b\n1,2\n"
	sv, err := s.AddAttachment("surveyor", AttachmentInput{ObjectType: "site", ObjectID: "site-st01", Kind: "survey", Filename: "edm.csv", ContentType: "text/csv"}, strings.NewReader(csv))
	if err != nil {
		t.Fatal(err)
	}
	if sv.MetadataStripped || sv.Size != int64(len(csv)) {
		t.Fatalf("survey = %+v", sv)
	}
	rc, err = s.OpenBlob(context.Background(), sv.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	rc.Close()
}

func TestPhotoLimitIsEnforced(t *testing.T) {
	s := openTest(t)
	big := append([]byte{0xFF, 0xD8, 0xFF}, make([]byte, 26<<20)...)
	_, err := s.AddAttachment("tech", AttachmentInput{ObjectType: "site", ObjectID: "site-st01", Kind: "photo", Filename: "big.jpg", ContentType: "image/jpeg"}, bytes.NewReader(big))
	if !errors.Is(err, ErrUnsupported) {
		t.Fatalf("oversized photo accepted: %v", err)
	}
}

// jpegWithExif builds a small JPEG carrying an EXIF segment with a GPS tag, then image data.
func jpegWithExif() []byte {
	var b bytes.Buffer
	b.Write([]byte{0xFF, 0xD8})
	// APP0 (JFIF), kept
	app0 := []byte("JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
	b.Write([]byte{0xFF, 0xE0})
	binary.Write(&b, binary.BigEndian, uint16(len(app0)+2))
	b.Write(app0)
	// APP1 (EXIF with GPS), must be removed
	exif := append([]byte("Exif\x00\x00"), []byte("GPSLatitude 7.54 S ...")...)
	b.Write([]byte{0xFF, 0xE1})
	binary.Write(&b, binary.BigEndian, uint16(len(exif)+2))
	b.Write(exif)
	// SOS and entropy-coded data, then EOI
	b.Write([]byte{0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00})
	b.Write([]byte{0x12, 0x34, 0x56})
	b.Write([]byte{0xFF, 0xD9})
	return b.Bytes()
}

func mp4() []byte {
	return append([]byte{0, 0, 0, 0x18}, append([]byte("ftypmp42"), make([]byte, 20)...)...)
}

func nanValue() float64 {
	zero := 0.0
	return zero / zero
}

// The dev seed must match the stream inventory (deploy/local/config/inventory.json): network XX, stations
// ST01–ST06. Each station hangs off one post by radio and each post links straight to Kantor Utama, and at
// least two posts relay two or more stations, which the health service's "every station behind a post is
// silent" rule needs.
func TestSeedMatchesStreamInventory(t *testing.T) {
	d, err := openTest(t).Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]wire.Site{}
	for _, x := range d.Sites {
		byID[x.ID] = x
	}
	var codes []string
	behind := map[string]int{}
	for _, x := range d.Sites {
		if x.Kind != wire.SiteStation {
			continue
		}
		if x.NetworkCode != "XX" {
			t.Errorf("station %s has network %q, want XX", x.ID, x.NetworkCode)
		}
		codes = append(codes, x.Code)
		var up []wire.Link
		for _, l := range d.Links {
			if l.FromSiteID == x.ID {
				up = append(up, l)
			}
		}
		if len(up) != 1 || up[0].Kind != "radio" || byID[up[0].ToSiteID].Kind != wire.SitePost {
			t.Errorf("station %s: want one radio link to a post, got %+v", x.Code, up)
			continue
		}
		behind[up[0].ToSiteID]++
	}
	if got := strings.Join(codes, ","); got != "ST01,ST02,ST03,ST04,ST05,ST06" {
		t.Errorf("station codes %s, want ST01..ST06", got)
	}
	multi := 0
	for _, n := range behind {
		if n >= 2 {
			multi++
		}
	}
	if multi < 2 {
		t.Errorf("posts with two or more stations: %d, want at least 2 (%v)", multi, behind)
	}
	for _, x := range d.Sites {
		if x.Kind != wire.SitePost {
			continue
		}
		ok := false
		for _, l := range d.Links {
			if l.FromSiteID == x.ID && l.ToSiteID == "site-kantor-main" {
				ok = true
			}
		}
		if !ok {
			t.Errorf("post %s has no link to Kantor Utama", x.ID)
		}
	}
	// The telemetry stations of the demo agents are registry sites.
	for _, id := range []string{"ST01", "ST02"} {
		found := false
		for _, x := range d.Sites {
			if x.Kind == wire.SiteStation && x.Code == id {
				found = true
			}
		}
		if !found {
			t.Errorf("telemetry station %s has no registry site", id)
		}
	}
}
