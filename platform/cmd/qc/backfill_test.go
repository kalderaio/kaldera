package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/ppsd"
	"github.com/openkaldera/kaldera/platform/internal/qc"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

func (s *psdSink) Starts(_ context.Context, sid string, from, to time.Time) ([]time.Time, error) {
	var out []time.Time
	for _, r := range s.rows {
		if r.SID == sid && !r.Start.Before(from) && r.Start.Before(to) {
			out = append(out, r.Start)
		}
	}
	return out, nil
}

var backfillSIDs = []string{"FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST02_00_H_H_Z"}

func backfillInventory() *inventory.Inventory {
	var streams []inventory.Stream
	for _, sid := range backfillSIDs {
		streams = append(streams, inventory.Stream{SID: sid, Kind: inventory.KindWaveform, Channel: "HHZ", Location: "00", SampleRate: 20, Gain: 1e5, GainUnit: "M/S**2"})
	}
	return &inventory.Inventory{Networks: []inventory.Network{{Code: "XX", Stations: []inventory.Station{{Code: "ST01", Streams: streams}}}}}
}

// noiseArchive serves white noise in 10 s records and counts the reads.
type noiseArchive struct {
	reads int
	fail  error
}

func (a *noiseArchive) fetch(_ context.Context, sid string, start, end time.Time) ([]*mseed3.Record, error) {
	if a.fail != nil {
		return nil, a.fail
	}
	a.reads++
	var out []*mseed3.Record
	for at := start.Truncate(10 * time.Second); at.Before(end); at = at.Add(10 * time.Second) {
		r := rand.New(rand.NewPCG(uint64(at.Unix()), 7))
		s := make([]int32, 200)
		for i := range s {
			s[i] = int32(math.Round(r.NormFloat64() * 100))
		}
		out = append(out, &mseed3.Record{SID: sid, Start: at, SampleRate: 20, Samples: s})
	}
	return out, nil
}

func newBackfiller(store *psdSink, arc *noiseArchive, leader *bool, now time.Time) *backfiller {
	inv := backfillInventory()
	return &backfiller{jobs: &qc.MemoryBackfills{}, fetch: arc.fetch, inv: func() *inventory.Inventory { return inv },
		cfg: func() ppsd.Config { return ppsd.Config{} }, store: store, leader: func() bool { return *leader },
		maxDays: 3, chunk: time.Hour, retries: 2, now: func() time.Time { return now }}
}

func TestBackfillFillsOnlyMissingHalfHours(t *testing.T) {
	ctx := context.Background()
	to := time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC)
	from := to.Add(-3 * time.Hour)
	store := &psdSink{}
	// ST01 already has its first hour (the live tracker or an earlier backfill).
	store.rows = append(store.rows, ppsd.Segment{SID: backfillSIDs[0], Start: from}, ppsd.Segment{SID: backfillSIDs[0], Start: from.Add(ppsd.Half)})
	arc := &noiseArchive{}
	leader := true
	b := newBackfiller(store, arc, &leader, to)
	j, err := b.jobs.Create(ctx, qc.BackfillJob{Days: 1, From: from, To: to, RequestedBy: "user:op@x.test"})
	if err != nil {
		t.Fatal(err)
	}
	b.step(ctx)
	got, _ := b.jobs.Recent(ctx, 1)
	if got[0].State != qc.BackfillDone || got[0].Channels != 2 || got[0].ChannelsDone != 2 || got[0].Segments != 10 || got[0].ID != j.ID {
		t.Fatalf("%+v", got[0])
	}
	if arc.reads != 5 {
		t.Fatalf("%d archive reads; the stored hour should be skipped", arc.reads)
	}
	for _, sid := range backfillSIDs {
		starts, _ := store.Starts(ctx, sid, from, to)
		if len(starts) != 6 {
			t.Fatalf("%s: %d half hours stored", sid, len(starts))
		}
	}
}

func TestBackfillResumesAfterLosingTheLease(t *testing.T) {
	ctx := context.Background()
	to := time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC)
	store := &psdSink{}
	arc := &noiseArchive{}
	leader := true
	b := newBackfiller(store, arc, &leader, to)
	_, _ = b.jobs.Create(ctx, qc.BackfillJob{Days: 1, From: to.Add(-2 * time.Hour), To: to})
	b.leader = func() bool { return arc.reads < 3 }
	b.step(ctx)
	mid, _ := b.jobs.Active(ctx)
	if mid == nil || mid.State != qc.BackfillRunning || mid.Cursor != backfillSIDs[1] || mid.CursorAt == nil || !mid.CursorAt.Equal(to.Add(-time.Hour)) {
		t.Fatalf("cursor after stepping down: %+v", mid)
	}
	// A follower does nothing; the next leader carries on from the cursor.
	b.leader = func() bool { return true }
	b.step(ctx)
	got, _ := b.jobs.Recent(ctx, 1)
	if got[0].State != qc.BackfillDone || got[0].Segments != 8 || arc.reads != 4 {
		t.Fatalf("%+v after %d reads", got[0], arc.reads)
	}
}

func TestBackfillStopsWhenCancelledAndFailsAfterRetries(t *testing.T) {
	ctx := context.Background()
	to := time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC)
	arc := &noiseArchive{}
	leader := true
	b := newBackfiller(&psdSink{}, arc, &leader, to)
	j, _ := b.jobs.Create(ctx, qc.BackfillJob{Days: 1, From: to.Add(-2 * time.Hour), To: to})
	if _, err := b.jobs.Create(ctx, qc.BackfillJob{Days: 1}); !errors.Is(err, qc.ErrBackfillActive) {
		t.Fatalf("second job: %v", err)
	}
	if ok, _ := b.jobs.Cancel(ctx, j.ID, to); !ok {
		t.Fatal("not cancelled")
	}
	b.step(ctx)
	if arc.reads != 0 {
		t.Fatal("a cancelled job ran")
	}

	arc.fail = errors.New("dataselect: 503")
	_, _ = b.jobs.Create(ctx, qc.BackfillJob{Days: 1, From: to.Add(-2 * time.Hour), To: to})
	b.step(ctx)
	if a, _ := b.jobs.Active(ctx); a == nil || a.Error == "" {
		t.Fatalf("after one failure: %+v", a)
	}
	b.step(ctx)
	got, _ := b.jobs.Recent(ctx, 1)
	if got[0].State != qc.BackfillFailed || !strings.Contains(got[0].Error, "503") {
		t.Fatalf("%+v", got[0])
	}
}

func TestBackfillHandlers(t *testing.T) {
	now := time.Date(2026, 3, 2, 10, 17, 0, 0, time.UTC)
	leader := true
	b := newBackfiller(&psdSink{}, &noiseArchive{}, &leader, now)
	post := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		b.start(w, httptest.NewRequest("POST", "/v1/qc/noise/backfill", strings.NewReader(body)), "user:op@x.test")
		return w
	}
	if w := post(`{"days": 4}`); w.Code != http.StatusBadRequest {
		t.Fatalf("over the cap: %d", w.Code)
	}
	w := post(`{"days": 2}`)
	var j qc.BackfillJob
	if w.Code != http.StatusAccepted || json.Unmarshal(w.Body.Bytes(), &j) != nil {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if !j.To.Equal(time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)) || !j.From.Equal(j.To.Add(-48*time.Hour)) || j.RequestedBy != "user:op@x.test" {
		t.Fatalf("%+v", j)
	}
	if w := post(`{"days": 1}`); w.Code != http.StatusConflict {
		t.Fatalf("second: %d", w.Code)
	}
	w = httptest.NewRecorder()
	b.status(w, httptest.NewRequest("GET", "/v1/qc/noise/backfill", nil))
	var st struct {
		Enabled bool             `json:"enabled"`
		MaxDays int              `json:"max_days"`
		Jobs    []qc.BackfillJob `json:"jobs"`
	}
	if json.Unmarshal(w.Body.Bytes(), &st) != nil || !st.Enabled || st.MaxDays != 3 || len(st.Jobs) != 1 {
		t.Fatalf("%s", w.Body)
	}
	r := httptest.NewRequest("POST", "/v1/qc/noise/backfill/1/cancel", nil)
	r.SetPathValue("id", "1")
	w = httptest.NewRecorder()
	b.cancel(w, r, "user:op@x.test")
	if w.Code != http.StatusNoContent {
		t.Fatalf("cancel: %d", w.Code)
	}
	b.fetch = nil
	if w := post(`{"days": 1}`); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("without an archive: %d", w.Code)
	}
}

func TestDataselectFetcher(t *testing.T) {
	rec := &mseed3.Record{SID: "FDSN:XX_ST01__H_H_Z", Start: time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC), SampleRate: 20, Encoding: mseed3.EncodingInt32, Samples: []int32{1, 2, 3}, PubVersion: 1}
	raw, err := mseed3.Encode(rec)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.Header.Get("Authorization") != "Bearer svc-token" || q.Get("loc") != "--" || q.Get("cha") != "HHZ" || q.Get("format") != "miniseed3" {
			http.Error(w, "bad request "+r.URL.RawQuery, http.StatusBadRequest)
			return
		}
		if q.Get("sta") == "EMPTY" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(bytes.Repeat(raw, 2))
	}))
	defer srv.Close()
	tok := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tok, []byte("svc-token\n"), 0o600)
	f := dataselectFetcher(srv.URL, tok, srv.Client())
	got, err := f(context.Background(), rec.SID, rec.Start, rec.Start.Add(time.Hour))
	if err != nil || len(got) != 2 || len(got[0].Samples) != 3 {
		t.Fatalf("%v %d", err, len(got))
	}
	if got, err := f(context.Background(), "FDSN:XX_EMPTY__H_H_Z", rec.Start, rec.Start.Add(time.Hour)); err != nil || got != nil {
		t.Fatalf("no data: %v %v", got, err)
	}
}
