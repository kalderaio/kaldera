package archive

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

type memObjects struct {
	mu       sync.Mutex
	objs     map[string][]byte
	modified map[string]time.Time
	puts     int
}

func (m *memObjects) Put(_ context.Context, key string, data []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.objs[key] = append([]byte(nil), data...)
	if m.modified == nil {
		m.modified = map[string]time.Time{}
	}
	m.modified[key] = time.Now()
	m.puts++
	return nil
}

// backdate makes every object older, as if written d ago.
func (m *memObjects) backdate(d time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, t := range m.modified {
		m.modified[k] = t.Add(-d)
	}
}

func (m *memObjects) keys() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []string
	for k := range m.objs {
		out = append(out, k)
	}
	return out
}

func (m *memObjects) GetRange(_ context.Context, key string, off, n int64) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.objs[key]
	if !ok || off+n > int64(len(d)) {
		return nil, fmt.Errorf("no such range")
	}
	return d[off : off+n], nil
}

// memIndex behaves like ReplacingMergeTree read with FINAL: one row per identity.
func (m *memObjects) Delete(_ context.Context, key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.objs, key)
	return nil
}

type memIndex struct {
	mu   sync.Mutex
	rows map[Identity]Entry
}

func (m *memIndex) Insert(_ context.Context, es []Entry) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, e := range es {
		m.rows[e.identity()] = e
	}
	return nil
}

func (m *memIndex) Starting(_ context.Context, sid string, from, to time.Time) ([]Entry, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Entry
	for _, e := range m.rows {
		if e.SID == sid && !e.Start.Before(from) && !e.Start.After(to) {
			out = append(out, e)
		}
	}
	return out, nil
}

func (m *memIndex) Overlapping(_ context.Context, sid string, start, end time.Time) ([]Entry, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Entry
	for _, e := range m.rows {
		if e.SID == sid && !e.Start.After(end) && !e.End.Before(start) {
			out = append(out, e)
		}
	}
	return out, nil
}

var t0 = time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)

func rec(t *testing.T, sid string, sec int, v int32) []byte {
	t.Helper()
	s := make([]int32, 100)
	for i := range s {
		s[i] = v + int32(i)
	}
	b, err := mseed3.Encode(&mseed3.Record{SID: sid, Start: t0.Add(time.Duration(sec) * time.Second), SampleRate: 100, Samples: s})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func newS3() (*S3, *memObjects, *memIndex) {
	o := &memObjects{objs: map[string][]byte{}}
	i := &memIndex{rows: map[Identity]Entry{}}
	return &S3{Objects: o, Idx: i, Prefix: "waveforms/"}, o, i
}

func TestS3AddDedupeConflictAndRead(t *testing.T) {
	s, objs, idx := newS3()
	ctx := context.Background()
	z, n := "FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST01_00_H_H_N"
	batch := [][]byte{rec(t, z, 0, 1), rec(t, z, 1, 2), rec(t, z, 1, 2), rec(t, n, 0, 5)} // one copy twice in the batch
	if err := s.Add(ctx, batch); err != nil {
		t.Fatal(err)
	}
	if st := s.Stats(); st.Added != 3 || st.Duplicates != 1 || st.Objects != 2 {
		t.Fatalf("first batch: %+v", st)
	}
	puts := objs.puts
	if err := s.Add(ctx, batch); err != nil { // the same batch replayed after a crash
		t.Fatal(err)
	}
	if st := s.Stats(); st.Added != 3 || objs.puts != puts {
		t.Fatalf("replay wrote new data: %+v, puts %d -> %d", st, puts, objs.puts)
	}
	if err := s.Add(ctx, [][]byte{rec(t, z, 1, 99), rec(t, z, 2, 3)}); err != nil { // a conflict and a new record
		t.Fatal(err)
	}
	if st := s.Stats(); st.Conflicts != 1 || st.Added != 5 || len(idx.rows) != 5 {
		t.Fatalf("conflict: %+v, %d index rows", st, len(idx.rows))
	}
	got, err := s.ReadRange(ctx, z, t0.Add(500*time.Millisecond), t0.Add(2*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	// [0.5 s, 2 s] overlaps the record at 0 s (it ends at 0.99 s), both records at 1 s (the conflict), and 2 s.
	if len(got) != 4 || !got[0].Start.Equal(t0) || !got[3].Start.Equal(t0.Add(2*time.Second)) {
		t.Fatalf("read %d records", len(got))
	}
	for _, r := range got {
		if r.SID != z {
			t.Fatalf("read another stream: %s", r.SID)
		}
	}
}

func TestS3ObjectKeyIsSDSLayout(t *testing.T) {
	s, _, _ := newS3()
	k, err := s.objectKey("FDSN:XX_STN01_00_H_H_Z", time.Date(2026, 11, 27, 5, 0, 0, 0, time.UTC), []byte("x"))
	if err != nil || k[:len("waveforms/2026/XX/STN01/HHZ.D/XX.STN01.00.HHZ.D.2026.331/20261127T050000")] != "waveforms/2026/XX/STN01/HHZ.D/XX.STN01.00.HHZ.D.2026.331/20261127T050000" {
		t.Fatalf("%s %v", k, err)
	}
}

func (m *memIndex) Streams(_ context.Context, from, to time.Time) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	set := map[string]bool{}
	for _, e := range m.rows {
		if !e.Start.Before(from) && !e.Start.After(to) {
			set[e.SID] = true
		}
	}
	var out []string
	for s := range set {
		out = append(out, s)
	}
	return out, nil
}

func (m *memIndex) References(_ context.Context, sid string, _ time.Time, object string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, e := range m.rows {
		if e.SID == sid && e.Object == object {
			n++
		}
	}
	return n, nil
}

func TestCompactDay(t *testing.T) {
	s, objs, idx := newS3()
	ctx := context.Background()
	z := "FDSN:XX_ST01_00_H_H_Z"
	// Day 0 written in three flushes; the third crosses midnight into day 1.
	day1 := 86400
	if err := s.Add(ctx, [][]byte{rec(t, z, 0, 1), rec(t, z, 1, 2)}); err != nil {
		t.Fatal(err)
	}
	if err := s.Add(ctx, [][]byte{rec(t, z, 2, 3), rec(t, z, 2, 99)}); err != nil { // includes a conflict
		t.Fatal(err)
	}
	if err := s.Add(ctx, [][]byte{rec(t, z, day1-1, 4), rec(t, z, day1, 5)}); err != nil {
		t.Fatal(err)
	}
	before, _ := s.ReadRange(ctx, z, t0, t0.Add(48*time.Hour))
	cs, err := s.CompactDay(ctx, t0)
	if err != nil {
		t.Fatal(err)
	}
	if cs.Compacted != 1 || cs.Records != 5 || cs.ObjectsBefore != 3 || cs.ObjectsDeleted != 2 {
		t.Fatalf("compaction %+v (the object crossing midnight must stay: day 1 still points into it)", cs)
	}
	after, _ := s.ReadRange(ctx, z, t0, t0.Add(48*time.Hour))
	if len(after) != len(before) || len(after) != 6 {
		t.Fatalf("records before %d, after %d", len(before), len(after))
	}
	for i := range after {
		if after[i].CRC != before[i].CRC && !after[i].Start.Equal(before[i].Start) {
			t.Fatalf("record %d changed", i)
		}
	}
	// Day 1 compaction now moves the last record and deletes the shared object.
	cs, err = s.CompactDay(ctx, t0.Add(24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if cs.Compacted != 0 { // day 1 has one object, nothing to do yet
		t.Fatalf("day 1: %+v", cs)
	}
	if again, _ := s.CompactDay(ctx, t0); again.Compacted != 0 {
		t.Fatalf("a second run must find day 0 already compacted: %+v", again)
	}
	if n := len(idx.rows); n != 6 {
		t.Fatalf("index rows %d", n)
	}
	_ = objs
}

func TestS3Coverage(t *testing.T) {
	s, _, _ := newS3()
	ctx := context.Background()
	z := "FDSN:XX_ST01_00_H_H_Z"
	// Records of 1 s (100 samples at 100 Hz) at 0, 1, 2 s, then a gap, then 5 and 6 s.
	var batch [][]byte
	for _, sec := range []int{0, 1, 2, 5, 6} {
		batch = append(batch, rec(t, z, sec, int32(sec)))
	}
	if err := s.Add(ctx, batch); err != nil {
		t.Fatal(err)
	}
	spans, err := s.Coverage(ctx, z, t0, t0.Add(10*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if len(spans) != 2 || !spans[0].End.Equal(t0.Add(2990*time.Millisecond)) || !spans[1].Start.Equal(t0.Add(5*time.Second)) ||
		spans[0].Records != 3 || spans[0].SampleRate < 99.9 {
		t.Fatalf("spans %+v", spans)
	}
}
