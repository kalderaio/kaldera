package recordings

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/segments"
)

const camSID = "FDSN:XX_STN02_CM_V_V_V"

var t0 = time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)

func ptr[T any](v T) *T { return &v }

func TestLoadDefaults(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "r.json")
	os.WriteFile(p, []byte(`{"classes":{"clip":{"cold_after_days":3,"delete_after_days":21}},"delete_delay_days":5,"capacity_bytes":1000}`), 0o600)
	d, err := LoadDefaults(p)
	if err != nil {
		t.Fatal(err)
	}
	if d.Classes[ClassClip].DeleteAfterDays != 21 || d.Classes[ClassStill].DeleteAfterDays != 1825 || d.DeleteDelayDays != 5 || d.CapacityBytes != 1000 {
		t.Fatalf("%+v", d)
	}
	for _, bad := range []string{
		`{"classes":{"event":{"delete_after_days":30}}}`,
		`{"classes":{"clip":{"cold_after_days":30,"delete_after_days":30}}}`,
		`{"classes":{"other":{}}}`,
		`{"delete_delay_days":-1}`,
	} {
		os.WriteFile(p, []byte(bad), 0o600)
		if _, err := LoadDefaults(p); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestPolicy(t *testing.T) {
	d := BuiltinDefaults()
	o := &Override{DeleteAfterDays: ptr(60)}
	if p := d.Policy(ClassClip, o); p.DeleteAfterDays != 60 || p.ColdAfterDays != 7 {
		t.Fatalf("%+v", p)
	}
	if p := d.Policy(ClassEvent, &Override{DeleteAfterDays: ptr(1)}); p.DeleteAfterDays != 0 {
		t.Fatal("event-linked files must stay permanent")
	}
	if ClassOf("jpeg") != ClassStill || ClassOf("mp4") != ClassClip {
		t.Fatal("classes")
	}
}

func TestCheckRules(t *testing.T) {
	ok := Rule{ID: "r1", Enabled: true, Volcano: "volcano1", SIDs: []string{camSID}, Source: "seismic", PreSeconds: 60, PostSeconds: 300}
	if err := CheckRules([]Rule{ok}); err != nil {
		t.Fatal(err)
	}
	bad := []func(r *Rule){
		func(r *Rule) { r.ID = "" },
		func(r *Rule) { r.SIDs = nil },
		func(r *Rule) { r.SIDs = []string{"cam"} },
		func(r *Rule) { r.Source = "gas" },
		func(r *Rule) { r.MinSeverity = "warning" },
		func(r *Rule) { r.PreSeconds, r.PostSeconds = 0, 0 },
		func(r *Rule) { r.PostSeconds = 4000 },
		func(r *Rule) { r.MinMagnitude = ptr(11.0) },
	}
	for i, f := range bad {
		r := ok
		r.SIDs = append([]string(nil), ok.SIDs...)
		f(&r)
		if CheckRules([]Rule{r}) == nil {
			t.Errorf("case %d accepted", i)
		}
	}
	if CheckRules([]Rule{ok, ok}) == nil {
		t.Error("duplicate ids accepted")
	}
}

func TestRuleMatches(t *testing.T) {
	seis := Rule{Enabled: true, Volcano: "volcano1", Source: "seismic", EventTypes: []string{"rockfall"}, MinMagnitude: ptr(1.0)}
	if !seis.matches(Happening{Volcano: "volcano1", Type: "rockfall", Mag: ptr(1.5)}) {
		t.Fatal("rockfall M1.5")
	}
	for _, h := range []Happening{{Volcano: "volcano1", Type: "VTA", Mag: ptr(2.0)}, {Volcano: "volcano1", Type: "rockfall"}, {Volcano: "othervolcano", Type: "rockfall", Mag: ptr(2.0)}} {
		if seis.matches(h) {
			t.Errorf("matched %+v", h)
		}
	}
	al := Rule{Enabled: true, Volcano: "volcano1", Source: "alarm", AlarmSources: []string{"lahar", "infrasound"}, MinSeverity: "high"}
	if !al.matches(Happening{Source: "lahar", Severity: "critical"}) {
		t.Fatal("a river alarm matches a rule naming its source")
	}
	if al.matches(Happening{Source: "lahar", Severity: "medium"}) || al.matches(Happening{Source: "infrasound", Volcano: "othervolcano", Severity: "high"}) {
		t.Fatal("severity or volcano ignored")
	}
	any := Rule{Enabled: true, Volcano: "volcano1", Source: "alarm"}
	if any.matches(Happening{Source: "lahar", Severity: "high"}) || !any.matches(Happening{Source: "gas", Volcano: "volcano1"}) {
		t.Fatal("an alarm without a volcano matches only rules naming its source")
	}
}

type fakeSources struct{ events, alarms []Happening }

func (f fakeSources) Events(_ context.Context, v string, _, _ time.Time) ([]Happening, error) {
	var out []Happening
	for _, e := range f.events {
		if e.Volcano == v {
			out = append(out, e)
		}
	}
	return out, nil
}
func (f fakeSources) Alarms(context.Context, time.Time, time.Time) ([]Happening, error) {
	return f.alarms, nil
}

type fakeDevice struct {
	stations []StationStatus
	set      map[string][]wire.ClipRequest
}

func (f *fakeDevice) Stations(context.Context) ([]StationStatus, error) { return f.stations, nil }
func (f *fakeDevice) SetClips(_ context.Context, st string, cs []wire.ClipRequest) error {
	f.set[st] = cs
	for i := range f.stations {
		if f.stations[i].StationID == st {
			f.stations[i].DesiredClips = cs
		}
	}
	return nil
}

func TestTriggerAndSync(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	now := t0.Add(10 * time.Minute)
	st.PutRules(ctx, RuleSet{Rules: []Rule{{ID: "r1", Enabled: true, Volcano: "volcano1", SIDs: []string{camSID}, Source: "seismic",
		PreSeconds: 60, PostSeconds: 120, Keep: true}}})
	dev := &fakeDevice{set: map[string][]wire.ClipRequest{}, stations: []StationStatus{{StationID: "STN02",
		Recordings: []wire.RecordingIndex{{SID: camSID, Source: "agent"}}}}}
	e := &Engine{Store: st, Device: dev, Sources: fakeSources{events: []Happening{{Ref: "ev1", Volcano: "volcano1", At: t0, Duration: 30 * time.Second}}},
		Now: func() time.Time { return now }}
	if n, err := e.Trigger(ctx); err != nil || n != 1 {
		t.Fatalf("%d %v", n, err)
	}
	if n, _ := e.Trigger(ctx); n != 0 {
		t.Fatal("requested twice")
	}
	cs, _ := st.Clips(ctx, ClipQuery{})
	c := cs[0]
	if !c.From.Equal(t0.Add(-time.Minute)) || !c.To.Equal(t0.Add(150*time.Second)) || !c.Keep || c.Reason != "event" || c.State != ClipQueued {
		t.Fatalf("%+v", c)
	}
	if err := e.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if got := dev.set["STN02"]; len(got) != 1 || got[0].ID != c.ID {
		t.Fatalf("desired %+v", got)
	}
	dev.stations[0].Clips = []wire.ClipStatus{{ID: c.ID, State: "partial", StateReason: wire.ClipReasonPartCovered, Files: 4, Sent: 4, Bytes: 1 << 20}}
	if err := e.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	c, _ = st.Clip(ctx, c.ID)
	if c.State != ClipPartial || c.StateReason != wire.ClipReasonPartCovered || c.StationID != "STN02" || c.Sent != 4 {
		t.Fatalf("%+v", c)
	}
	if got := dev.set["STN02"]; len(got) != 0 {
		t.Fatalf("a finished clip stays in the desired state: %+v", got)
	}
	// A clip no station records waits, and is given up after the expiry.
	other, _, _ := st.AddClip(ctx, Clip{ID: "c2", SID: "FDSN:XX_X_CM_V_V_V", From: t0, To: t0.Add(time.Minute), State: ClipQueued, RequestedAt: now})
	e.Sync(ctx)
	if c, _ := st.Clip(ctx, other.ID); c.State != ClipQueued || c.StateReason != ReasonNoBuffer || !strings.Contains(c.Detail, "no station") {
		t.Fatalf("%+v", c)
	}
	now = now.Add(ClipExpiry + time.Hour)
	e.Sync(ctx)
	if c, _ := st.Clip(ctx, other.ID); c.State != ClipExpired {
		t.Fatalf("%+v", c)
	}
}

type fakeIndex struct {
	segs    []Segment
	removed []string
}

func (f *fakeIndex) Streams(context.Context) (map[string]string, error) {
	out := map[string]string{}
	for _, g := range f.segs {
		out[g.SID] = g.Format
	}
	return out, nil
}

func (f *fakeIndex) Segments(_ context.Context, sid string, after, before time.Time, limit int) ([]Segment, error) {
	var out []Segment
	for _, g := range f.segs {
		if g.SID == sid && g.Start.After(after) && !g.Start.After(before) {
			out = append(out, g)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Start.Before(out[j].Start) })
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (f *fakeIndex) Remove(_ context.Context, sid, sha string, _ time.Time) error {
	f.removed = append(f.removed, sha)
	return nil
}

func TestSweep(t *testing.T) {
	ctx := context.Background()
	files := &segments.Tiered{Hot: segments.DirStore{Dir: t.TempDir()}, Cold: segments.DirStore{Dir: t.TempDir()}}
	idx := &fakeIndex{}
	for i, age := range []int{40, 20, 3, 35} { // days old
		start := t0.AddDate(0, 0, -age)
		sha := strings.Repeat(string(rune('a'+i)), 64)
		key := segments.Key(camSID, start, sha)
		files.Put(ctx, key, bytes.NewReader([]byte("clip")), 4, "video/mp4")
		idx.segs = append(idx.segs, Segment{SID: camSID, Start: start, End: start.Add(time.Minute), Format: "mp4", Size: 4, SHA256: sha, Key: key})
	}
	st := NewMemory()
	// The 35-day-old clip is linked to an event and kept.
	st.AddClip(ctx, Clip{ID: "ev", SID: camSID, From: t0.AddDate(0, 0, -35).Add(-time.Minute), To: t0.AddDate(0, 0, -35).Add(time.Minute), Keep: true, State: ClipDone})
	now := t0
	sw := &Sweeper{Store: st, Index: idx, Files: files, Defaults: BuiltinDefaults(), Now: func() time.Time { return now }}
	res, err := sw.Sweep(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// Clips: cold after 7 days (40 and 20 days old), deleted after 30 (the 40-day one); the kept one stays hot until 365.
	if res.Cold != 2 || res.Scheduled != 1 || res.Deleted != 0 {
		t.Fatalf("%+v", res)
	}
	if ok, _ := files.Hot.Has(ctx, idx.segs[3].Key); !ok {
		t.Fatal("the event-linked clip moved cold early")
	}
	if ok, _ := files.Cold.Has(ctx, idx.segs[1].Key); !ok {
		t.Fatal("not moved cold")
	}
	pending, _ := st.Deletions(ctx, "pending", 0)
	if len(pending) != 1 || pending[0].SHA256 != idx.segs[0].SHA256 || !pending[0].DueAt.Equal(t0.AddDate(0, 0, 7)) {
		t.Fatalf("%+v", pending)
	}
	if res, _ := sw.Sweep(ctx); res.Scheduled != 0 || res.Cold != 0 {
		t.Fatalf("a second pass repeated work: %+v", res)
	}
	now = t0.AddDate(0, 0, 8)
	res, err = sw.Sweep(ctx)
	if err != nil || res.Deleted != 1 {
		t.Fatalf("%+v %v", res, err)
	}
	if ok, _ := files.Has(ctx, idx.segs[0].Key); ok || len(idx.removed) != 1 {
		t.Fatal("not deleted")
	}
	done, _ := st.Deletions(ctx, "done", 0)
	if len(done) != 1 || done[0].DoneAt == nil {
		t.Fatalf("%+v", done)
	}
}

func TestSweepKeepsWhatBecameLinked(t *testing.T) {
	ctx := context.Background()
	files := segments.DirStore{Dir: t.TempDir()}
	start := t0.AddDate(0, 0, -40)
	sha := strings.Repeat("f", 64)
	key := segments.Key(camSID, start, sha)
	files.Put(ctx, key, bytes.NewReader([]byte("x")), 1, "")
	idx := &fakeIndex{segs: []Segment{{SID: camSID, Start: start, End: start.Add(time.Minute), Format: "mp4", Size: 1, SHA256: sha, Key: key}}}
	st := NewMemory()
	now := t0
	sw := &Sweeper{Store: st, Index: idx, Files: files, Defaults: BuiltinDefaults(), Now: func() time.Time { return now }}
	if res, err := sw.Sweep(ctx); err != nil || res.Scheduled != 1 || res.Cold != 0 {
		t.Fatalf("%+v %v", res, err)
	}
	st.AddClip(ctx, Clip{ID: "late", SID: camSID, From: start, To: start.Add(time.Minute), Keep: true, State: ClipDone})
	now = t0.AddDate(0, 0, 8)
	res, _ := sw.Sweep(ctx)
	if res.Deleted != 0 || res.Kept != 1 {
		t.Fatalf("%+v", res)
	}
	if ok, _ := files.Has(ctx, key); !ok {
		t.Fatal("deleted a file a kept clip now covers")
	}
}
