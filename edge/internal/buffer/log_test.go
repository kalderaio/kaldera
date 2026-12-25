package buffer

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"testing"
)

func payloads(n int, prefix string) [][]byte {
	out := make([][]byte, n)
	for i := range out {
		out[i] = []byte(fmt.Sprintf("%s-%06d", prefix, i))
	}
	return out
}

func readAll(t *testing.T, l *Log, from Pos) [][]byte {
	t.Helper()
	var got [][]byte
	for {
		recs, err := l.ReadFrom(from, 64)
		if err != nil {
			t.Fatalf("ReadFrom(%+v): %v", from, err)
		}
		if len(recs) == 0 {
			return got
		}
		for _, r := range recs {
			got = append(got, r.Payload)
			from = r.Next
		}
	}
}

func TestAppendReadAcrossSegmentsAndReopen(t *testing.T) {
	dir := t.TempDir()
	l, err := Open(dir, 256) // small segments force rotation
	if err != nil {
		t.Fatal(err)
	}
	want := payloads(500, "rec")
	if _, err := l.Append(want...); err != nil {
		t.Fatal(err)
	}
	if got := readAll(t, l, l.Cursor()); !equalAll(got, want) {
		t.Fatalf("before reopen: got %d records, want %d", len(got), len(want))
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}

	l, err = Open(dir, 256)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if got := readAll(t, l, l.Cursor()); !equalAll(got, want) {
		t.Fatalf("after reopen: got %d records, want %d", len(got), len(want))
	}
}

func TestTornTailIsTruncatedOnOpen(t *testing.T) {
	dir := t.TempDir()
	l, err := Open(dir, 0)
	if err != nil {
		t.Fatal(err)
	}
	want := payloads(3, "ok")
	if _, err := l.Append(want...); err != nil {
		t.Fatal(err)
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}

	// Simulate a crash mid-write: a header promising 100 bytes, with only 5 present.
	f, err := os.OpenFile(segPath(dir, firstSegID), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	hdr := make([]byte, headerSize)
	binary.LittleEndian.PutUint32(hdr[0:4], 100)
	f.Write(hdr)
	f.Write([]byte("short"))
	f.Close()

	l, err = Open(dir, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if got := readAll(t, l, l.Cursor()); !equalAll(got, want) {
		t.Fatalf("torn tail not dropped: got %d records", len(got))
	}
	// The log must accept new appends after recovery.
	if _, err := l.Append([]byte("after-crash")); err != nil {
		t.Fatal(err)
	}
	got := readAll(t, l, l.Cursor())
	if len(got) != 4 || string(got[3]) != "after-crash" {
		t.Fatalf("append after recovery: %q", got)
	}
}

func TestChecksumFailureInSealedSegmentIsReported(t *testing.T) {
	dir := t.TempDir()
	l, err := Open(dir, 128)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range payloads(40, "x") { // one record per append, so the log spans several segments
		if _, err := l.Append(p); err != nil {
			t.Fatal(err)
		}
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}

	// Flip a payload byte in the first (sealed) segment.
	path := segPath(dir, firstSegID)
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	b[headerSize+2] ^= 0xff
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}

	l, err = Open(dir, 128)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	_, err = l.ReadFrom(l.Cursor(), 100)
	if !errors.Is(err, ErrCorrupt) {
		t.Fatalf("want ErrCorrupt, got %v", err)
	}
}

func TestAckPersistsCursorAndTrimsSegments(t *testing.T) {
	dir := t.TempDir()
	l, err := Open(dir, 256)
	if err != nil {
		t.Fatal(err)
	}
	want := payloads(200, "a")
	for _, p := range want {
		if _, err := l.Append(p); err != nil {
			t.Fatal(err)
		}
	}

	recs, err := l.ReadFrom(l.Cursor(), 100)
	if err != nil {
		t.Fatal(err)
	}
	ack := recs[len(recs)-1].Next
	if err := l.Ack(ack); err != nil {
		t.Fatal(err)
	}
	before, _ := listSegments(dir)
	if before[0] == firstSegID {
		t.Fatalf("acknowledged segments were not trimmed: %v", before)
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}

	l, err = Open(dir, 256)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if l.Cursor() != ack {
		t.Fatalf("cursor after reopen = %+v, want %+v", l.Cursor(), ack)
	}
	got := readAll(t, l, l.Cursor())
	if !equalAll(got, want[100:]) {
		t.Fatalf("resume after ack: got %d records, want %d", len(got), len(want)-100)
	}
	pending, err := l.Pending()
	if err != nil || pending <= 0 {
		t.Fatalf("Pending = %d, %v", pending, err)
	}
}

func TestAckRejectsBackwardsMove(t *testing.T) {
	dir := t.TempDir()
	l, err := Open(dir, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if _, err := l.Append(payloads(3, "b")...); err != nil {
		t.Fatal(err)
	}
	recs, _ := l.ReadFrom(l.Cursor(), 3)
	if err := l.Ack(recs[1].Next); err != nil {
		t.Fatal(err)
	}
	if err := l.Ack(recs[0].Next); err == nil {
		t.Fatal("expected error for backwards ack")
	}
	if !bytes.Equal(recs[0].Payload, []byte("b-000000")) {
		t.Fatalf("unexpected payload %q", recs[0].Payload)
	}
}

func equalAll(a, b [][]byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if !bytes.Equal(a[i], b[i]) {
			return false
		}
	}
	return true
}

func TestMidSegmentCorruptionIsNotSilentlyTruncated(t *testing.T) {
	dir := t.TempDir()
	l, err := Open(dir, 0) // one active segment holds everything
	if err != nil {
		t.Fatal(err)
	}
	if _, err := l.Append(payloads(10, "m")...); err != nil {
		t.Fatal(err)
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}

	// Damage an early record. Valid records follow it, so Open must refuse rather than drop them.
	path := segPath(dir, firstSegID)
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	b[headerSize+1] ^= 0xff
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(dir, 0); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("Open with mid-segment damage: got %v, want ErrCorrupt", err)
	}
}

func TestDropOldestCapsPending(t *testing.T) {
	dir := t.TempDir()
	l, err := Open(dir, 200)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	for _, p := range payloads(100, "line") {
		if _, err := l.Append(p); err != nil {
			t.Fatal(err)
		}
		if _, err := l.DropOldest(600); err != nil {
			t.Fatal(err)
		}
	}
	pending, _ := l.Pending()
	if pending > 600 {
		t.Fatalf("pending %d over the cap", pending)
	}
	got := readAll(t, l, l.Cursor())
	if len(got) == 0 || string(got[len(got)-1]) != "line-000099" {
		t.Fatalf("the newest records must stay: %q", got)
	}
	if string(got[0]) == "line-000000" {
		t.Fatal("the oldest records were not dropped")
	}
	ids, _ := listSegments(dir)
	if len(ids) > 5 {
		t.Fatalf("dropped segments not removed: %v", ids)
	}
	// The cursor survives a reopen.
	cur := l.Cursor()
	l.Close()
	l2, err := Open(dir, 200)
	if err != nil {
		t.Fatal(err)
	}
	defer l2.Close()
	if l2.Cursor() != cur {
		t.Fatalf("cursor %+v after reopen, want %+v", l2.Cursor(), cur)
	}
	if n, err := l2.DropOldest(1 << 20); n != 0 || err != nil {
		t.Fatalf("under the cap dropped %d %v", n, err)
	}
}
