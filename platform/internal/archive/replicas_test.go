package archive

import (
	"context"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func (m *memObjects) List(_ context.Context, prefix string) ([]ListedObject, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []ListedObject
	for k := range m.objs {
		if strings.HasPrefix(k, prefix) {
			out = append(out, ListedObject{Key: k, Size: int64(len(m.objs[k])), Modified: m.modified[k]})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out, nil
}

func (m *memIndex) Marks(_ context.Context, since time.Time) ([]Mark, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	by := map[string]*Mark{}
	for _, e := range m.rows {
		if e.Start.Before(since) {
			continue
		}
		x := by[e.SID]
		if x == nil {
			x = &Mark{SID: e.SID}
			by[e.SID] = x
		}
		x.Records++
		x.Samples += int64(e.Samples)
		if e.End.After(x.LastEnd) {
			x.LastEnd = e.End
		}
	}
	var out []Mark
	for _, x := range by {
		out = append(out, *x)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SID < out[j].SID })
	return out, nil
}

// Two archivers own the same stream for a moment (a rebalance, a rolling update) and store overlapping batches cut at
// different places. Readers must see every record exactly once, and compaction must leave one object per day.
func TestTwoWritersOverlap(t *testing.T) {
	objs := &memObjects{objs: map[string][]byte{}}
	idx := &memIndex{rows: map[Identity]Entry{}}
	a := &S3{Objects: objs, Idx: idx, Prefix: "waveforms/"}
	b := &S3{Objects: objs, Idx: idx, Prefix: "waveforms/"}
	ctx := context.Background()
	z := "FDSN:XX_ST01_00_H_H_Z"
	var recs [][]byte
	for sec := 0; sec < 40; sec++ {
		recs = append(recs, rec(t, z, sec, int32(sec)))
	}
	// a has records 0..29 in three batches, b has 10..39 in two: 10..29 are stored by both.
	var wg sync.WaitGroup
	errs := make(chan error, 5)
	for _, w := range []struct {
		s       *S3
		batches [][][]byte
	}{
		{a, [][][]byte{recs[0:10], recs[10:20], recs[20:30]}},
		{b, [][][]byte{recs[10:25], recs[25:40]}},
	} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for _, batch := range w.batches {
				errs <- w.s.Add(ctx, batch)
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if len(idx.rows) != 40 {
		t.Fatalf("index rows %d, want one per record", len(idx.rows))
	}
	assertOnce := func(stage string) {
		t.Helper()
		got, err := a.ReadRange(ctx, z, t0, t0.Add(time.Minute))
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 40 {
			t.Fatalf("%s: read %d records, want 40", stage, len(got))
		}
		for i, r := range got {
			if !r.Start.Equal(t0.Add(time.Duration(i) * time.Second)) {
				t.Fatalf("%s: record %d starts at %s", stage, i, r.Start)
			}
		}
	}
	assertOnce("after writes")

	objs.backdate(2 * time.Hour)
	cs, err := a.CompactDay(ctx, t0)
	if err != nil {
		t.Fatal(err)
	}
	if cs.Compacted != 1 || cs.Records != 40 {
		t.Fatalf("compaction %+v", cs)
	}
	assertOnce("after compaction")
	if n := len(objs.objs); n != 1 {
		t.Fatalf("%d objects left after compaction, want the day object only: %v", n, objs.keys())
	}
}

// An object put by a writer that crashed before indexing it is deleted by compaction once it is older than the
// grace period, and not before: a live writer may be about to index it.
func TestCompactionSweepsOrphans(t *testing.T) {
	s, objs, _ := newS3()
	ctx := context.Background()
	z := "FDSN:XX_ST01_00_H_H_Z"
	if err := s.Add(ctx, [][]byte{rec(t, z, 0, 1), rec(t, z, 1, 2)}); err != nil {
		t.Fatal(err)
	}
	orphan, err := s.objectKey(z, t0.Add(5*time.Second), []byte("never indexed"))
	if err != nil {
		t.Fatal(err)
	}
	if err := objs.Put(ctx, orphan, []byte("never indexed")); err != nil {
		t.Fatal(err)
	}
	other := "waveforms/2026/XX/ST02/HHZ.D/XX.ST02.00.HHZ.D.2026.332/x.mseed3" // another stream: never touched
	_ = objs.Put(ctx, other, []byte("y"))

	cs, err := s.CompactDay(ctx, t0)
	if err != nil {
		t.Fatal(err)
	}
	if cs.OrphansDeleted != 0 || objs.objs[orphan] == nil {
		t.Fatalf("a fresh object was swept: %+v", cs)
	}
	objs.backdate(2 * time.Hour)
	cs, err = s.CompactDay(ctx, t0)
	if err != nil {
		t.Fatal(err)
	}
	if cs.OrphansDeleted != 1 || objs.objs[orphan] != nil || objs.objs[other] == nil {
		t.Fatalf("sweep %+v, objects %v", cs, objs.keys())
	}
	got, err := s.ReadRange(ctx, z, t0, t0.Add(time.Minute))
	if err != nil || len(got) != 2 {
		t.Fatalf("indexed records lost: %d, %v", len(got), err)
	}
}

func TestMarksFromIndex(t *testing.T) {
	s, _, _ := newS3()
	ctx := context.Background()
	z, n := "FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST01_00_H_H_N"
	if err := s.Add(ctx, [][]byte{rec(t, z, 0, 1), rec(t, z, 1, 2), rec(t, n, 0, 3)}); err != nil {
		t.Fatal(err)
	}
	ms, err := s.Marks(ctx, t0)
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) != 2 || ms[1].SID != z || ms[1].Records != 2 || ms[1].Samples != 200 ||
		!ms[1].LastEnd.Equal(t0.Add(1990*time.Millisecond)) {
		t.Fatalf("marks %+v", ms)
	}
}
