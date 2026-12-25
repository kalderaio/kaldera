package sds

import (
	"errors"
	"os"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

const sid = "FDSN:XX_ST01_00_H_H_Z"

func rec(t *testing.T, sec int64, v int32) []byte {
	t.Helper()
	b, err := mseed3.Encode(&mseed3.Record{SID: sid, Start: time.Unix(1764201600+sec, 0).UTC(), SampleRate: 100,
		Samples: []int32{v, v + 1, v + 2}})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestDedupeAcrossRestart(t *testing.T) {
	dir := t.TempDir()
	a, _ := Open(dir, 0)
	for i := 0; i < 3; i++ {
		if ok, err := a.Add(rec(t, int64(i), 1)); err != nil || !ok {
			t.Fatalf("add %d: %v %v", i, ok, err)
		}
	}
	if ok, _ := a.Add(rec(t, 1, 1)); ok {
		t.Fatal("duplicate stored")
	}
	a.Close()

	a, _ = Open(dir, 0)
	if ok, err := a.Add(rec(t, 2, 1)); err != nil || ok {
		t.Fatalf("duplicate after reopen stored: %v %v", ok, err)
	}
	if ok, _ := a.Add(rec(t, 2, 99)); !ok {
		t.Fatal("conflicting record dropped")
	}
	a.Close()
	st := a.Stats()
	if st.Conflicts != 1 || st.Duplicates != 1 {
		t.Fatalf("stats %+v", st)
	}
	recs, err := ReadStream(dir, sid, time.Unix(1764201600, 0), time.Unix(1764201600+10, 0))
	if err != nil || len(recs) != 4 {
		t.Fatalf("read %d records: %v", len(recs), err)
	}
}

func TestTornTailTruncated(t *testing.T) {
	dir := t.TempDir()
	a, _ := Open(dir, 0)
	a.Add(rec(t, 0, 1))
	a.Close()
	p, _ := Path(dir, sid, time.Unix(1764201600, 0))
	torn := rec(t, 1, 1)
	f, _ := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
	f.Write(torn[:len(torn)-7])
	f.Close()

	a, _ = Open(dir, 0)
	if ok, err := a.Add(rec(t, 1, 1)); err != nil || !ok {
		t.Fatalf("re-add after torn tail: %v %v", ok, err)
	}
	a.Close()
	if a.Stats().Truncated != 1 {
		t.Fatalf("stats %+v", a.Stats())
	}
	recs, err := ReadStream(dir, sid, time.Unix(1764201600, 0), time.Unix(1764201610, 0))
	if err != nil || len(recs) != 2 {
		t.Fatalf("read %d: %v", len(recs), err)
	}
}

func TestMidFileCorruptionRefused(t *testing.T) {
	dir := t.TempDir()
	a, _ := Open(dir, 0)
	a.Add(rec(t, 0, 1))
	a.Add(rec(t, 1, 1))
	a.Close()
	p, _ := Path(dir, sid, time.Unix(1764201600, 0))
	b, _ := os.ReadFile(p)
	b[45] ^= 0xff // inside the first record
	os.WriteFile(p, b, 0o644)
	a, _ = Open(dir, 0)
	if _, err := a.Add(rec(t, 2, 1)); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("corrupt file accepted: %v", err)
	}
}

func TestPath(t *testing.T) {
	p, err := Path("/a", "FDSN:XX_STN01_00_H_H_Z", time.Date(2026, 11, 27, 5, 0, 0, 0, time.UTC))
	if err != nil || p != "/a/2026/XX/STN01/HHZ.D/XX.STN01.00.HHZ.D.2026.331" {
		t.Fatalf("%s %v", p, err)
	}
}

func TestReadRangeOverlap(t *testing.T) {
	dir := t.TempDir()
	a, _ := Open(dir, 0)
	for i := int64(0); i < 5; i++ {
		a.Add(rec(t, i, int32(i))) // records at +0s..+4s, each 3 samples at 100 Hz (20 ms long)
	}
	a.Close()
	base := time.Unix(1764201600, 0)
	got, err := ReadRange(dir, sid, base.Add(1010*time.Millisecond), base.Add(3*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	// [1.010 s, 3 s] overlaps the record at 1 s (it ends at 1.020 s), 2 s and 3 s.
	if len(got) != 3 || !got[0].Start.Equal(base.Add(time.Second)) {
		t.Fatalf("%d records, first %v", len(got), got)
	}
}
